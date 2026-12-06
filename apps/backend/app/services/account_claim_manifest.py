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
    Notebook,
    NotebookRelation,
    ProcessingStep,
    ProviderUsageReservation,
)

MANIFEST_VERSION = 1
_SYSTEM_TABLES = {
    "user_principals", "account_claims", "account_claim_items", "auth_inbox",
    # This is a global audit of legacy unmapped files, not user-owned content.
    "asset_migration_issues",
}
_SIDECAR_TABLES = {
    "curriculum_imports", "file_processing_budgets", "processing_steps",
    "provider_usage_reservations",
}


@dataclass(frozen=True)
class AccountClaimManifest:
    manifest_version: int
    manifest_hash: str
    ready: bool
    resource_counts: dict[str, int]
    total_bytes: int
    active_job_count: int
    conflict_codes: tuple[str, ...]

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
    seed("notebooks", {row.id for row in selected_notebooks}, source_owner_id)
    metadata = Base.metadata
    all_table_names = set(metadata.tables)
    reachable_table_names = {"courses", "notebooks"}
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

    # Assets are referenced from NotebookAsset join rows, so FK traversal from
    # notebook roots cannot discover them in the child-to-parent direction.
    notebook_by_id = {row.id: row for row in notebooks}
    notebook_asset_table = metadata.tables["notebook_assets"]
    for link in db.execute(select(notebook_asset_table)).mappings():
        linked_notebook_id = str(link["notebook_id"])
        linked_asset_id = str(link["asset_id"])
        linked_notebook = notebook_by_id.get(linked_notebook_id)
        owner = _notebook_owner(db, linked_notebook) if linked_notebook else None
        if owner:
            all_owners.setdefault("assets", {}).setdefault(owner, set()).add(linked_asset_id)
        if owner == source_owner_id:
            owned.setdefault("assets", {}).setdefault(source_owner_id, set()).add(linked_asset_id)
            selected_ids.setdefault("assets", set()).add(linked_asset_id)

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
    asset_ids = selected_ids.get("assets", set())
    notebook_ids = selected_ids.get("notebooks", set())
    existing_asset_ids = {row.id for row in assets}
    if asset_ids - existing_asset_ids:
        conflicts.add("dangling_asset_reference")
    asset_owner: dict[str, set[str]] = {}
    for row in db.execute(select(Base.metadata.tables["notebook_assets"])).mappings():
        if row["detached_at"] is None:
            asset_owner.setdefault(str(row["asset_id"]), set()).add(str(row["notebook_id"]))
    for asset in assets:
        linked_notebooks = asset_owner.get(asset.id, set())
        owners_for_asset = {
            _notebook_owner(db, notebook) for notebook in notebooks if notebook.id in linked_notebooks
        }
        owners_for_asset.discard(None)
        if asset.id in asset_ids and len(owners_for_asset) > 1:
            conflicts.add("shared_asset_across_owners")

    budgets = list(db.scalars(select(FileProcessingBudget)))
    for budget in budgets:
        if budget.asset_id in asset_ids:
            if budget.notebook_id and budget.notebook_id not in notebook_ids:
                conflicts.add("cross_owner_budget_reference")
            selected_ids.setdefault("file_processing_budgets", set()).add(budget.asset_id)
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
        elif reservation.notebook_id in notebook_ids:
            conflicts.add("dangling_reservation_asset")

    for checkpoint in db.scalars(select(ProcessingStep)):
        if checkpoint.scope in asset_ids:
            selected_ids.setdefault("processing_steps", set()).add(checkpoint.id)
    if db.scalar(select(CurriculumImport.id).limit(1)) is not None:
        # CurriculumImport has no owner and must never be guessed from job text.
        conflicts.add("unattributable_curriculum_import")

    resource_counts = {name: len(ids) for name, ids in selected_ids.items() if ids}
    resource_counts.setdefault("courses", len(course_ids))
    resource_counts.setdefault("notebooks", len(selected_notebooks))
    total_bytes = sum(
        int(row.byte_size or 0) for row in assets if row.id in asset_ids
    )
    active_job_count = 0
    active_states = {"pending", "queued", "processing", "running", "in_progress"}
    for table_name, ids in selected_ids.items():
        if "job" not in table_name or table_name not in metadata.tables or not ids:
            continue
        table = metadata.tables[table_name]
        status_column = table.c.get("status")
        if status_column is None:
            status_column = table.c.get("phase")
        if status_column is None or len(table.primary_key.columns) != 1:
            continue
        key_column = table.primary_key.columns[0]
        active_job_count += sum(
            str(status).lower() in active_states
            for status in db.execute(
                select(status_column).where(key_column.in_(ids))
            ).scalars()
        )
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
    canonical = {
        "version": MANIFEST_VERSION,
        "source_owner_id": source_owner_id,
        "resources": row_fingerprints,
        "total_bytes": total_bytes,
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
    )
