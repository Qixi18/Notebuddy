from __future__ import annotations

from datetime import datetime

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

CourseIconKey = Literal["book", "tree", "network", "curve", "chip", "graph"]
CourseColorKey = Literal["sage", "sand", "sky", "lavender"]


class CourseCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    icon_key: CourseIconKey = "book"
    color_key: CourseColorKey = "sage"


class CourseUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    icon_key: CourseIconKey | None = None
    color_key: CourseColorKey | None = None



class CourseRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    icon_key: CourseIconKey = "book"
    color_key: CourseColorKey = "sage"
    description: str | None
    created_at: datetime
    last_opened_at: datetime | None = None
    deleted_at: datetime | None = None



class DeletionPreview(BaseModel):
    course_id: str
    material_id: str | None
    materials: int
    pages: int
    source_refs: int
    knowledge_nodes_touched: int
    user_notes_protected: int
    original_bytes: int
    active_jobs: int
    action: str
    total_notebooks: int = 0
    notebooks_becoming_unbound: int = 0
    exclusive_materials: int = 0
