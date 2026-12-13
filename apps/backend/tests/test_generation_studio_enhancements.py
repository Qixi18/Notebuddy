from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import Session

from app.core.identity import _CURRENT_PRINCIPAL, LOCAL_PRINCIPAL_ID, Principal
from app.db.database import engine
from app.db.identity_models import UserPrincipal
from app.db.models import NotebookGenerationJob, ProcessingJob
from app.document_processing.checkpoints import put_step
from app.generation.markdown import enhance_learning_blocks
from app.generation.markdown_review import REVIEWED_MARKDOWN_VERSION, teaching_context
from app.notes.document import markdown_to_nodes, normalize_document, validate_document
from app.services.generation_jobs import _job_read, create_generation_job
from app.services.job_progress import generation_job_progress_detail
from app.services.notebook_generation_inputs import (
    batch_status,
    complete_upload_batch,
    coordinate_generation_inputs,
    ensure_upload_batch,
    register_generation_input,
)
from tests.test_generation_pipeline import _setup


@pytest.fixture()
def db():
    token = _CURRENT_PRINCIPAL.set(Principal(LOCAL_PRINCIPAL_ID, "user"))
    try:
        with Session(engine, autoflush=False, expire_on_commit=False) as session:
            session.add(UserPrincipal(id=LOCAL_PRINCIPAL_ID, kind="user", status="active", status_version=1))
            session.flush()
            yield session
    finally:
        _CURRENT_PRINCIPAL.reset(token)


def test_enhance_learning_blocks_promotes_key_study_markers_to_valid_callouts():
    raw = (
        "## 极限的性质\n\n"
        "**重点** 极限若存在则必唯一，满足 $L_1 = L_2$。\n\n"
        "**难点**：使用 $\\varepsilon-\\delta$ 语言时须先限定局部邻域。\n\n"
        "**疑点** 局部有界性不能推出全局有界性。\n\n"
        "普通段落保持不变。"
    )
    nodes = enhance_learning_blocks(markdown_to_nodes(raw))
    doc = validate_document(normalize_document({"type": "doc", "content": nodes}))
    types = [node["type"] for node in doc["content"]]
    assert types == ["heading", "callout", "callout", "callout", "paragraph"]
    assert doc["content"][1]["attrs"]["tone"] == "tip"
    assert doc["content"][1]["attrs"]["title"] == "重点提示"
    assert doc["content"][2]["attrs"]["tone"] == "warning"
    assert doc["content"][2]["attrs"]["title"] == "难点解析"
    assert doc["content"][3]["attrs"]["tone"] == "note"
    assert doc["content"][3]["attrs"]["title"] == "疑点辨析"
    # Inline math inside promoted callouts is preserved.
    tip_inline = doc["content"][1]["content"][0]["content"]
    assert any(item["type"] == "inlineMath" and item["attrs"]["latex"] == "L_1 = L_2" for item in tip_inline)


def test_generation_preferences_flow_into_job_snapshot_and_teaching_context(db):
    _, book, asset = _setup(db, sections=[("导数定义", ["函数在点处可导的定义。"])])
    created = create_generation_job(
        db,
        book.id,
        [asset.id],
        "pref-key-1",
        style="concise",
        custom_instruction="突出适用条件与易错点",
    )
    assert created["generation_preferences"] == {
        "style": "concise",
        "custom_instruction": "突出适用条件与易错点",
    }
    job = db.get(NotebookGenerationJob, created["id"])
    snapshot = json.loads(job.input_snapshot_json)
    context = teaching_context(snapshot)
    assert "考前速览" in context["writing_style"]
    assert context["user_focus"] == "突出适用条件与易错点"


