from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.schemas.assets import AssetUploadRead
from app.schemas.generation import NotebookGenerationJobRead

NOW = datetime(2026, 12, 9, tzinfo=UTC)


@pytest.mark.parametrize(("status", "phase", "done", "expected"), [
    ("pending", "parse", 0, ("等待处理", 0)),
    ("processing", "ai_read", 3, ("AI 正在读取资料", 60)),
    ("processing", "ai_read", 5, ("AI 正在读取资料", 99)),
    ("completed_with_warnings", "ai_read", 3, ("处理完成（有提醒）", 100)),
    ("failed", "ai_read", 3, ("资料处理失败", None)),
])
def test_asset_upload_serializes_processing_job_progress(status, phase, done, expected):
    upload = AssetUploadRead.model_validate({
        "asset": {
            "id": "asset", "source_type": "user_upload", "media_type": "image",
            "mime_type": "image/png", "original_name": "source.png", "byte_size": 10,
            "sha256": None, "state": "processing", "role": "source_material",
            "content_url": "/assets/asset/content", "created_at": NOW,
        },
        "processing_job": SimpleNamespace(
            id="parse-job", asset_id="asset", status=status, phase=phase,
            attempt_count=1, completed_pages=done, total_pages=5, error_code=None,
            error_message=None, created_at=NOW, finished_at=None,
        ),
    }, from_attributes=True)

    job = upload.model_dump()["processing_job"]
    assert (job.get("stage_label"), job.get("progress_percent")) == expected
    assert (job["status"], job["phase"]) == (status, phase)


@pytest.mark.parametrize(("status", "expected"), [
    ("pending", ("等待生成", 0)),
    ("processing", ("正在生成笔记", None)),
    ("completed", ("笔记生成完成", 100)),
    ("conflict", ("笔记已更新，等待重新生成", None)),
    ("cancel_requested", ("正在取消", None)),
    ("unknown_legacy_status", (None, None)),
])
def test_generation_job_serializes_progress_from_status(status, expected):
    job = NotebookGenerationJobRead(
        id="generation-job", notebook_id="notebook", status=status, base_document_revision=0,
        model="test", prompt_version="1", attempt_count=1, error_code=None, error_message=None,
        created_at=NOW, updated_at=NOW, finished_at=None,
    ).model_dump()

    assert "stage_label" in job and "progress_percent" in job
    assert (job["stage_label"], job["progress_percent"]) == expected
    assert job["status"] == status
