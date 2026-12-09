"""Generate a Notebook fragment from Document IR and merge it safely.

Pipeline: persisted plan -> batched composition -> schema/source validation ->
append-only merge with revision CAS -> source relations -> derived index.
"""

from __future__ import annotations

import copy
import json
import logging
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import and_, or_, select, update
from sqlalchemy.orm import aliased

from app.core.config import settings
from app.db.database import SessionLocal
from app.db.models import (
    DocumentBlock,
    DocumentPage,
    DocumentParseRun,
    Notebook,
    NotebookAsset,
    NotebookBlockSource,
    NotebookGenerationInput,
    NotebookGenerationJob,
)
from app.document_processing.checkpoints import WorkPending
from app.forest.notebook_relations import enqueue_notebook_relations
from app.generation.composer import (
    CompositionError,
    combine_compositions,
    compose,
)
from app.generation.context import GenerationInputError, current_outline
from app.generation.figures import append_source_figures
from app.generation.planner import build_plan, units_by_id
from app.generation.quality_gate import inspect_generated_math
from app.generation.resume import compose_batch
from app.notes.document import (
    CALLOUT_TONES,
    MAX_LATEX,
    DocumentValidationError,
    load_document,
    normalize_document,
    validate_document,
)
from app.notes.store import DocumentConflict, body_fingerprint, write_document
from app.services.notebook_generation_inputs import cancel_generation_inputs
from app.services.principal_registry import active_principal, eligible_task_owner
from app.services.processing_budget import (
    processing_budget_scope,
)
from app.services.task_scheduler import reserve_task_slot
from app.services.worker_leases import (
    ClaimedTaskId,
    active_task_principal,
    maintain_task_lease,
    refresh_task_attempt,
)

PROMPT_VERSION = "notebook-generation-markdown-batch-v1"
logger = logging.getLogger(__name__)


def claim_next_generation_job() -> str | None:
    with SessionLocal() as db:
        # A notebook is a serial write stream. Do not claim its next job while
        # another generation for it is pending or processing.
        busy = aliased(NotebookGenerationJob)
        available = ~select(busy.id).where(
            busy.notebook_id == NotebookGenerationJob.notebook_id,
            or_(busy.status.in_(("processing", "cancel_requested")),
                and_(busy.status == 'pending', or_(
                    busy.created_at < NotebookGenerationJob.created_at,
                    and_(busy.created_at == NotebookGenerationJob.created_at,
                         busy.id < NotebookGenerationJob.id)))),
        ).exists()
        blocked_owners: set[str] = set()
        while True:
            query = select(NotebookGenerationJob.id, NotebookGenerationJob.owner_id).where(
                NotebookGenerationJob.status == "pending",
                eligible_task_owner(NotebookGenerationJob),
                available,
            )
            if blocked_owners:
                query = query.where(NotebookGenerationJob.owner_id.not_in(blocked_owners))
            candidate = db.execute(query.order_by(
                NotebookGenerationJob.updated_at, NotebookGenerationJob.created_at, NotebookGenerationJob.id,
            ).with_for_update(skip_locked=True).limit(1)).first()
            if candidate is None:
                return None
            job_id, owner_id = candidate
            admission = reserve_task_slot(db, owner_id)
            if admission is None:
                db.rollback()
                return None
            if admission:
                break
            db.rollback()
            blocked_owners.add(owner_id)
        lease_token = str(uuid.uuid4())
        result = db.execute(update(NotebookGenerationJob).where(
            NotebookGenerationJob.id == job_id,
            NotebookGenerationJob.status == "pending",
            # Recheck in the write statement: another runner may have claimed
            # a different job for the same Notebook after our SELECT.
            available,
        ).values(status="processing", attempt_count=NotebookGenerationJob.attempt_count + 1,
                 lease_token=lease_token,
                 error_code=None, error_message=None, finished_at=None,
                 updated_at=datetime.now(UTC)))
        db.commit()
        return ClaimedTaskId(job_id, lease_token) if result.rowcount == 1 else None