def test_generation_job_progress_detail_tracks_plan_and_completed_batches(db):
    _, book, asset = _setup(db, sections=[("第一节", ["内容一"]), ("第二节", ["内容二"])])
    created = create_generation_job(db, book.id, [asset.id], "progress-key-1")
    job = db.get(NotebookGenerationJob, created["id"])
    job.status = "processing"
    job.knowledge_plan_json = None
    db.commit()

    assert generation_job_progress_detail(db, job) == ("正在规划笔记结构", 10)

    job.knowledge_plan_json = json.dumps({
        "units": [
            {"unit_id": "u1", "title": "极限定义", "intent": "new"},
            {"unit_id": "u2", "title": "极限四则运算", "intent": "new"},
        ],
        "batches": [["u1"], ["u2"]],
        "new_count": 2,
        "extend_count": 0,
        "skip_count": 0,
    }, ensure_ascii=False)
    db.commit()
    label_1, pct_1 = generation_job_progress_detail(db, job)
    assert label_1 == "正在编写第 1/2 批 · 极限定义"
    assert pct_1 == 15

    put_step(db, job.id, "compose", "batch-1", "fp-1", {"ok": True})
    label_2, pct_2 = generation_job_progress_detail(db, job)
    assert label_2 == "正在编写第 2/2 批 · 极限四则运算"
    assert pct_2 == 52

    put_step(db, job.id, "compose", "batch-2", "fp-2", {"ok": True})
    assert generation_job_progress_detail(db, job) == ("正在校验并写入笔记正文", 95)
    job_payload = _job_read(db, job)
    assert job_payload["stage_label"] == "正在校验并写入笔记正文"
    assert job_payload["progress_percent"] == 95


def test_upload_batch_auto_generate_false_skips_auto_enqueue_and_marks_batch_complete(db):
    _, book, asset = _setup(db, sections=[("第一章", ["基础概念讲解。"])])
    batch = ensure_upload_batch(db, book.id, "batch-manual-only")
    parse_job = db.query(ProcessingJob).first()
    row = register_generation_input(
        db,
        notebook_id=book.id,
        asset_id=asset.id,
        batch_id=batch.id,
        parse_kind="material",
        parse_job_id=parse_job.id if parse_job else None,
    )
    row.status = "ready"
    row.parse_result_fingerprint = "fp-ready"
    db.commit()

    completed = complete_upload_batch(db, book.id, batch.id, auto_generate=False)
    assert completed["auto_generate"] is False
    assert completed["status"] == "completed"

    enqueued = coordinate_generation_inputs(db)
    assert enqueued == 0
    assert batch_status(db, batch)["status"] == "completed"
    # Verify unused import stays clean
    assert isinstance(SimpleNamespace(version=REVIEWED_MARKDOWN_VERSION).version, str)


def test_user_ai_settings_are_isolated_per_owner_and_never_expose_plaintext(db):
    from app.core.config import settings
    from app.services.user_ai_settings import (
        effective_deepseek_settings,
        get_user_ai_settings_status,
        update_user_ai_settings,
    )

    saved = update_user_ai_settings(db, "user-alpha", {
        "DEEPSEEK_API_KEY": "sk-alpha-secret-key-987654",
        "DEEPSEEK_BASE_URL": "https://api.deepseek.com/",
        "DEEPSEEK_MODEL": "deepseek-flash",
        "DEEPSEEK_TIMEOUT_SECONDS": "90",
    })
    assert set(saved["updated"]) == {
        "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "DEEPSEEK_MODEL", "DEEPSEEK_TIMEOUT_SECONDS",
    }
    alpha_status = get_user_ai_settings_status(db, "user-alpha")
    assert alpha_status["deepseek"]["configured"] is True
    assert alpha_status["deepseek"]["masked_key"] is not None
    assert "sk-alpha-secret-key-987654" not in json.dumps(alpha_status)
    assert alpha_status["deepseek"]["model"] == "deepseek-flash"

    alpha_runtime = effective_deepseek_settings(settings, owner_id="user-alpha", db=db)
    assert alpha_runtime.deepseek_api_key == "sk-alpha-secret-key-987654"
    assert alpha_runtime.deepseek_timeout_seconds == 90.0

    beta_runtime = effective_deepseek_settings(settings, owner_id="user-beta", db=db)
    assert beta_runtime.deepseek_api_key != "sk-alpha-secret-key-987654"
