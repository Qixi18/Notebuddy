from __future__ import annotations

from datetime import datetime
from typing import Literal, Self

from pydantic import BaseModel, Field, model_validator

from app.services.job_progress import generation_job_progress

GenerationStyle = Literal["detailed", "concise", "exam"]
SourceRole = Literal[
    "primary_slides", "textbook", "lecture_notes", "exercises", "exam", "reading", "reference",
]
GenerationMode = Literal["create_new", "incremental_supplement"]


class GenerationSourceConfig(BaseModel):
    asset_id: str
    role: SourceRole = "reference"
    page_ranges: list[list[int]] = Field(default_factory=list, max_length=20)
    @model_validator(mode="after")
    def validate_ranges(self):
        if any(len(r) != 2 or r[0] < 1 or r[1] < r[0] for r in self.page_ranges):
            raise ValueError("页码必须是从 1 开始的递增区间")
        return self

    section_ids: list[str] = Field(default_factory=list, max_length=100)


class NotebookGenerationCreate(BaseModel):
    asset_ids: list[str] = Field(default_factory=list, max_length=100)
    source_configs: list[GenerationSourceConfig] = Field(default_factory=list, max_length=100)
    organization_mode: str | None = Field(default=None, max_length=40)
    include_blocks: list[str] = Field(default_factory=list, max_length=20)
    generation_mode: GenerationMode = "create_new"
    style: GenerationStyle | None = None
    custom_instruction: str | None = Field(default=None, max_length=500)


class NotebookUploadBatchComplete(BaseModel):
    auto_generate: bool = True
    style: GenerationStyle | None = None
    custom_instruction: str | None = Field(default=None, max_length=500)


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
    generation_preferences: dict | None = None
    candidate: NotebookGenerationCandidateRead | None = None
    stage_label: str | None = None
    progress_percent: int | None = None

    @model_validator(mode="after")
    def derive_progress(self) -> Self:
        label, percent = generation_job_progress(self.status)
        if self.stage_label is None:
            self.stage_label = label
        if self.progress_percent is None:
            self.progress_percent = percent
        return self
