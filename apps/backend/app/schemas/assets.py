from __future__ import annotations

from datetime import datetime
from typing import Self

from pydantic import BaseModel, model_validator

_ASSET_JOB_STAGES = {
    "pending": ("等待处理", 0),
    "completed": ("资料处理完成", 100),
    "completed_with_warnings": ("处理完成（有提醒）", 100),
    "failed": ("资料处理失败", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}
_ASSET_PROCESSING_LABELS = {"parse": "正在解析资料", "ai_read": "AI 正在读取资料"}


class AssetRead(BaseModel):
    processing_route: str = 'standard'
    id: str
    source_type: str
    media_type: str
    mime_type: str
    original_name: str
    byte_size: int
    sha256: str | None
    state: str
    role: str
    content_url: str
    created_at: datetime


class AssetProcessingJobRead(BaseModel):
    phase: str = 'parse'
    completed_pages: int = 0
    total_pages: int = 0
    id: str
    asset_id: str
    status: str
    attempt_count: int
    error_code: str | None
    error_message: str | None
    created_at: datetime
    finished_at: datetime | None
    stage_label: str | None = None
    progress_percent: int | None = None

    @model_validator(mode="after")
    def derive_progress(self) -> Self:
        label, percent = _ASSET_JOB_STAGES.get(self.status, (None, None))
        if self.status == "processing":
            label = _ASSET_PROCESSING_LABELS.get(self.phase, "正在处理资料")
            if self.total_pages > 0:
                percent = min(99, max(0, self.completed_pages * 100 // self.total_pages))
        if self.stage_label is None:
            self.stage_label = label
        if self.progress_percent is None:
            self.progress_percent = percent
        return self


class AssetUploadRead(BaseModel):
    asset: AssetRead
    processing_job: AssetProcessingJobRead | None = None
    upload_batch_id: str | None = None
