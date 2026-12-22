"""AI 画布 API：画布 CRUD + 真实资料库 + AI 辅助能力。"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.ai.deepseek import DeepSeekError
from app.core.identity import admitted_ai_stream, ai_endpoint, current_principal
from app.core.ownership import current_owner_id
from app.db.database import get_db
from app.services import ai_canvas as svc

router = APIRouter()


class CanvasPayload(BaseModel):
    title: str | None = None
    data: dict[str, Any] | None = None
    clientCreateId: str | None = None
    expectedRevision: int | None = None


class AncestorPayload(BaseModel):
    id: str
    title: str | None = None
    memory: str | None = None
    memoryUpTo: int = 0
    messages: list[dict[str, Any]] = []


class AskPayload(BaseModel):
    canvasId: str
    nodeId: str
    question: str
    nodeTitle: str | None = None
    ancestors: list[AncestorPayload] = []
    history: list[dict[str, Any]] | None = None
    images: list[str] = []  # base64 data URL
    focusText: str | None = None  # 追问节点：用户框选的回答文字，作为解释重点
    thinking: bool = False


class SuggestNodesPayload(BaseModel):
    canvasId: str
    rootTitle: str
    nodes: dict[str, Any]
    materialId: str | None = None  # 若来自已解析资料，据此读真实内容给建议


class SuggestHierarchyPayload(BaseModel):
    nodes: dict[str, Any]


class NotePayload(BaseModel):
    canvasId: str
    rootTitle: str
    nodes: dict[str, Any]
    chats: dict[str, Any]


class MindmapPayload(BaseModel):
    canvasId: str
    rootTitle: str
    nodes: dict[str, Any]
    chats: dict[str, Any]


def _owner() -> str:
    owner = current_owner_id()
    if not owner:
        raise HTTPException(status_code=401, detail="请先登录")
    return owner


def _require_canvas(db: Session, owner: str, canvas_id: str):
    try:
        return svc.get_canvas(db, owner, canvas_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _ai_error(exc: Exception) -> HTTPException:
    if isinstance(exc, DeepSeekError):
        return HTTPException(status_code=502, detail=str(exc) or "AI 服务暂不可用")
    return HTTPException(status_code=502, detail="AI 服务暂不可用")


# ---- 画布 CRUD ----
@router.get("/ai-canvases")
def list_canvases(db: Session = Depends(get_db)):
    return svc.list_canvases(db, _owner())


@router.post("/ai-canvases", status_code=201)
def create_canvas(payload: CanvasPayload, db: Session = Depends(get_db)):
    row = svc.create_canvas(db, _owner(), payload.model_dump(exclude_none=True))
    return {
        "id": row.id,
        "title": row.title,
        "data": row.data_json,
        "revision": row.revision,
        "updatedAt": row.updated_at.isoformat(),
    }


@router.put("/ai-canvases/{canvas_id}")
def update_canvas(canvas_id: str, payload: CanvasPayload, db: Session = Depends(get_db)):
    try:
        row = svc.update_canvas(db, _owner(), canvas_id, payload.model_dump(exclude_none=True))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except svc.CanvasConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail={"message": str(exc), "currentRevision": exc.current_revision},
        ) from exc
    return {
        "id": row.id,
        "title": row.title,
        "data": row.data_json,
        "revision": row.revision,
        "updatedAt": row.updated_at.isoformat(),
    }


@router.delete("/ai-canvases/{canvas_id}", status_code=204)
def delete_canvas(canvas_id: str, expectedRevision: int | None = None, db: Session = Depends(get_db)):
    try:
        svc.delete_canvas(db, _owner(), canvas_id, expected_revision=expectedRevision)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except svc.CanvasConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail={"message": str(exc), "currentRevision": exc.current_revision},
        ) from exc


# ---- 真实资料库：当前用户的已解析课件 + 已有笔记 ----
@router.get("/ai-canvas/library")
def library(db: Session = Depends(get_db)):
    from app.db.models import Material, Notebook

    owner = _owner()
    # Material 没有直接 owner_id，通过 notebook 归属过滤（与项目其它路由一致）
    materials = (
        db.query(Material)
        .join(Notebook, Material.notebook_id == Notebook.id)
        .filter(
            Notebook.owner_id == owner,
            Notebook.deleted_at.is_(None),
            Material.deleted_at.is_(None),
        )
        .all()
    )
    notebooks = db.query(Notebook).filter(Notebook.owner_id == owner, Notebook.deleted_at.is_(None)).all()
    items = [
        {"id": f"m-{m.id}", "title": m.lecture_title or m.original_filename or "未命名课件",
         "kind": "material", "meta": f"已解析课件 · {m.page_count} 页"}
        for m in materials
    ] + [
        {"id": f"n-{n.id}", "title": n.title or "未命名笔记", "kind": "notebook", "meta": "已有笔记"}
        for n in notebooks
    ]
    return items


@router.get("/ai-canvas/source-preview")
def source_preview(sourceId: str, db: Session = Depends(get_db)):
    """资料预览数据：课件返回原文件内容 URL，笔记返回正文 Markdown。
    sourceId 形如 'm-<materialId>' 或 'n-<notebookId>'，均按当前用户归属校验。"""
    from app.db.models import Material, Notebook

    owner = _owner()
    if sourceId.startswith("m-"):
        raw = sourceId[2:]
        material = (
            db.query(Material)
            .join(Notebook, Material.notebook_id == Notebook.id)
            .filter(
                Material.id == raw,
                Notebook.owner_id == owner,
                Notebook.deleted_at.is_(None),
                Material.deleted_at.is_(None),
            )
            .first()
        )
        if not material:
            raise HTTPException(status_code=404, detail="课件不存在或无权访问")
        content_url = None
        if material.asset_id and material.notebook_id:
            content_url = f"/api/v1/notebooks/{material.notebook_id}/assets/{material.asset_id}/content"
        return {
            "kind": "material",
            "title": material.lecture_title or material.original_filename or "未命名课件",
            "contentUrl": content_url,
            "mimeType": material.media_type,
            "fileName": material.original_filename,
            "parsedText": svc.source_text_by_id(db, owner, sourceId),
        }

    if sourceId.startswith("n-"):
        raw = sourceId[2:]
        book = (
            db.query(Notebook)
            .filter(Notebook.id == raw, Notebook.owner_id == owner, Notebook.deleted_at.is_(None))
            .first()
        )
        if not book:
            raise HTTPException(status_code=404, detail="笔记不存在或无权访问")
        return {
            "kind": "notebook",
            "title": book.title or "未命名笔记",
            "markdown": svc.source_text_by_id(db, owner, sourceId),
        }

    raise HTTPException(status_code=400, detail="sourceId 格式不正确")


# ---- AI 能力 ----
@router.post("/ai-canvas/ask")
@ai_endpoint
def ask(payload: AskPayload, db: Session = Depends(get_db)):
    _require_canvas(db, _owner(), payload.canvasId)
    try:
        text, memories = svc.answer_node(
            payload.question, payload.nodeTitle or "概念",
            [a.model_dump() for a in payload.ancestors], payload.history or [],
            payload.images, payload.thinking, payload.focusText,
        )
    except Exception as exc:
        raise _ai_error(exc) from exc
    # memories: 补齐后的前辈摘要与游标，前端写回画布
    return {"text": text, "memories": memories}


@router.post("/ai-canvas/ask-stream")
@ai_endpoint
def ask_stream(payload: AskPayload, db: Session = Depends(get_db)):
    # 鉴权/归属在建流前完成，避免流中泄露；快照参数也在此刻固定
    _require_canvas(db, _owner(), payload.canvasId)
    # 建流前释放请求级数据库事务，避免长时间 SSE 流占满连接池
    db.rollback()
    ancestors = [a.model_dump() for a in payload.ancestors]
    history = payload.history or []
    images = payload.images
    thinking = payload.thinking
    question = payload.question
    focus_text = payload.focusText
    principal = current_principal()
    events = svc.answer_node_stream(question, ancestors, history, images, thinking, focus_text)

    def event_stream():
        iterator = iter(events)
        try:
            while True:
                with admitted_ai_stream(principal):
                    try:
                        event = next(iterator)
                    except StopIteration:
                        return
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        except Exception as exc:
            message = str(exc) if isinstance(exc, DeepSeekError) and str(exc) else "AI 服务暂不可用"
            yield f"data: {json.dumps({'type': 'error', 'message': message}, ensure_ascii=False)}\n\n"
        finally:
            close = getattr(iterator, "close", None)
            if close is not None:
                with admitted_ai_stream(principal):
                    close()

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.post("/ai-canvas/suggest-nodes")
@ai_endpoint
def suggest_nodes(payload: SuggestNodesPayload, db: Session = Depends(get_db)):
    _require_canvas(db, _owner(), payload.canvasId)
    material_text = svc.material_text_by_id(db, _owner(), payload.materialId) if payload.materialId else ""
    try:
        tree = svc.suggest_nodes(payload.nodes, payload.rootTitle, material_text)
        return {"tree": tree, "usedMaterial": bool(material_text)}
    except Exception as exc:
        raise _ai_error(exc) from exc


@router.post("/ai-canvas/suggest-hierarchy")
@ai_endpoint
def suggest_hierarchy(payload: SuggestHierarchyPayload, db: Session = Depends(get_db)):
    _owner()
    try:
        return {"change": svc.suggest_hierarchy(payload.nodes)}
    except Exception as exc:
        raise _ai_error(exc) from exc


@router.post("/ai-canvas/note")
@ai_endpoint
def build_note(payload: NotePayload, db: Session = Depends(get_db)):
    _require_canvas(db, _owner(), payload.canvasId)
    material_text = ""
    for n in payload.nodes.values():
        sid = n.get("sourceMaterialId")
        if sid:
            material_text = svc.source_text_by_id(db, _owner(), sid)
            break
    try:
        return {"note": svc.build_note(payload.nodes, payload.chats, payload.rootTitle, material_text)}
    except Exception as exc:
        raise _ai_error(exc) from exc


@router.post("/ai-canvas/mindmap")
@ai_endpoint
def build_mindmap(payload: MindmapPayload, db: Session = Depends(get_db)):
    """综合资料+节点+对话+排布，生成带关系类型与解释的知识导图。"""
    _require_canvas(db, _owner(), payload.canvasId)
    # 从资料根节点找 sourceMaterialId，读课程资料解析正文
    material_text = ""
    for n in payload.nodes.values():
        sid = n.get("sourceMaterialId")
        if sid:
            material_text = svc.source_text_by_id(db, _owner(), sid)
            break
    try:
        graph = svc.build_mindmap(payload.nodes, payload.chats, payload.rootTitle, material_text)
        return {**graph, "usedMaterial": bool(material_text)}
    except Exception as exc:
        raise _ai_error(exc) from exc
