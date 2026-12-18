"""HTTP/SSE adapter for Agent conversation turns."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.core.identity import admitted_ai_stream, ai_endpoint, current_principal
from app.core.ownership import (
    current_owner_id,
    owned_conversation,
    require_owned_resource_ids,
)
from app.db.database import get_db
from app.schemas.api import AgentMessageCreate
from app.services.agent_execution import (
    AgentMessageCommand,
    NotebookContextCommand,
    ReadingContextCommand,
    agent_message_events,
)

router = APIRouter()


def _sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(jsonable_encoder(event), ensure_ascii=False)}\n\n"


def _command(payload: AgentMessageCreate) -> AgentMessageCommand:
    reading = payload.reading_context
    notebook = payload.notebook_context
    return AgentMessageCommand(
        question=payload.question,
        scope=payload.scope,
        learning_goal=payload.learning_goal,
        material_id=payload.material_id,
        allow_web=payload.allow_web,
        allow_quiz=payload.allow_quiz,
        learning_mode=payload.learning_mode,
        permission_mode=payload.permission_mode,
        idempotency_key=payload.idempotency_key,
        teacher_persona=str(payload.teacher_persona),
        reading_context=ReadingContextCommand(**reading.model_dump()) if reading else None,
        notebook_context=NotebookContextCommand(**notebook.model_dump()) if notebook else None,
    )


@router.post("/conversations/{conversation_id}/agent-messages")
@ai_endpoint
def send_agent_message(
    conversation_id: str,
    payload: AgentMessageCreate,
    db: Session = Depends(get_db),
) -> StreamingResponse:
    # SSE 会回放会话证据与提示词：必须在建流之前确认归属，避免跨主体泄露。
    owned_conversation(db, conversation_id, current_owner_id())
    # 请求体可选携带资料与 Notebook 上下文；越权时同样在建流前拒绝。
    require_owned_resource_ids(
        db,
        current_owner_id(),
        material_id=payload.material_id,
        notebook_id=getattr(payload.notebook_context, "notebook_id", None),
    )
    events = agent_message_events(conversation_id, _command(payload), db)
    principal = current_principal()

    def event_stream() -> Iterator[str]:
        iterator = iter(events)
        try:
            while True:
                # StreamingResponse iterates a sync generator in separate thread
                # contexts, so bind admission around each slice of generator work
                # instead of holding a contextvar token across a yield.
                with admitted_ai_stream(principal):
                    try:
                        event = next(iterator)
                    except StopIteration:
                        return
                yield _sse(event)
        finally:
            close = getattr(iterator, "close", None)
            if close is not None:
                with admitted_ai_stream(principal):
                    close()

    return StreamingResponse(event_stream(), media_type="text/event-stream")
