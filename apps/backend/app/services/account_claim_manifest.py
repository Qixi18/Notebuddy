"""Build a content-free, ownership-checked inventory for account claims.

This module intentionally inventories only. It never mutates ownership or freezes
the source principal. Resource closure follows declared database foreign keys;
known legacy side tables without foreign keys are handled explicitly below.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.database import Base
from app.db.forest_models import CurriculumImport
from app.db.models import (
    Asset,
    Course,
    FileProcessingBudget,
    Material,
    Notebook,
    NotebookRelation,
    ProcessingStep,
    ProviderUsageReservation,
)
from app.notes.assets import storage_path

MANIFEST_VERSION = 1
_SYSTEM_TABLES = {
    "user_principals", "user_system_policies", "user_daily_usage", "account_claims", "account_claim_items", "auth_inbox", "account_deletions",
    # This is a global audit of legacy unmapped files, not user-owned content.
    "asset_migration_issues",
}
_SIDECAR_TABLES = {
    "curriculum_imports", "file_processing_budgets", "processing_steps",
    "provider_usage_reservations",
}


def asset_has_foreign_recoverable_references(
    db: Session, asset_id: str, notebook_id: str,
) -> bool:
    """Whether another owner's detached notebook may still restore this asset."""
    from app.core.ownership import notebook_owner_id
    from app.db.models import NotebookAsset

    requested = db.get(Notebook, notebook_id)
    if requested is None:
        return False
    requested_owner = notebook_owner_id(db, requested)
    links = db.scalars(select(NotebookAsset).where(
        NotebookAsset.asset_id == asset_id,
        NotebookAsset.is_owner.is_(True),
        NotebookAsset.detached_at.is_not(None),
        NotebookAsset.notebook_id != notebook_id,
    )).all()
    for link in links:
        candidate = db.get(Notebook, link.notebook_id)
        if candidate is not None and notebook_owner_id(db, candidate) != requested_owner:
            return True
    return False


@dataclass(frozen=True)
class AccountClaimManifest:
    manifest_version: int
    manifest_hash: str
    ready: bool
    resource_counts: dict[str, int]
    total_bytes: int
    active_job_count: int
    conflict_codes: tuple[str, ...]
    resource_ids: dict[str, tuple[str, ...]]

    def to_public_dict(self) -> dict[str, object]:
        """Return aggregates only; never expose resource IDs, names, or content."""
        return {
            "manifest_version": self.manifest_version,
            "manifest_hash": self.manifest_hash,
            "ready": self.ready,
            "resource_counts": dict(sorted(self.resource_counts.items())),
            "total_bytes": self.total_bytes,
            "active_job_count": self.active_job_count,
            "conflict_codes": list(self.conflict_codes),
        }


def _row_id(table, row: dict[str, object]) -> str | None:
    if len(table.primary_key.columns) != 1:
        return None
    return str(row[table.primary_key.columns[0].name])


def _notebook_owner(db: Session, notebook: Notebook) -> str | None:
    if notebook.owner_id is not None:
        return notebook.owner_id
    if notebook.course_id is None:
        return None
    course = db.get(Course, notebook.course_id)
    return course.owner_id if course is not None else None


def _notebook_owner_paths(db: Session, notebook: Notebook | None) -> set[str | None]:
    if notebook is None:
        return {None}
    owners = {_notebook_owner(db, notebook)}
    if notebook.course_id is not None:
        course = db.get(Course, notebook.course_id)
        owners.add(course.owner_id if course is not None else None)
    return owners


