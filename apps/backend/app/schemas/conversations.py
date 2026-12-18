from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.assistant import (
    DEFAULT_TEACHER_PERSONA,
    AssistantSource,
    TeacherPersonaId,
)


class ConversationCreate(BaseModel):
    title: str = Field(default="新对话", min_length=1, max_length=300)
    # 归属词表统一为 course / global / note。material、page 是旧词，等价于「整门课程」，
    # 仍接受但会被归一成 course，避免老客户端直接 422。
    default_scope: str = Field(default="course", pattern="^(course|global|note|material|page)$")
    scope: Literal["course", "global", "note"] | None = None
    # 仅在 scope='note' 时使用；存标题快照，笔记改名不回溯历史。
    note_id: str | None = Field(default=None, max_length=36)
    note_title: str | None = Field(default=None, max_length=300)


class ConversationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    course_id: str | None
    notebook_id: str | None = None
    title: str
    default_scope: str
    scope: str | None = None
    permission_mode: Literal["ask", "write"] = "ask"
    note_id: str | None = None
    note_title: str | None = None
    created_at: datetime
    updated_at: datetime


class ConversationPermissionUpdate(BaseModel):
    """切换会话的 ask/write 权限模式。"""

    permission_mode: Literal["ask", "write"]


class ConversationTitleUpdate(BaseModel):
    """重命名会话：仅改标题。手动改名后不会被首条问题的自动命名覆盖（自动命名只在标题仍为默认值时触发）。"""

    title: str = Field(min_length=1, max_length=300)

    @field_validator("title")
    @classmethod
    def _strip_and_reject_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("标题不能为空白")
        return stripped


class ConversationMessageHit(BaseModel):
    conversation_id: str
    conversation_title: str
    message_id: str
    message_role: str
    snippet: str
    created_at: datetime


class MessageEvidenceRead(BaseModel):
    id: str
    claim_key: str
    evidence_type: str
    support_level: str
    source_ref_id: str | None = None
    web_source_id: str | None = None
    snippet: str | None = None
    location_label: str | None = None


class ConversationMessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    conversation_id: str
    role: str
    content: str
    learning_goal: str | None
    status: str
    model_version: str | None
    failure_type: str | None
    created_at: datetime
    evidence: list[MessageEvidenceRead] = Field(default_factory=list)
    # 与 /assistant 直连回答保持同一套展示信息：回答模式标签 + 可点击的来源卡片。
    # 会话消息落库时只存了 evidence，这里在读取时从 evidence 反推，避免加表字段与迁移。
    mode: str = ""
    sources: list[AssistantSource] = Field(default_factory=list)
    process: dict | None = None
    # 核验结论是面向用户的历史状态；与内部过程字段分开返回。
    verification: dict | None = None
    suggestions: list[dict] | None = None
    # 首条问题触发后由后端回写的会话标题；前端据此刷新历史列表，避免仍显示「新对话」。
    conversation_title: str = "新对话"


class ConversationMessageCreate(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    learning_goal: str | None = Field(default=None, max_length=60)
    material_id: str | None = None
    page_number: int | None = Field(default=None, ge=1)
    allow_web: bool = True
    idempotency_key: str | None = Field(default=None, max_length=120)
    # 与普通答疑共用唯一人设及历史角色 ID 的兼容归一化。
    teacher_persona: TeacherPersonaId = DEFAULT_TEACHER_PERSONA
    # 会话归属：仅在会话尚无任何用户消息（首轮）时落库，之后忽略——范围是会话级属性。
    # 用于把答疑页自动建的「整门课程」空会话，在首轮改写成用户实际选择的范围。
    scope: Literal["course", "global", "note", "notebook"] | None = None
    note_id: str | None = Field(default=None, max_length=36)
    note_title: str | None = Field(default=None, max_length=300)
    notebook_context: dict | None = None


class ReadingContext(BaseModel):
    """悬浮坞 agent 的阅读上下文：用户当前打开（或锁定）的笔记。"""

    note_id: str | None = None
    note_title: str | None = Field(default=None, max_length=300)
    section_title: str | None = Field(default=None, max_length=300)
    excerpt: str | None = Field(default=None, max_length=1200)


class NotebookDocumentContext(BaseModel):
    """整篇 Notebook 编辑器的上下文，与分节 Note 的 ReadingContext 互斥。"""

    model_config = ConfigDict(extra="forbid")
    course_id: str | None = Field(default=None, max_length=36)
    notebook_id: str = Field(min_length=1, max_length=36)
    revision: int = Field(ge=0)
    title: str | None = Field(default=None, max_length=200)
    selection: str | None = Field(default=None, max_length=4000)
    excerpt: str | None = Field(default=None, max_length=2000)


class AgentMessageCreate(BaseModel):
    """悬浮坞 agent 提问（SSE 流式端点的请求体）。"""

    question: str = Field(min_length=1, max_length=2000)
    # notebook=仅当前 Notebook；note 保留给旧历史会话兼容。
    scope: Literal["notebook", "note", "course", "global"] = "course"
    learning_goal: str | None = Field(default=None, max_length=60)
    material_id: str | None = None
    allow_web: bool = True
    allow_quiz: bool = True
    learning_mode: Literal["direct", "guided"] = "direct"
    # Ask/write 权限：ask 只回答，write 允许提出待审笔记修改建议。
    # 会话级属性，仅在首轮建立会话时落库，后续轮次忽略。
    permission_mode: Literal["ask", "write"] = "ask"
    idempotency_key: str | None = Field(default=None, max_length=120)
    teacher_persona: TeacherPersonaId = DEFAULT_TEACHER_PERSONA
    reading_context: ReadingContext | None = None
    notebook_context: NotebookDocumentContext | None = None
