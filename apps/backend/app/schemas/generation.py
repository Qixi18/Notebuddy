from __future__ import annotations

from datetime import datetime
from typing import Self

from pydantic import BaseModel, Field, model_validator

_GENERATION_JOB_STAGES = {
    "pending": ("等待生成", 0),
    "processing": ("正在生成笔记", None),
    "completed": ("笔记生成完成", 100),
    "failed": ("笔记生成失败", None),
    "conflict": ("笔记已更新，等待重新生成", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}


class NotebookGenerationCreate(BaseModel):
    asset_ids: list[str] = Field(default_factory=list, max_length=100)


class NotebookGenerationApply(BaseModel):
    expected_revision: int = Field(ge=0)


class NotebookGenerationCandidateRead(BaseModel):
    id: str
    job_id: str
    notebook_id: str
    document: dict
    status: str
    created_at: datetime
    expires_at: datetime | None


class NotebookGenerationJobRead(BaseModel):
    processing_route: str = 'standard'
    id: str
    notebook_id: str
    status: str
    base_document_revision: int
    model: str
    prompt_version: str
    attempt_count: int
    error_code: str | None
    error_message: str | None
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None
    generator: str | None = None
    parse_run_ids: list[str] = []
    plan: dict | None = None
    candidate: NotebookGenerationCandidateRead | None = None
    stage_label: str | None = None
    progress_percent: int | None = None

    @model_validator(mode="after")
    def derive_progress(self) -> Self:
        label, percent = _GENERATION_JOB_STAGES.get(self.status, (None, None))
        if self.stage_label is None:
            self.stage_label = label
        if self.progress_percent is None:
            self.progress_percent = percent
        return self