def build_account_claim_manifest(db: Session, *, source_owner_id: str) -> AccountClaimManifest:
    """Inventory every FK descendant of owned courses/notebooks, failing closed.

    An edge is included only when all referenced parents are included for this
    source. If an included relation also points at another owner's data, the
    manifest is non-ready. Known no-FK sidecars are resolved through their
    stable asset/notebook identifiers and dangling rows block the claim.
    """
    if not source_owner_id:
        raise ValueError("source_owner_id is required")

    owned: dict[str, dict[str, set[str]]] = {}
    all_owners: dict[str, dict[str, set[str]]] = {}
    selected_ids: dict[str, set[str]] = {}
    conflicts: set[str] = set()

    all_courses = list(db.scalars(select(Course)))
    courses = [row for row in all_courses if row.owner_id == source_owner_id]
    notebooks = list(db.scalars(select(Notebook)))
    course_ids = {row.id for row in courses}
    selected_notebooks = [row for row in notebooks if _notebook_owner(db, row) == source_owner_id]

    def seed(table_name: str, resource_ids: set[str], owner: str) -> None:
        owned.setdefault(table_name, {})[owner] = set(resource_ids)
        all_owners.setdefault(table_name, {})[owner] = set(resource_ids)
        selected_ids.setdefault(table_name, set()).update(resource_ids)

    seed("courses", course_ids, source_owner_id)
    seed("notebooks", {row.id for row in selected_notebooks if row.owner_id == source_owner_id}, source_owner_id)
    inherited_notebooks = {row.id for row in selected_notebooks if row.owner_id is None}
    owned.setdefault("notebooks", {}).setdefault(source_owner_id, set()).update(inherited_notebooks)
    all_owners.setdefault("notebooks", {}).setdefault(source_owner_id, set()).update(inherited_notebooks)
    selected_ids.setdefault("notebooks", set()).update(inherited_notebooks)
    metadata = Base.metadata
    all_table_names = set(metadata.tables)
    directly_owned_tables = {
        table.name for table in metadata.tables.values()
        if "owner_id" in table.c and table.name not in _SYSTEM_TABLES
    }
    reachable_table_names = {"courses", "notebooks"} | directly_owned_tables
    table_graph_changed = True
    while table_graph_changed:
        table_graph_changed = False
        for table in metadata.sorted_tables:
            if table.name in reachable_table_names:
                continue
            if any(fk.column.table.name in reachable_table_names for fk in table.foreign_keys):
                reachable_table_names.add(table.name)
                table_graph_changed = True
    unclassified = all_table_names - reachable_table_names - _SYSTEM_TABLES - _SIDECAR_TABLES
    if unclassified:
        conflicts.add("unmapped_resource_table")
    for table_name in sorted(directly_owned_tables - {"courses", "notebooks"}):
        table = metadata.tables[table_name]
        primary_key = list(table.primary_key.columns)
        if len(primary_key) != 1:
            conflicts.add("unsupported_resource_identity")
            continue
        ids = {str(value) for value in db.execute(select(primary_key[0]).where(
            table.c.owner_id == source_owner_id,
        )).scalars()}
        if ids:
            seed(table_name, ids, source_owner_id)
    # Include durable children connected to ownerless legacy notebooks through
    # their explicit Notebook FK; the course-root walk cannot infer owner_id
    # for tables whose only parent has no owner column.
    for table in metadata.sorted_tables:
        if table.name in selected_ids or table.name in _SYSTEM_TABLES or len(table.primary_key.columns) != 1:
            continue
        for fk in table.foreign_keys:
            if fk.column.table.name != "notebooks":
                continue
            child_ids: set[str] = set()
            for notebook_id in inherited_notebooks:
                child_ids.update(str(value) for value in db.execute(select(table.primary_key.columns[0]).where(
                    fk.parent == notebook_id,
                )).scalars())
            if child_ids:
                seed(table.name, child_ids, source_owner_id)
    # Legacy ownerless tasks can still be tied to a root through their FK graph.
    # Copy their IDs into the claim ledger when the graph resolves them.
    for table_name in ("curriculum_imports",):
        table = metadata.tables.get(table_name)
        if table is None or len(table.primary_key.columns) != 1:
            continue
        key = table.primary_key.columns[0]
        ids = set()
        if "owner_id" in table.c:
            ids.update(str(value) for value in db.execute(select(key).where(
                table.c.owner_id == source_owner_id,
            )).scalars())
        forest_table = metadata.tables["forest_jobs"]
        ids.update(str(value) for value in db.execute(
            select(key).join(forest_table, forest_table.c.curriculum_import_id == key)
            .where(forest_table.c.owner_id == source_owner_id),
        ).scalars())
        if "course_id" in table.c and course_ids:
            ids.update(str(value) for value in db.execute(
                select(key).where(table.c.course_id.in_(course_ids)),
            ).scalars())
        if ids:
            seed(table_name, ids, source_owner_id)

    # Load explicit root owner mappings for detecting links to other users.
    for row in all_courses:
        if row.owner_id:
            all_owners.setdefault("courses", {}).setdefault(row.owner_id, set()).add(row.id)
    course_by_id = {row.id: row for row in all_courses}
    for row in notebooks:
        owner = _notebook_owner(db, row)
        if owner:
            all_owners.setdefault("notebooks", {}).setdefault(owner, set()).add(row.id)
        if owner == source_owner_id and row.course_id is not None:
            parent_course = course_by_id.get(row.course_id)
            if parent_course is not None and parent_course.owner_id not in {None, source_owner_id}:
                conflicts.add("cross_owner_relation")
    owned_course_ids = {row.id for row in all_courses if row.owner_id == source_owner_id}
    for row in notebooks:
        if row.course_id in owned_course_ids and _notebook_owner(db, row) not in {
            None, source_owner_id,
        }:
            conflicts.add("cross_owner_relation")
    # Assets are referenced from NotebookAsset join rows, so FK traversal from
    # notebook roots cannot discover them in the child-to-parent direction.
    notebook_by_id = {row.id: row for row in notebooks}
    notebook_asset_table = metadata.tables["notebook_assets"]
    notebook_attachment_table = metadata.tables["notebook_attachments"]
    attachment_rows = list(db.execute(select(notebook_attachment_table)).mappings())
    materials = list(db.scalars(select(Material)))

    def register_asset_reference(asset_id: str, owners: set[str | None]) -> None:
        for owner in owners - {None}:
            all_owners.setdefault("assets", {}).setdefault(owner, set()).add(asset_id)
        if source_owner_id in owners:
            owned.setdefault("assets", {}).setdefault(source_owner_id, set()).add(asset_id)
            selected_ids.setdefault("assets", set()).add(asset_id)

    for link in db.execute(select(notebook_asset_table)).mappings():
        linked_asset_id = str(link["asset_id"])
        linked_notebook = notebook_by_id.get(str(link["notebook_id"]))
        reference_owners = _notebook_owner_paths(db, linked_notebook)
        register_asset_reference(linked_asset_id, reference_owners)
        if link["detached_at"] is not None and source_owner_id in reference_owners:
            conflicts.add("shared_asset_across_owners")

    for row in attachment_rows:
        attachment_notebook = notebook_by_id.get(str(row["notebook_id"]))
        owners = _notebook_owner_paths(db, attachment_notebook)
        if row["course_id"]:
            course = course_by_id.get(str(row["course_id"]))
            owners.add(course.owner_id if course is not None else None)
        if row["asset_id"]:
            register_asset_reference(str(row["asset_id"]), owners)
        if source_owner_id in owners:
            selected_ids.setdefault("notebook_attachments", set()).add(str(row["id"]))

    for material in materials:
        if material.asset_id is None:
            continue
        owners: set[str | None] = set()
        if material.notebook_id is not None:
            owners.update(_notebook_owner_paths(db, notebook_by_id.get(material.notebook_id)))
        if material.course_id is not None:
            course = course_by_id.get(material.course_id)
            owners.add(course.owner_id if course is not None else None)
        if not owners:
            owners.add(None)
        register_asset_reference(material.asset_id, owners)

    deferred_rows: set[tuple[str, str]] = set()
    changed = True
    while changed:
        changed = False
        for table in metadata.sorted_tables:
            if table.name in _SYSTEM_TABLES or table.name in {"courses", "notebooks"}:
                continue
            if len(table.primary_key.columns) != 1:
                for fk in table.foreign_keys:
                    parent_ids = owned.get(fk.column.table.name, {}).get(source_owner_id, set())
                    if parent_ids and db.execute(
                        select(fk.parent).where(fk.parent.in_(parent_ids)).limit(1)
                    ).first():
                        conflicts.add("unsupported_resource_identity")
                        break
                continue
            for fk in table.foreign_keys:
                parent = fk.column.table
                parent_ids = owned.get(parent.name, {}).get(source_owner_id, set())
                if not parent_ids:
                    continue
                rows = db.execute(select(table).where(fk.parent.in_(parent_ids))).mappings()
                for mapping in rows:
                    row = dict(mapping)
                    resource_id = _row_id(table, row)
                    if resource_id is None:
                        continue
                    related_owners: set[str] = set()
                    parent_ids_by_fk: list[tuple[str, object]] = []
                    for child_fk in table.foreign_keys:
                        ref_id = row.get(child_fk.parent.name)
                        if ref_id is None:
                            continue
                        target = child_fk.column.table
                        parent_ids_by_fk.append((target.name, ref_id))
                        for owner, ids in all_owners.get(target.name, {}).items():
                            if str(ref_id) in ids:
                                related_owners.add(owner)
                    if any(owner != source_owner_id for owner in related_owners):
                        if source_owner_id in related_owners:
                            conflicts.add("cross_owner_relation")
                        continue
                    if source_owner_id not in related_owners:
                        continue
                    # Every non-null FK must resolve to a row owned by this source.
                    unresolved = False
                    for parent_name, ref_id in parent_ids_by_fk:
                        parent_table = metadata.tables[parent_name]
                        parent_pk = list(parent_table.primary_key.columns)
                        if len(parent_pk) != 1:
                            unresolved = True
                            deferred_rows.add((table.name, resource_id))
                            break
                        known_owners = all_owners.get(parent_name, {})
                        source_parent_ids = known_owners.get(source_owner_id, set())
                        if str(ref_id) not in source_parent_ids and not known_owners:
                            exists = db.execute(
                                select(parent_pk[0]).where(parent_pk[0] == ref_id).limit(1)
                            ).first()
                            if exists:
                                deferred_rows.add((table.name, resource_id))
                            else:
                                conflicts.add("dangling_resource_reference")
                            unresolved = True
                            break
                        if str(ref_id) not in source_parent_ids:
                            exists = db.execute(
                                select(parent_pk[0]).where(parent_pk[0] == ref_id).limit(1)
                            ).first()
                            if exists:
                                conflicts.add("cross_owner_relation")
                            else:
                                conflicts.add("dangling_resource_reference")
                            unresolved = True
                            break
                    if unresolved:
                        continue
                    deferred_rows.discard((table.name, resource_id))
                    bucket = owned.setdefault(table.name, {}).setdefault(source_owner_id, set())
                    if resource_id not in bucket:
                        bucket.add(resource_id)
                        selected_ids.setdefault(table.name, set()).add(resource_id)
                        all_owners.setdefault(table.name, {}).setdefault(source_owner_id, set()).add(resource_id)
                        changed = True
    if deferred_rows:
        conflicts.add("unresolved_resource_ownership")

    # Notebook relations are semantically two-ended, even though generic FK
    # closure sees them as a pair of parents. Explicitly diagnose one-sided links.
    relation_rows = list(db.scalars(select(NotebookRelation)))
    for relation in relation_rows:
        source = db.get(Notebook, relation.source_notebook_id)
        target = db.get(Notebook, relation.target_notebook_id)
        source_owner = _notebook_owner(db, source) if source else None
        target_owner = _notebook_owner(db, target) if target else None
        if source_owner == source_owner_id and target_owner != source_owner_id or target_owner == source_owner_id and source_owner != source_owner_id:
            conflicts.add("cross_owner_relation")

    # These legacy tables intentionally lack FK constraints; resolve through IDs.
    assets = list(db.scalars(select(Asset)))
    notebook_ids = selected_ids.get("notebooks", set())
    asset_owners: dict[str, set[str | None]] = {}
    for row in db.execute(select(Base.metadata.tables["notebook_assets"])).mappings():
        if row["detached_at"] is not None:
            continue
        notebook = notebook_by_id.get(str(row["notebook_id"]))
        asset_owners.setdefault(str(row["asset_id"]), set()).update(
            _notebook_owner_paths(db, notebook)
        )
    for row in attachment_rows:
        attachment_notebook = notebook_by_id.get(str(row["notebook_id"]))
        if row["asset_id"]:
            owners = asset_owners.setdefault(str(row["asset_id"]), set())
            owners.update(_notebook_owner_paths(db, attachment_notebook))
            if row["course_id"]:
                course = course_by_id.get(str(row["course_id"]))
                owners.add(course.owner_id if course is not None else None)
    for material in materials:
        if material.asset_id is None:
            continue
        owners = asset_owners.setdefault(material.asset_id, set())
        if material.notebook_id is not None:
            notebook = notebook_by_id.get(material.notebook_id)
            owners.update(_notebook_owner_paths(db, notebook))
        if material.course_id is not None:
            course = course_by_id.get(material.course_id)
            owners.add(course.owner_id if course is not None else None)
        if material.notebook_id is None and material.course_id is None:
            owners.add(None)
    # Detached owner links remain recoverable and still define asset ownership.
    for row in db.execute(select(Base.metadata.tables["notebook_assets"]).where(
        Base.metadata.tables["notebook_assets"].c.detached_at.is_not(None),
    )).mappings():
        notebook = notebook_by_id.get(str(row["notebook_id"]))
        owners = _notebook_owner_paths(db, notebook)
        if source_owner_id in owners:
            asset_owners.setdefault(str(row["asset_id"]), set()).update(owners)
    asset_ids = selected_ids.get("assets", set())
    existing_asset_ids = {row.id for row in assets}
    if asset_ids - existing_asset_ids:
        conflicts.add("dangling_asset_reference")
    for asset in assets:
        owners_for_asset = asset_owners.get(asset.id, set())
        if asset.id in asset_ids and (
            None in owners_for_asset or any(owner != source_owner_id for owner in owners_for_asset)
        ):
            conflicts.add("shared_asset_across_owners")

    budgets = list(db.scalars(select(FileProcessingBudget)))
    for budget in budgets:
        if budget.asset_id in asset_ids:
            if budget.notebook_id and budget.notebook_id not in notebook_ids:
                conflicts.add("cross_owner_budget_reference")
            selected_ids.setdefault("file_processing_budgets", set()).add(budget.asset_id)
            owned.setdefault("file_processing_budgets", {}).setdefault(source_owner_id, set()).add(budget.asset_id)
            all_owners.setdefault("file_processing_budgets", {}).setdefault(source_owner_id, set()).add(budget.asset_id)
            # It is keyed by the parent Asset, so its ledger resource key is
            # that same asset ID and the row itself remains attached.
        elif budget.notebook_id in notebook_ids:
            conflicts.add("dangling_budget_asset")
        elif budget.notebook_id and budget.notebook_id not in {n.id for n in notebooks}:
            conflicts.add("dangling_budget_notebook")

    reservations = list(db.scalars(select(ProviderUsageReservation)))
    for reservation in reservations:
        if reservation.asset_id in asset_ids:
            if reservation.notebook_id and reservation.notebook_id not in notebook_ids:
                conflicts.add("cross_owner_reservation_reference")
            selected_ids.setdefault("provider_usage_reservations", set()).add(reservation.id)
            owned.setdefault("provider_usage_reservations", {}).setdefault(source_owner_id, set()).add(reservation.id)
            all_owners.setdefault("provider_usage_reservations", {}).setdefault(source_owner_id, set()).add(reservation.id)
        elif reservation.notebook_id in notebook_ids:
            conflicts.add("dangling_reservation_asset")

    for checkpoint in db.scalars(select(ProcessingStep)):
        if checkpoint.scope in asset_ids:
            selected_ids.setdefault("processing_steps", set()).add(checkpoint.id)
            owned.setdefault("processing_steps", {}).setdefault(source_owner_id, set()).add(checkpoint.id)
            all_owners.setdefault("processing_steps", {}).setdefault(source_owner_id, set()).add(checkpoint.id)
    for attachment in db.execute(
        select(Base.metadata.tables["notebook_attachments"])
    ).mappings():
        if attachment["notebook_id"] in notebook_ids:
            selected_ids.setdefault("notebook_attachments", set()).add(str(attachment["id"]))
            owned.setdefault("notebook_attachments", {}).setdefault(source_owner_id, set()).add(str(attachment["id"]))
            all_owners.setdefault("notebook_attachments", {}).setdefault(source_owner_id, set()).add(str(attachment["id"]))
    # Legacy ownerless imports are classified only if their explicit course FK
    # or linked ForestJob resolves them to this source; never infer from text.
    for record in db.scalars(select(CurriculumImport).where(CurriculumImport.owner_id.is_(None))):
        forest_table = Base.metadata.tables["forest_jobs"]
        linked_job = db.scalar(select(forest_table.c.owner_id).where(
            forest_table.c.curriculum_import_id == record.id,
        ).limit(1))
        course_id = record.course_id if hasattr(record, "course_id") else None
        course = db.get(Course, course_id) if course_id else None
        if linked_job not in {None, source_owner_id}:
            conflicts.add("cross_owner_relation")
        elif (linked_job == source_owner_id) or (course is not None and course.owner_id == source_owner_id):
            selected_ids.setdefault("curriculum_imports", set()).add(record.id)
            owned.setdefault("curriculum_imports", {}).setdefault(source_owner_id, set()).add(record.id)
            all_owners.setdefault("curriculum_imports", {}).setdefault(source_owner_id, set()).add(record.id)
        else:
            conflicts.add("unattributable_curriculum_import")

    resource_counts = {name: len(ids) for name, ids in selected_ids.items() if ids}
    resource_counts.setdefault("courses", len(course_ids))
    resource_counts.setdefault("notebooks", len(selected_notebooks))
    total_bytes = sum(
        int(row.byte_size or 0) for row in assets if row.id in asset_ids
    )
    active_job_count = 0
    active_states = {"pending", "queued", "processing", "running", "in_progress"}
    # Make the manifest closed over every directly-owned table. A newly added
    # owner table may not have an FK path from courses/notebooks; include its
    # rows in the ledger instead of silently omitting them from lifecycle work.
    for table_name in sorted(directly_owned_tables):
        table = metadata.tables[table_name]
        if len(table.primary_key.columns) != 1:
            if db.execute(select(table).where(table.c.owner_id == source_owner_id).limit(1)).first():
                conflicts.add("unsupported_resource_identity")
            continue
        key_column = table.primary_key.columns[0]
        owned_ids = {str(value) for value in db.execute(select(key_column).where(
            table.c.owner_id == source_owner_id,
        )).scalars()}
        if table_name == "curriculum_imports":
            forest = metadata.tables["forest_jobs"]
            owned_ids.update(str(value) for value in db.execute(
                select(key_column).join(forest, forest.c.curriculum_import_id == key_column)
                .where(forest.c.owner_id == source_owner_id),
            ).scalars())
            if "course_id" in table.c and course_ids:
                owned_ids.update(str(value) for value in db.execute(
                    select(key_column).where(table.c.course_id.in_(course_ids)),
                ).scalars())
        inventoried = selected_ids.setdefault(table_name, set())
        if owned_ids - inventoried:
            inventoried.update(owned_ids)
            if table_name not in {"courses", "notebooks", "curriculum_imports"}:
                # Direct owner is a sufficient explicit classification even if
                # this resource is not connected through a legacy FK edge.
                row_table = table
                selected_rows = db.execute(select(row_table).where(key_column.in_(owned_ids))).mappings()
                for row in selected_rows:
                    for fk in row_table.foreign_keys:
                        value = row[fk.parent.name]
                        if value is None:
                            continue
                        parent_table = fk.column.table
                        parent = db.execute(select(parent_table).where(
                            fk.column == value,
                        )).mappings().first()
                        if (
                            parent is not None
                            and "owner_id" in parent_table.c
                            and parent["owner_id"] not in {None, source_owner_id}
                        ):
                            conflicts.add("cross_owner_relation")
    for table_name, ids in selected_ids.items():
        if table_name not in metadata.tables or not ids:
            continue
        table = metadata.tables[table_name]
        status_column = table.c.get("status")
        if status_column is None:
            status_column = table.c.get("phase")
        if status_column is None or len(table.primary_key.columns) != 1 or not (
            "job" in table_name or "lease_token" in table.c
        ):
            continue
        key_column = table.primary_key.columns[0]
        active_job_count += sum(
            str(status).lower() in active_states
            for status in db.execute(select(status_column).where(key_column.in_(ids))).scalars()
        )
    for table_name, ids in selected_ids.items():
        if not ids or table_name not in metadata.tables:
            continue
        table = metadata.tables[table_name]
        if "lease_token" not in table.c or len(table.primary_key.columns) != 1:
            continue
        active_leases = db.execute(select(table.c.id).where(
            next(iter(table.primary_key.columns)).in_(ids), table.c.lease_token.is_not(None),
        ).limit(1)).first()
        if active_leases:
            active_job_count += 1
    if active_job_count:
        conflicts.add("active_jobs_require_quiescence")

    # Hash full selected row values, including versions/content fingerprints, while
    # keeping all values private. Any source edit after preview changes this digest.
    row_fingerprints: dict[str, list[dict[str, str | None]]] = {}
    for table_name, ids in sorted(selected_ids.items()):
        if not ids or table_name not in metadata.tables:
            continue
        table = metadata.tables[table_name]
        if len(table.primary_key.columns) != 1:
            conflicts.add("unsupported_resource_identity")
            continue
        key_column = table.primary_key.columns[0]
        rows = db.execute(
            select(table).where(key_column.in_(ids)).order_by(*table.primary_key.columns)
        ).mappings()
        row_fingerprints[table_name] = []
        for row in rows:
            row_fingerprints[table_name].append({
                column.name: (
                    row[column.name].isoformat() if hasattr(row[column.name], "isoformat")
                    else row[column.name].hex() if isinstance(row[column.name], bytes)
                    else None if row[column.name] is None
                    else str(row[column.name])
                )
                for column in table.columns
            })
    # Files are outside SQL row hashes. Bind Asset metadata to verified bytes so
    # a changed/missing file cannot be silently claimed from a stale preview.
    file_fingerprints: dict[str, str] = {}
    for asset in assets:
        if asset.id not in asset_ids:
            continue
        try:
            file_path = storage_path(asset)
            digest = hashlib.sha256()
            with file_path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            file_fingerprints[asset.id] = digest.hexdigest()
            if digest.hexdigest() != asset.sha256:
                conflicts.add("asset_hash_mismatch")
        except Exception:
            conflicts.add("asset_file_unavailable")
    cover_table = metadata.tables["notebook_cover_assets"]
    for row in db.execute(select(cover_table).where(cover_table.c.notebook_id.in_(notebook_ids))).mappings():
        asset = db.get(Asset, row["asset_id"])
        if asset is None:
            conflicts.add("dangling_cover_asset")
            continue
        try:
            file_fingerprints["cover:" + asset.id] = hashlib.sha256(storage_path(asset).read_bytes()).hexdigest()
        except Exception:
            conflicts.add("cover_file_unavailable")
    for attachment_id in selected_ids.get("notebook_attachments", set()):
        row = db.execute(select(Base.metadata.tables["notebook_attachments"]).where(
            Base.metadata.tables["notebook_attachments"].c.id == attachment_id,
        )).mappings().first()
        if row is None or row["asset_id"] is not None:
            continue
        from app.notes.attachments import attachment_path
        try:
            from types import SimpleNamespace
            path = attachment_path(SimpleNamespace(
                notebook_id=row["notebook_id"], stored_filename=row["stored_filename"],
            ))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            file_fingerprints["attachment:" + attachment_id] = digest
        except Exception:
            conflicts.add("attachment_file_unavailable")
    # Historical Notebook revisions can retain inline image paths independent
    # of current Assets. Their closure is covered only when stored as Assets;
    # legacy raw paths remain visible to the unmapped-media review.
    if any("notebook" in name or "revision" in name for name in unclassified):
        conflicts.add("unmapped_resource_table")
    canonical = {
        "version": MANIFEST_VERSION,
        "source_owner_id": source_owner_id,
        "resources": row_fingerprints,
        "total_bytes": total_bytes,
        "files": file_fingerprints,
        "conflict_codes": sorted(conflicts),
    }
    digest = hashlib.sha256(
        json.dumps(canonical, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return AccountClaimManifest(
        manifest_version=MANIFEST_VERSION,
        manifest_hash=digest,
        ready=not conflicts,
        resource_counts=resource_counts,
        total_bytes=total_bytes,
        active_job_count=active_job_count,
        conflict_codes=tuple(sorted(conflicts)),
        resource_ids={name: tuple(sorted(ids)) for name, ids in selected_ids.items()},
    )
