from __future__ import annotations

from datetime import datetime
from typing import Self

from pydantic import BaseModel, model_validator

from app.services.job_progress import asset_job_progress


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
        label, percent = asset_job_progress(
            self.status, self.phase, self.completed_pages, self.total_pages,
        )
        if self.stage_label is None:
            self.stage_label = label
        if self.progress_percent is None:
            self.progress_percent = percent
        return self


class AssetUploadRead(BaseModel):
    asset: AssetRead
    processing_job: AssetProcessingJobRead | None = None
    upload_batch_id: str | None = None