@maintain_task_lease(NotebookGenerationJob)
def process_generation_job(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(NotebookGenerationJob, job_id)
        if job is None or not refresh_task_attempt(db, job, statuses=("processing", "cancel_requested")):
            return
        attempt = job.attempt_count
        if not _checkpoint(db, job, attempt):
            return
        snapshot = _parse_json(job.input_snapshot_json) or {}
        llm_route = snapshot.get('processing_route') == 'llm'
        model_steps = 0
        def check_provider_request():
            if not _checkpoint(db, job, attempt) or not _owned_notebook(db, job):
                raise CompositionError('任务已停止或笔记归属已变化', code='cancelled')
            _validate_snapshot_sources(db, job.notebook_id, snapshot)
            db.commit()
        try:
            _validate_snapshot_sources(db, job.notebook_id, snapshot)
        except GenerationInputError as exc:
            _fail_inputs(db, job, exc.code, str(exc), attempt)
            return
        plan = _parse_json(job.knowledge_plan_json) if job.knowledge_plan_json else None
        if plan is None:
            if not _guard_processing(db, job.id, attempt):
                db.rollback()
                _checkpoint(db, job, attempt)
                return
            notebook = db.get(Notebook, job.notebook_id, populate_existing=True)
            if notebook is None or notebook.deleted_at is not None:
                _fail_inputs(db, job, "notebook_unavailable", "笔记已删除或不可用", attempt)
                return
            stored = load_document(notebook.document_json)
            if stored.warning:
                _fail_inputs(db, job, "document_validation_failed", stored.warning, attempt)
                return
            # Queued jobs may start after another append or history restore.
            # Preserve source versions, but plan against the current body and
            # retain the enqueue revision for audit.
            snapshot.setdefault("initial_base_document_revision", job.base_document_revision)
            snapshot["base_document_revision"] = notebook.document_revision
            snapshot["current_document"] = stored.content
            snapshot["current_outline"] = current_outline(stored.content)
            snapshot["consumed_parse_run_ids"] = _consumed_parse_runs(db, job.notebook_id)
            job.input_snapshot_json = json.dumps(snapshot, ensure_ascii=False)
            job.base_document_revision = notebook.document_revision
            try:
                plan = build_plan(snapshot)
            except Exception as exc:
                code = getattr(exc, "code", "")
                if not isinstance(code, str) or not code.startswith("budget_"):
                    code = "plan_failed"
                _fail_inputs(db, job, code, f"生成计划构建失败：{exc}", attempt)
                return
            job.knowledge_plan_json = json.dumps(plan, ensure_ascii=False)
            job.input_snapshot_json = json.dumps(snapshot, ensure_ascii=False)
            db.commit()
        # A different job may have completed these versions while this job was
        # failed or yielded. Keep the immutable cache inputs, but dispatch only
        # units whose source versions still need an append.
        consumed_runs = set(_consumed_parse_runs(db, job.notebook_id))
        active_units = {
            unit['unit_id']: unit for unit in plan.get('units') or []
            if unit.get('intent') != 'skip' and unit.get('parse_run_id') not in consumed_runs
        }
        if plan.get('units') and not active_units:
            _complete_without_append(db, job, attempt)
            return
        append_plan = {**plan, 'units': list(active_units.values())}
        generator = job.generator or settings.notebook_generator
        try:
            compositions = []
            def fresh_composition(snapshot, plan, batch, *, generator):
                nonlocal model_steps
                if llm_route and model_steps >= 2:
                    raise WorkPending()
                ids = units_by_id(plan)
                assets = sorted({ids[unit_id]['source_asset_id'] for unit_id in batch
                                 if unit_id in ids and ids[unit_id].get('source_asset_id')})
                from app.ai.request_control import request_checkpoint
                with request_checkpoint(check_provider_request), processing_budget_scope(asset_ids=assets, notebook_id=job.notebook_id,
                        stage='compose', job_id=job.id, step_key=','.join(batch), kind='text'):
                    check_provider_request()
                    result = compose(snapshot, plan, batch, generator=generator)
                if generator != 'deepseek':
                    result.nodes = _normalize_model_blocks(result.nodes)
                if not _guard_processing(db, job.id, attempt):
                    raise CompositionError('任务已停止', code='cancelled')
                _validate_snapshot_sources(db, job.notebook_id, snapshot, lock=True)
                model_steps += 1
                return result
            for original_batch in plan.get("batches") or []:
                batch = [unit_id for unit_id in original_batch if unit_id in active_units]
                if not batch:
                    continue
                if not _checkpoint(db, job, attempt):
                    return
                # Do not hold a read transaction across a network/model call.
                db.commit()
                compositions.append(compose_batch(db, job.id, snapshot, plan, batch, generator,
                    compose_impl=fresh_composition, allow_uncached_invalid=not llm_route))
                if not _checkpoint(db, job, attempt):
                    return
        except WorkPending:
            _yield_generation(db, job, attempt)
            return
        except DocumentValidationError as exc:
            _fail_inputs(db, job, 'document_validation_failed', str(exc), attempt)
            return
        except (CompositionError, GenerationInputError) as exc:
            _fail_inputs(db, job, getattr(exc, "code", "generation_failed"), str(exc), attempt)
            return
        except Exception as exc:  # provider boundary; keep the job retryable
            code = getattr(exc, "code", "")
            if not isinstance(code, str) or not code.startswith("budget_"):
                code = "generation_internal_error"
            _fail_inputs(db, job, code,
                         f"生成任务失败：{type(exc).__name__}", attempt)
            return

        combined = combine_compositions(compositions)
        nodes = combined.nodes
        source_map = combined.source_map
        if not nodes:
            if plan.get("units") and all(
                unit.get("intent") == "skip" for unit in plan["units"]
            ):
                _complete_without_append(db, job, attempt)
                return
            _fail_inputs(db, job, "empty_generation", "没有可追加的正文内容（资料可能已全部覆盖）", attempt)
            return
        normalized_nodes = nodes
        try:
            normalized_nodes = nodes if generator == 'deepseek' else _normalize_model_blocks(nodes)
            candidate_document = normalize_document({"type": "doc", "content": normalized_nodes})
            if generator != 'deepseek':
                math_report = inspect_generated_math(candidate_document)
                if not _accept_generated_math(db, job, generator, math_report, attempt, 0):
                    return
            fragment = validate_document(candidate_document)
            _reject_images(fragment)
            _validate_source_map(fragment, source_map)
        except DocumentValidationError as first_validation_error:
            _fail_inputs(db, job, "document_validation_failed", str(first_validation_error)[:1000], attempt)
            return

        allowed_runs = {
            source["parse_run_id"] for source in snapshot.get("sources") or []
            if isinstance(source, dict) and isinstance(source.get("parse_run_id"), str)
        }
        source_rows = _resolve_source_rows(db, allowed_runs, source_map)
        if source_rows is None:
            _fail_inputs(db, job, "invalid_sources", "生成内容引用了本次输入之外的原文块", attempt)
            return

        try:
            merged = _merge_with_retry(db, job, fragment, source_map, attempt, snapshot, append_plan)
        except WorkPending:
            # A completion observed under the write lock changed the active
            # sources. Reevaluate on the next turn, retaining every paid step.
            _yield_generation(db, job, attempt)
            return
        except GenerationInputError as exc:
            db.rollback()
            _fail_inputs(db, job, exc.code, str(exc), attempt)
            return
        except DocumentValidationError as exc:
            db.rollback()
            _fail_inputs(db, job, "invalid_figure", str(exc)[:1000], attempt)
            return
        if merged is None:
            _fail_inputs(
                db, job, "revision_conflict",
                "正文连续并发更新，自动重试次数已用尽；请手动重试生成",
                attempt,
            )
            return
        notebook, next_revision, created = merged
        try:
            source_rows = _resolve_source_rows(db, allowed_runs, source_map)
            if source_rows is None:
                raise DocumentValidationError("生成图片的来源不存在")
            _write_sources(db, notebook, job, source_rows, source_map)
            job.status = "completed"
            job.lease_token = None
            job.generator = generator
            job.generator_version = combined.generator_version
            job.source_map_json = json.dumps(source_map, ensure_ascii=False)
            job.error_code = job.error_message = None
            job.finished_at = job.updated_at = datetime.now(UTC)
            _complete_inputs(db, job, next_revision)
            if notebook.course_id:
                relation_job = enqueue_notebook_relations(
                    db, notebook.course_id, notebook_id=notebook.id,
                    generated_asset_ids={unit["source_asset_id"] for unit in append_plan["units"]},
                    preferred_source_blocks=source_map.keys(),
                )
                if relation_job is not None:
                    job.relation_job_id = relation_job.id
            db.commit()
        except Exception:
            db.rollback()
            for path in created:
                path.unlink(missing_ok=True)
            raise


def _merge_with_retry(
    db, job: NotebookGenerationJob, fragment: dict[str, Any], source_map: dict[str, list[str]],
    attempt: int, snapshot: dict[str, Any], plan: dict[str, Any],
) -> tuple[Notebook, int, list] | None:
    attempts = 3
    for _ in range(attempts):
        # This write locks the task until body, sources, input statuses and
        # completion commit together. A late cancellation or a second delivery
        # cannot append the same result again.
        if not _guard_processing(db, job.id, attempt):
            db.rollback()
            _checkpoint(db, job, attempt)
            return None
        _validate_snapshot_sources(db, job.notebook_id, snapshot, lock=True)
        consumed_runs = set(_consumed_parse_runs(db, job.notebook_id))
        if any(unit.get('parse_run_id') in consumed_runs for unit in plan.get('units') or []):
            raise WorkPending()
        notebook = db.scalar(select(Notebook).where(
            Notebook.id == job.notebook_id, Notebook.deleted_at.is_(None),
        ).execution_options(populate_existing=True))
        if notebook is None:
            _fail_inputs(db, job, "notebook_unavailable", "笔记已删除或不可用", attempt)
            return None
        current = load_document(notebook.document_json)
        if current.warning:
            _fail_inputs(db, job, "document_validation_failed", current.warning, attempt)
            return None
        content = validate_document(current.content)
        used: set[str] = set()

        def collect(nodes, used=used) -> None:
            for node in nodes or []:
                block_id = (node.get("attrs") or {}).get("blockId")
                if isinstance(block_id, str):
                    used.add(block_id)
                collect(node.get("content"))

        collect(content.get("content"))
        # Move source-map keys with any regenerated block id.
        for node in fragment["content"]:
            attrs = node.get("attrs") or {}
            block_id = attrs.get("blockId")
            if isinstance(block_id, str) and block_id in used:
                new_id = f"ai-{uuid.uuid4().hex[:20]}"
                if block_id in source_map:
                    source_map[new_id] = source_map.pop(block_id)
                attrs["blockId"] = new_id
                node["attrs"] = attrs
                block_id = new_id
            if isinstance(block_id, str):
                used.add(block_id)
        nodes = copy.deepcopy(fragment["content"])
        created = []
        original_keys = set(source_map)
        try:
            append_source_figures(db, notebook.id, snapshot, plan, nodes, source_map, created)
            merged_document = validate_document({
                "type": "doc", "content": [*content["content"], *nodes],
            })
            next_revision, _content = write_document(
                db, notebook, merged_document,
                expected_revision=notebook.document_revision, origin="ai_append",
            )
            db.flush()
            return notebook, next_revision, created
        except DocumentConflict:
            db.rollback()
            for path in created:
                path.unlink(missing_ok=True)
            for key in set(source_map) - original_keys:
                del source_map[key]
            # Reload and retry: append-only merge never overwrites user edits.
            db.expire_all()
            continue
        except Exception:
            db.rollback()
            for path in created:
                path.unlink(missing_ok=True)
            for key in set(source_map) - original_keys:
                del source_map[key]
            raise
    return None


def _reject_images(document: dict[str, Any]) -> None:
    stack = list(document.get("content") or [])
    while stack:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        if node.get("type") == "image":
            raise DocumentValidationError("AI 生成的补充内容不能新增图片资源")
        stack.extend(node.get("content") or [])


def _accept_generated_math(db, job, generator: str, report, attempt: int, retry_count: int) -> bool:
    """Log small diagnostics and stop AI-only failures before formal writes."""
    logger.info(
        "notebook_generation_quality_gate",
        extra={
            "event": "notebook_generation_quality_gate",
            "job_id": job.id,
            "generator": generator,
            "stage": "math_validation",
            "inline_math_count": report.inline_math_count,
            "block_math_count": report.block_math_count,
            "suspected_unstructured_math_count": report.suspected_unstructured_math_count,
            "failure_codes": report.failure_codes,
            "elapsed_ms": report.elapsed_ms,
            "retry_count": retry_count,
            "result": "passed" if report.passed else "blocked",
        },
    )
    if report.passed:
        return True
    issue = next(issue for issue in report.issues if issue.severity == "error")
    block_context = f", block_id={issue.block_id}" if issue.block_id else ""
    _fail_inputs(
        db, job, issue.code,
        f"生成数学内容质量检查未通过：{issue.code}（{issue.node_path}{block_context}）",
        attempt,
    )
    return False


def _normalize_model_blocks(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Repair model formatting and promote standalone raw LaTeX to math nodes."""
    result = copy.deepcopy(nodes)

    def promote_standalone_latex(node: dict[str, Any]) -> None:
        if node.get("type") != "paragraph":
            return
        children = node.get("content")
        if not isinstance(children, list) or not children or any(
            not isinstance(child, dict) or child.get("type") != "text"
            or child.get("marks") for child in children
        ):
            return
        latex = "".join(child.get("text", "") for child in children).strip()
        if not latex or "\\" not in latex or re.search(r"[，。；：！？]", latex):
            return
        without_text = re.sub(r"\\text\s*\{[^{}]*\}", "", latex)
        if re.search(r"[\u3400-\u9fff]", without_text):
            return
        if not re.fullmatch(r"[-+A-Za-z0-9\s\\{}()[\].,^_=<>|:*\/!]+", without_text):
            return
        if not re.search(
            r"\\(?:cup|cap|setminus|in|notin|subseteq?|supseteq?|mid|frac|sqrt|sum|prod|int|lim|"
            r"cdot|times|leq?|geq?|ne|approx|equiv|to|Rightarrow|Leftrightarrow|mathbb|overline|tag)\b",
            latex,
        ):
            return
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        node.clear()
        node.update({"type": "blockMath", "attrs": {"latex": latex, **(
            {"blockId": attrs["blockId"]} if isinstance(attrs.get("blockId"), str) else {}
        )}})

    def visit(node: Any) -> None:
        if not isinstance(node, dict):
            return
        promote_standalone_latex(node)
        kind = node.get("type")
        if kind in {"inlineMath", "blockMath"}:
            attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
            latex = attrs.get("latex")
            if not isinstance(latex, str) or not latex.strip():
                # Models sometimes place the same formula in text instead of attrs.
                fallback = node.get("text")
                if isinstance(fallback, str) and fallback.strip():
                    attrs["latex"] = fallback.strip()
                    node.pop("text", None)
            elif latex != latex.strip():
                attrs["latex"] = latex.strip()
            normalized_latex = attrs.get("latex")
            if isinstance(normalized_latex, str):
                normalized_latex = normalized_latex.strip()
                # Math nodes already provide math mode. Remove only one fully
                # paired outer presentation wrapper; keep the expression and
                # all structure/command validation intact.
                for opening, closing in (("$$", "$$"), (r"\[", r"\]"),
                                         (r"\(", r"\)"), ("$", "$")):
                    if (normalized_latex.startswith(opening) and normalized_latex.endswith(closing)
                            and len(normalized_latex) > len(opening) + len(closing)):
                        normalized_latex = normalized_latex[len(opening):-len(closing)].strip()
                        break
                attrs["latex"] = normalized_latex
            node["attrs"] = attrs
        children = node.get("content")
        if kind == "callout":
            attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
            tone = attrs.get("tone")
            if tone not in CALLOUT_TONES:
                tone_aliases = {
                    "important": "tip", "positive": "tip", "success": "tip",
                    "caution": "warning", "danger": "warning", "error": "warning",
                    "info": "note", "neutral": "note",
                }
                tone_key = tone.strip().casefold() if isinstance(tone, str) else ""
                attrs["tone"] = tone_aliases.get(tone_key, "tip")
            if not attrs.get("title"):
                attrs["title"] = "请核对" if attrs.get("tone") == "warning" else "提示"
            node["attrs"] = attrs
        if kind in {"tableHeader", "tableCell", "callout", "example"} and isinstance(children, list):
            inline_types = {"text", "hardBreak", "inlineMath"}
            if children and all(isinstance(child, dict) and child.get("type") in inline_types
                                for child in children):
                node["content"] = [{"type": "paragraph", "content": children}]
        for child in node.get("content") or []:
            visit(child)

    for node in result:
        visit(node)
    def check_math(node: Any, path: str) -> None:
        if not isinstance(node, dict):
            return
        if node.get("type") in {"inlineMath", "blockMath"}:
            attrs = node.get("attrs") or {}
            latex = attrs.get("latex") if isinstance(attrs, dict) else None
            if not isinstance(latex, str):
                raise DocumentValidationError(f"{path} 的公式缺少字符串 latex")
            if not latex.strip():
                raise DocumentValidationError(f"{path} 的公式 latex 为空")
            if len(latex) > MAX_LATEX:
                raise DocumentValidationError(
                    f"{path} 的公式 latex 过长（{len(latex)} 字符，上限 {MAX_LATEX}）",
                )
        for index, child in enumerate(node.get("content") or [], start=1):
            check_math(child, f"{path} / 子节点 {index}")

    for index, node in enumerate(result, start=1):
        check_math(node, f"正文块 {index}")
    return result


def _validate_source_map(document: dict[str, Any], source_map: dict[str, list[str]]) -> None:
    """Validate after normalization, which may assign missing block IDs."""

    ids = [(node.get("attrs") or {}).get("blockId") for node in document["content"]]
    if any(not isinstance(block_id, str) or not block_id for block_id in ids):
        raise DocumentValidationError("生成的正文节点缺少可追溯的块 ID")
    if len(ids) != len(set(ids)):
        raise DocumentValidationError("生成的正文块 ID 重复")
    if set(source_map) != set(ids) or any(
        not isinstance(refs, list) or not refs
        or any(not isinstance(ref, str) or not ref for ref in refs)
        for refs in source_map.values()
    ):
        raise DocumentValidationError("每个生成正文块必须有完整且有效的来源映射")


def _owned_notebook(db, job: NotebookGenerationJob, *, lock: bool = False) -> bool:
    statement = select(Notebook.id).where(
        Notebook.id == job.notebook_id, Notebook.owner_id == job.owner_id, Notebook.deleted_at.is_(None),
    )
    return db.scalar(statement.with_for_update() if lock else statement) is not None


def _guard_processing(db, job_id: str, attempt: int) -> bool:
    job = db.get(NotebookGenerationJob, job_id)
    return bool(job and job.attempt_count == attempt
                and active_task_principal(db, job, lock=True)
                and _owned_notebook(db, job, lock=True))


def _yield_generation(db, job: NotebookGenerationJob, attempt: int) -> None:
    if _guard_processing(db, job.id, attempt):
        job.status = "pending"
        job.lease_token = None
        job.updated_at = datetime.now(UTC)
        db.commit()
    else:
        db.rollback()
        _checkpoint(db, job, attempt)


def _consumed_parse_runs(db, notebook_id: str) -> list[str]:
    consumed: set[str] = set()
    for raw in db.scalars(select(NotebookGenerationJob.parse_run_ids_json).where(
        NotebookGenerationJob.notebook_id == notebook_id,
        NotebookGenerationJob.status == "completed",
    )):
        try:
            run_ids = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(run_ids, list):
            consumed.update(run_id for run_id in run_ids if isinstance(run_id, str))
    return sorted(consumed)


def _complete_without_append(db, job: NotebookGenerationJob, attempt: int) -> None:
    if not _guard_processing(db, job.id, attempt):
        db.rollback()
        _checkpoint(db, job, attempt)
        return
    try:
        _validate_snapshot_sources(db, job.notebook_id, _parse_json(job.input_snapshot_json) or {}, lock=True)
    except GenerationInputError as exc:
        _fail_inputs(db, job, exc.code, str(exc), attempt)
        return
    notebook = db.get(Notebook, job.notebook_id, populate_existing=True)
    if notebook is None or notebook.deleted_at is not None:
        _fail_inputs(db, job, "notebook_unavailable", "笔记已删除或不可用", attempt)
        return
    job.status = "completed"
    job.lease_token = None
    job.source_map_json = "{}"
    job.error_code = job.error_message = None
    job.finished_at = job.updated_at = datetime.now(UTC)
    _complete_inputs(db, job, notebook.document_revision)
    db.commit()


def _checkpoint(db, job: NotebookGenerationJob, attempt: int) -> bool:
    if job.attempt_count != attempt or not refresh_task_attempt(
        db, job, statuses=("processing", "cancel_requested"),
    ):
        return False
    principal = active_principal(db, job.owner_id, job.principal_version)
    reason = None
    if principal is None or principal.kind != "user":
        reason = "principal_changed"
    elif not _owned_notebook(db, job):
        reason = "resource_owner_changed"
    elif refresh_task_attempt(db, job, statuses=("processing",)):
        return True
    if not refresh_task_attempt(db, job, lock=True, statuses=("processing", "cancel_requested")):
        return False
    now = datetime.now(UTC)
    job.status = "cancelled"
    job.lease_token = None
    job.error_code = reason
    job.error_message = "账户或笔记归属已变化，生成已停止" if reason else None
    job.finished_at = job.updated_at = now
    cancel_generation_inputs(db, job.id)
    db.commit()
    return False


def _resolve_source_rows(
    db, allowed_runs: set[str], source_map: dict[str, list[str]],
) -> dict[tuple[str, str], tuple[DocumentBlock, int]] | None:
    wanted = {block_id for ids in source_map.values() for block_id in ids}
    if not wanted:
        return None
    rows = db.execute(
        select(DocumentBlock, DocumentPage.page_number)
        .join(DocumentPage, DocumentPage.id == DocumentBlock.page_id)
        .where(
            DocumentBlock.block_id.in_(wanted),
            DocumentBlock.parse_run_id.in_(list(allowed_runs)),
        )
    ).all()
    resolved = {(row.parse_run_id, row.block_id): (row, page) for row, page in rows}
    if set(wanted) - {block_id for _, block_id in resolved}:
        # Block ids are run-prefixed; a missing id means the snapshot no longer
        # matches the stored evidence.
        return None
    return resolved


def _validate_snapshot_sources(db, notebook_id: str, snapshot: dict[str, Any], *, lock: bool = False) -> None:
    """A queued job can only consume the exact retained, owned source versions."""
    sources = snapshot.get("sources")
    if not isinstance(sources, list) or not sources:
        raise GenerationInputError("生成快照缺少资料", code="snapshot_invalid")
    for source in sources:
        if not isinstance(source, dict):
            raise GenerationInputError("生成快照格式不正确", code="snapshot_invalid")
        run = db.get(DocumentParseRun, source.get("parse_run_id"), populate_existing=True,
                     with_for_update=True if lock else None)
        link = select(NotebookAsset.id).where(
            NotebookAsset.notebook_id == notebook_id,
            NotebookAsset.asset_id == source.get("asset_id"),
            NotebookAsset.is_owner.is_(True), NotebookAsset.detached_at.is_(None),
            NotebookAsset.role == "source_material",
        )
        owner = db.scalar(link.with_for_update() if lock else link)
        if (run is None or run.status != "completed" or run.asset_id != source.get("asset_id")
                or not source.get("ir_fingerprint") or run.fingerprint != source["ir_fingerprint"]
                or owner is None):
            raise GenerationInputError("生成快照的资料归属或解析版本已失效", code="snapshot_invalid")


def _write_sources(
    db, notebook: Notebook, job: NotebookGenerationJob,
    rows: dict[tuple[str, str], tuple[DocumentBlock, int]],
    source_map: dict[str, list[str]],
) -> None:
    fingerprints = {
        (node.get("attrs") or {}).get("blockId"): body_fingerprint(node)
        for node in load_document(notebook.document_json).content.get("content") or []
    }
    existing = {
        (row.block_id, row.document_block_id)
        for row in db.scalars(select(NotebookBlockSource).where(
            NotebookBlockSource.notebook_id == notebook.id,
        )).all()
    }
    for body_block_id, ir_ids in source_map.items():
        for ir_id in ir_ids:
            match = next(
                (value for (run_id, block_id), value in rows.items() if block_id == ir_id), None,
            )
            if match is None:
                continue
            block, page_number = match
            key = (body_block_id, block.id)
            if key in existing:
                continue
            existing.add(key)
            db.add(NotebookBlockSource(
                notebook_id=notebook.id,
                block_id=body_block_id[:64],
                generation_job_id=job.id,
                parse_run_id=block.parse_run_id,
                document_block_id=block.id,
                page_number=page_number,
                confidence=None if job.generator == 'deepseek' else block.confidence,
                body_fingerprint=fingerprints.get(body_block_id),
                status="active",
                created_at=datetime.now(UTC),
            ))
    db.flush()


def _complete_inputs(db, job: NotebookGenerationJob, revision: int) -> None:
    input_ids = _input_asset_ids(job)
    if not input_ids:
        return
    now = datetime.now(UTC)
    db.query(NotebookGenerationInput).filter(
        NotebookGenerationInput.notebook_id == job.notebook_id,
        NotebookGenerationInput.asset_id.in_(input_ids),
        NotebookGenerationInput.status != "completed",
        or_(NotebookGenerationInput.generation_job_id == job.id,
            NotebookGenerationInput.generation_job_id.is_(None)),
    ).update({
        NotebookGenerationInput.status: "completed",
        NotebookGenerationInput.generation_job_id: job.id,
        NotebookGenerationInput.error_code: None,
        NotebookGenerationInput.error_message: None,
        NotebookGenerationInput.updated_at: now,
        NotebookGenerationInput.finished_at: now,
    }, synchronize_session=False)


def _fail_inputs(db, job: NotebookGenerationJob, code: str, message: str, attempt: int) -> None:
    if not _guard_processing(db, job.id, attempt):
        db.rollback()
        _checkpoint(db, job, attempt)
        return
    now = datetime.now(UTC)
    job.status = "failed"
    job.lease_token = None
    job.error_code = code[:60]
    job.error_message = message[:2000]
    job.finished_at = job.updated_at = now
    input_ids = _input_asset_ids(job)
    if input_ids:
        db.query(NotebookGenerationInput).filter(
            NotebookGenerationInput.notebook_id == job.notebook_id,
            NotebookGenerationInput.asset_id.in_(input_ids),
            NotebookGenerationInput.status != "completed",
            or_(NotebookGenerationInput.generation_job_id == job.id,
                NotebookGenerationInput.generation_job_id.is_(None)),
        ).update({
            NotebookGenerationInput.status: "generation_failed",
            NotebookGenerationInput.generation_job_id: job.id,
            NotebookGenerationInput.error_code: code[:60],
            NotebookGenerationInput.error_message: message[:2000],
            NotebookGenerationInput.updated_at: now,
        }, synchronize_session=False)
    db.commit()


def _input_asset_ids(job: NotebookGenerationJob) -> list[str]:
    snapshot = _parse_json(job.input_snapshot_json) or {}
    return [
        source["asset_id"] for source in snapshot.get("sources") or []
        if isinstance(source, dict) and isinstance(source.get("asset_id"), str)
    ]


def _parse_json(raw: str | None) -> dict[str, Any] | None:
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None
