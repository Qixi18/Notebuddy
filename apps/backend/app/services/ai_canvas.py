"""AI 画布服务：画布聚合读写 + AI 辅助能力（节点建议 / 导图层级 / 笔记整理）。"""
from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.ai.deepseek import DeepSeekClient, DeepSeekError
from app.db.ai_canvas_models import AiCanvas
from app.db.model_utils import new_id, utc_now


class CanvasConflictError(Exception):
    """乐观锁版本冲突错误。"""

    def __init__(self, message: str, current_revision: int | None = None):
        super().__init__(message)
        self.current_revision = current_revision


def list_canvases(db: Session, owner_id: str) -> list[dict[str, Any]]:
    rows = db.query(AiCanvas).filter(AiCanvas.owner_id == owner_id).order_by(AiCanvas.updated_at.desc()).all()
    return [
        {
            "id": r.id,
            "title": r.title,
            "data": r.data_json,
            "revision": r.revision,
            "createdAt": r.created_at.isoformat(),
            "updatedAt": r.updated_at.isoformat(),
        }
        for r in rows
    ]


def get_canvas(db: Session, owner_id: str, canvas_id: str) -> AiCanvas:
    row = db.query(AiCanvas).filter(AiCanvas.id == canvas_id, AiCanvas.owner_id == owner_id).first()
    if not row:
        raise LookupError("画布不存在")
    return row


def create_canvas(db: Session, owner_id: str, payload: dict[str, Any]) -> AiCanvas:
    client_create_id = payload.get("clientCreateId")
    if isinstance(client_create_id, str):
        client_create_id = client_create_id.strip()[:128] or None
    else:
        client_create_id = None

    statement = insert(AiCanvas).values(
        id=new_id(),
        owner_id=owner_id,
        title=payload.get("title") or "未命名画布",
        revision=1,
        client_create_id=client_create_id,
        data_json=payload.get("data") or {},
        created_at=utc_now(),
        updated_at=utc_now(),
    )
    if client_create_id:
        # Race-safe replay: never overwrite the existing title, data or revision.
        statement = statement.on_conflict_do_update(
            index_elements=[AiCanvas.owner_id, AiCanvas.client_create_id],
            index_where=AiCanvas.client_create_id.is_not(None),
            set_={"client_create_id": statement.excluded.client_create_id},
        )
    row = db.scalars(statement.returning(AiCanvas), execution_options={"populate_existing": True}).one()
    # SessionLocal expires attached rows at commit. Keep the exact RETURNING snapshot.
    db.expunge(row)
    db.commit()
    return row


def update_canvas(db: Session, owner_id: str, canvas_id: str, payload: dict[str, Any]) -> AiCanvas:
    expected_revision = payload.get("expectedRevision")
    values: dict[str, Any] = {
        AiCanvas.updated_at: utc_now(),
        AiCanvas.revision: AiCanvas.revision + 1,
    }
    if "title" in payload:
        values[AiCanvas.title] = payload["title"] or "未命名画布"
    if "data" in payload:
        values[AiCanvas.data_json] = payload["data"]

    statement = update(AiCanvas).where(AiCanvas.id == canvas_id, AiCanvas.owner_id == owner_id)
    if expected_revision is not None:
        statement = statement.where(AiCanvas.revision == expected_revision)

    row = db.scalars(
        statement.values(values).returning(AiCanvas),
        execution_options={"synchronize_session": False, "populate_existing": True},
    ).one_or_none()
    if row is None:
        db.rollback()
        existing = db.query(AiCanvas).filter(AiCanvas.id == canvas_id, AiCanvas.owner_id == owner_id).first()
        if not existing:
            raise LookupError("画布不存在")
        raise CanvasConflictError("画布已被其他窗口或设备更新，请先处理版本冲突", existing.revision)

    db.expunge(row)
    db.commit()
    return row


def delete_canvas(db: Session, owner_id: str, canvas_id: str, expected_revision: int | None = None) -> None:
    query = db.query(AiCanvas).filter(AiCanvas.id == canvas_id, AiCanvas.owner_id == owner_id)
    if expected_revision is not None:
        query = query.filter(AiCanvas.revision == expected_revision)

    deleted = query.delete(synchronize_session=False)
    if deleted == 0:
        db.rollback()
        existing = db.query(AiCanvas).filter(AiCanvas.id == canvas_id, AiCanvas.owner_id == owner_id).first()
        if not existing:
            raise LookupError("画布不存在")
        raise CanvasConflictError("画布版本已变化，无法删除", existing.revision)

    db.commit()


AI_SYSTEM = """你是 NoteBuddy AI 画布的学习助手。画布是一棵概念树：资料根节点下有一级概念，再往下是深挖节点。
用户会自己命名节点——你绝不替用户命名，只给建议方向（描述"这个概念大概关于什么"，不含名字）。
回答简洁、用中文、贴合给出的数据。"""


SUGGEST_TREE_SYSTEM = """你是课程资料的结构分析助手。从资料内容里提炼一棵"思维导图式"的层级结构：
一级节点 = 资料中最大的那些主题标题；下级节点 = 更小一级的标题。
要求：只给简短标题（不超过 12 字），不要描述、不要解释；标题数量按资料实际内容决定（一级通常 3-8 个，不要凑数也不要过多）；层级最多三级；只基于资料内容，不要编造。用中文。
每个节点还要给一个简短标签（2-5字，如"概念""方法""定理""性质""应用""定义"等贴合该节点内容的类别词）和一个标签颜色 color，取值只能是这 6 个英文词之一：forest、sage、amber、clay、blue、purple。同一层级尽量用不同颜色。"""


def suggest_nodes(nodes: dict[str, Any], root_title: str, material_text: str = "") -> list[dict[str, Any]]:
    """从资料内容提炼思维导图层级树。一级=最大标题，数量与层级自适应，标题简短。"""
    client = DeepSeekClient()
    outline = [{"title": n.get("title"), "summary": n.get("summary")} for n in nodes.values()]
    source = "资料解析内容（据此提炼结构，不要凭空发挥）：\n" + material_text[:8000] + "\n\n" if material_text else ""
    raw = client.complete([
        {"role": "system", "content": SUGGEST_TREE_SYSTEM},
        {"role": "user", "content": (
            f"资料名：{root_title}\n{source}现有节点：{json.dumps(outline, ensure_ascii=False)}\n"
            "请提炼层级结构树。返回 JSON："
            "{\"tree\":[{\"title\":\"一级标题\",\"label\":{\"text\":\"概念\",\"color\":\"forest\"},"
            "\"children\":[{\"title\":\"二级标题\",\"label\":{\"text\":\"定义\",\"color\":\"sage\"},\"children\":[]}]}]}"
        )},
    ], max_tokens=2500, thinking=False)
    # 模型偶发把输入的节点数组原样回显（json_mode 下更易发生）；宽松提取首个 JSON 对象。
    result: Any = None
    try:
        result = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        start, end = raw.find("{"), raw.rfind("}")
        if start >= 0 and end > start:
            try:
                result = json.loads(raw[start:end + 1])
            except (json.JSONDecodeError, TypeError):
                result = None
    tree = result.get("tree") if isinstance(result, dict) else None
    if not isinstance(tree, list):
        raise TypeError("AI 返回的结构格式不正确")

    allowed_colors = {"forest", "sage", "amber", "clay", "blue", "purple"}

    def sanitize(items: Any, depth: int = 0) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        if not isinstance(items, list):
            return out
        for it in items[:8 if depth == 0 else 6]:
            if not isinstance(it, dict):
                continue
            title = str(it.get("title", "")).strip()[:24]
            if not title:
                continue
            # AI 写的标签，校验颜色白名单、文字长度；非法则给个占位由前端兜底
            lbl = it.get("label") if isinstance(it.get("label"), dict) else {}
            label_text = str(lbl.get("text", "")).strip()[:8]
            label_color = str(lbl.get("color", "")).strip()
            if label_color not in allowed_colors:
                label_color = ""
            kids = it.get("children") if isinstance(it.get("children"), list) else []
            out.append({
                "title": title,
                "label": {"text": label_text, "color": label_color},
                "children": sanitize(kids, depth + 1) if depth < 2 else [],
            })
        return out

    return sanitize(tree)


def source_text_by_id(db: Any, owner: str, source_id: str) -> str:
    """从数据库读取已解析资料或笔记的文本（复用课程页解析结果）。
    - 'm-<uuid>'：Material.asset_id → DocumentParseRun(is_current) → DocumentPage.text
    - 'n-<uuid>'：Notebook.document_json → document_to_markdown（笔记全文）
    """
    from app.db.models import DocumentPage, DocumentParseRun, Material, Notebook
    from app.notes.document import document_to_markdown, load_document

    # 笔记：直接读 document_json 转 Markdown
    if source_id.startswith("n-"):
        raw = source_id[2:]
        book = (
            db.query(Notebook)
            .filter(Notebook.id == raw, Notebook.owner_id == owner, Notebook.deleted_at.is_(None))
            .first()
        )
        if not book:
            return ""
        return document_to_markdown(load_document(book.document_json).content).strip()

    # 资料：走解析管线
    raw = source_id.removeprefix("m-")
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
    if not material or not material.asset_id:
        return ""
    run = (
        db.query(DocumentParseRun)
        .filter(DocumentParseRun.asset_id == material.asset_id, DocumentParseRun.is_current.is_(True))
        .first()
    )
    if not run:
        return ""
    pages = (
        db.query(DocumentPage)
        .filter(DocumentPage.parse_run_id == run.id)
        .order_by(DocumentPage.page_number)
        .all()
    )
    texts = []
    for p in pages:
        if p.text and p.text.strip():
            texts.append(f"第{p.page_number}页：{p.text.strip()}")
    return "\n".join(texts)


# 兼容旧名
material_text_by_id = source_text_by_id


def suggest_hierarchy(nodes: dict[str, Any]) -> dict[str, Any] | None:
    """AI 导图修正：判断是否有节点语义上应换父。返回 {id,to,toName,reason} 或 None。"""
    client = DeepSeekClient()
    outline = [
        {"id": n.get("id"), "title": n.get("title"), "parent": n.get("parent"), "summary": n.get("summary")}
        for n in nodes.values()
    ]
    raw = client.complete([
        {"role": "system", "content": AI_SYSTEM},
        {"role": "user", "content": (
            f"当前节点树（含父子关系）：{json.dumps(outline, ensure_ascii=False)}\n"
            "请判断是否存在某个节点的语义归属明显不对（应换到另一个节点下）。"
            "请仅返回 JSON：没有调整时返回 {\"change\":null}；有调整时返回 "
            "{\"change\":{\"id\":\"节点id\",\"to\":\"建议父节点id\",\"reason\":\"原因（不超过30字）\"}}。"
            "只在很确定时才建议调整。"
        )},
    ], max_tokens=600, thinking=False)
    # 模型在 json_mode 下偶发把输入的节点树数组原样回显；改走普通 complete 后宽松提取首个 JSON 对象。
    result: Any = None
    try:
        result = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        start, end = raw.find("{"), raw.rfind("}")
        if start >= 0 and end > start:
            try:
                result = json.loads(raw[start:end + 1])
            except (json.JSONDecodeError, TypeError):
                result = None
    if not isinstance(result, dict):
        return None
    change = result.get("change")
    if not change or not isinstance(change, dict):
        return None
    nid, to = change.get("id"), change.get("to")
    if not isinstance(nid, str) or not isinstance(to, str):
        return None
    if nid not in nodes or to not in nodes:
        return None
    return {"id": nid, "to": to, "toName": nodes[to].get("title") or "未命名", "reason": str(change.get("reason", ""))}


MEMORY_SYSTEM = """你是记忆压缩器。把一段节点对话压缩成简洁的"记忆摘要"，供它的后代节点继承。
要求：保留关键结论、定义、公式、已确定的事实与待办；去掉寒暄和重复；用中文；不超过 200 字。
若提供"已有摘要"，把新对话的信息合并进去，输出更新后的完整摘要（不是只输出增量）。只输出摘要正文，不要标题。"""


def _format_dialogue(messages: list[dict[str, Any]]) -> str:
    lines = []
    for m in messages:
        who = "问" if m.get("who") == "me" else "答"
        lines.append(f"{who}：{str(m.get('text', '')).replace(chr(10), ' ')}")
    return "\n".join(lines)


def refresh_memory(ancestor: dict[str, Any], client: DeepSeekClient) -> tuple[str, int]:
    """增量补齐一个前辈节点的摘要：只处理 memoryUpTo 之后的新消息。返回 (摘要, 新的游标)。"""
    messages = ancestor.get("messages") or []
    old_memory = ancestor.get("memory") or ""
    up_to = int(ancestor.get("memoryUpTo") or 0)
    up_to = min(up_to, len(messages))  # 防止游标越界
    pending = messages[up_to:]
    if not pending:
        # 没有新消息：直接用已有摘要（可能为首次、空）
        return old_memory, up_to
    parts = []
    if old_memory:
        parts.append("【已有摘要】\n" + old_memory)
    parts.append("【本轮新对话】\n" + _format_dialogue(pending))
    updated = client.complete([
        {"role": "system", "content": MEMORY_SYSTEM},
        {"role": "user", "content": "\n\n".join(parts)},
    ], max_tokens=600, thinking=False)
    return updated.strip(), len(messages)


def _user_content(text: str, images: list[str] | None) -> Any:
    """构造用户消息：无图片时纯文本（兼容所有模型），有图片时多模态 content。"""
    if not images:
        return text
    parts: list[dict[str, Any]] = [{"type": "text", "text": text or "请描述这张图片"}]
    for data_url in images:
        # 接受完整 data URL；若只给了裸 base64 则默认按 png 处理
        url = data_url if data_url.startswith("data:") else f"data:image/png;base64,{data_url}"
        parts.append({"type": "image_url", "image_url": {"url": url}})
    return parts


def _build_answer_messages(
    question: str,
    ancestors: list[dict[str, Any]],
    history: list[dict[str, Any]],
    images: list[str] | None,
    client: DeepSeekClient,
    focus_text: str | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """构造节点对话 messages 并补齐前辈记忆。返回 (messages, memories)，同步/流式共用。"""
    inherited_lines: list[str] = []
    memories: list[dict[str, Any]] = []
    for a in ancestors:
        memory, up_to = refresh_memory(a, client)
        title = a.get("title") or "未命名"
        if memory:
            inherited_lines.append(f"- {title}：{memory}")
        memories.append({"id": a.get("id"), "memory": memory, "memoryUpTo": up_to})

    messages: list[dict[str, Any]] = [{"role": "system", "content": AI_SYSTEM}]
    if focus_text and focus_text.strip():
        messages.append({
            "role": "system",
            "content": (
                "这是用户从先前回答中框选文字而追问建立的节点。用户选中的原文如下，"
                "它是本次追问的解释重点：请围绕这段话展开、解释清楚它为何重要/如何得来，"
                "回答要紧扣这段话，不要泛泛而谈。\n选中原文：\n" + focus_text.strip()
            ),
        })
    if inherited_lines:
        messages.append({
            "role": "system",
            "content": "你继承的前辈节点记忆（已沉淀的结论，作为上下文，不要重复叙述）：\n" + "\n".join(inherited_lines),
        })
    for m in history[-12:]:
        role = "user" if m.get("who") == "me" else "assistant"
        # 历史里的图片也带上（让用户回看追问时 AI 还记得图）
        messages.append({"role": role, "content": _user_content(str(m.get("text", "")), m.get("images") if role == "user" else None)})
    messages.append({"role": "user", "content": _user_content(question, images)})
    return messages, memories


def answer_node(
    question: str,
    node_title: str,
    ancestors: list[dict[str, Any]],
    history: list[dict[str, Any]],
    images: list[str] | None = None,
    thinking: bool = False,
    focus_text: str | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """节点对话（同步版）：补齐前辈记忆后回答。返回 (回答, 更新后的摘要列表)。"""
    client = DeepSeekClient()
    messages, memories = _build_answer_messages(question, ancestors, history, images, client, focus_text)
    # 推理模型的 thinking 与回答共用 max_tokens：开思考时给更大预算，避免回答被截断。
    answer = client.complete(messages, max_tokens=8000 if thinking else 4000, thinking=thinking)
    return answer, memories


def answer_node_stream(
    question: str,
    ancestors: list[dict[str, Any]],
    history: list[dict[str, Any]],
    images: list[str] | None = None,
    thinking: bool = False,
    focus_text: str | None = None,
) -> Iterator[dict[str, Any]]:
    """节点对话（流式版）：先同步补齐前辈记忆，再流式产出事件。
    事件：{type:thinking/delta,text}、末尾 {type:done,text,memories}、出错 {type:error,message}。"""
    from collections.abc import Iterator as IteratorABC  # noqa: F401  (type hint below)

    client = DeepSeekClient()
    try:
        messages, memories = _build_answer_messages(question, ancestors, history, images, client, focus_text)
    except Exception as exc:
        message = str(exc) if isinstance(exc, DeepSeekError) and str(exc) else "记忆整理失败"
        yield {"type": "error", "message": message}
        return

    parts: list[str] = []
    try:
        for chunk in client.chat_stream(messages, max_tokens=8000 if thinking else 4000, thinking=thinking):
            if not isinstance(chunk, dict):
                continue
            ctype = chunk.get("type")
            if ctype == "reasoning":
                yield {"type": "thinking", "text": chunk.get("text", "")}
            elif ctype == "delta":
                text = chunk.get("text", "")
                parts.append(text)
                yield {"type": "delta", "text": text}
            elif ctype == "error":
                yield {"type": "error", "message": str(chunk.get("message", "生成失败"))}
                return
        yield {"type": "done", "text": "".join(parts), "memories": memories}
    except Exception as exc:
        message = str(exc) if isinstance(exc, DeepSeekError) and str(exc) else "生成失败"
        yield {"type": "error", "message": message}


NOTE_SYSTEM = """你是学习笔记撰写助手。根据一份学习画布，写一份"个性化学习笔记"。
输入包含：课程资料正文、用户建的节点（标题/标签/父子层级）、每个节点的学习沉淀（摘要优先，缺失时为原始对话）。
笔记要求：
1. 这是一份"属于这个学习者本人"的笔记，不是百科。要体现用户的学习路径与思考过程：他先学了什么、又追问了什么、哪里产生疑问、如何一步步理解——把这些思考的脉络写进去（用"你"的口吻，如"你从这里开始追问…""你注意到…"）。
2. 内容要基于资料与各节点沉淀：每个概念的要点、结论、关键公式/术语都要有；资料是知识底座，节点对话体现用户实际学到与关心的部分，两者结合。
3. 按知识逻辑分节（不是简单照抄节点列表），每节有小标题；可在节内点出用户的疑问与澄清过程。
4. 结构清晰、语言精炼，去掉无意义的口语，但保留能体现思考的提问与转折。用中文 Markdown，保留关键公式/术语。
不要编造输入里没有的内容。"""


def build_note(nodes: dict[str, Any], chats: dict[str, Any], root_title: str, material_text: str = "") -> str:
    """笔记生成：综合资料+节点结构+各节点沉淀（含用户思考过程），写个性化 Markdown 笔记。"""
    client = DeepSeekClient()
    node_outline = []
    for nid, n in nodes.items():
        node_outline.append({
            "title": n.get("title"),
            "label": (n.get("label") or {}).get("text"),
            "parent": n.get("parent"),
        })
    # 每个节点：优先用沉淀摘要，缺失时用原始对话（含用户提问，体现思考过程）
    learn_outline = []
    for nid, n in nodes.items():
        title = n.get("title") or nid
        memory = (n.get("memory") or "").strip()
        msgs = chats.get(nid) or []
        if memory:
            learn_outline.append({"node": title, "summary": memory, "dialogue": _format_dialogue(msgs)[:1200]})
        elif msgs:
            learn_outline.append({"node": title, "dialogue": _format_dialogue(msgs)[:1500]})

    parts = [f"学习主题：{root_title}"]
    if material_text:
        parts.append("课程资料（解析正文）：\n" + material_text[:8000])
    parts.append("用户建的节点结构（标题/标签/父子关系）：\n" + json.dumps(node_outline, ensure_ascii=False))
    parts.append("各节点的学习沉淀与对话（含用户的提问与思考）：\n" + json.dumps(learn_outline, ensure_ascii=False))
    parts.append("请写一份体现用户思考过程的个性化 Markdown 学习笔记。")

    result = client.complete([
        {"role": "system", "content": NOTE_SYSTEM},
        {"role": "user", "content": "\n\n".join(parts)},
    ], max_tokens=4000, thinking=False)
    return result


MINDMAP_SYSTEM = """你是知识图谱构建助手。根据一个学习画布，生成一张知识导图。
输入包含：课程资料正文、用户建的节点（标题/标签/屏幕坐标/父子关系）、以及每个节点的学习沉淀（摘要优先，摘要缺失时为原始对话）。
要求：
1. 用户建的节点与父子位置只是参考，不要照搬。导图的节点要优先覆盖【各节点学习沉淀里真实学到的概念】（这是用户实际学到的东西），课程资料作为背景与补充。不要只按资料章节罗列而忽略学习内容。
2. 边（关系）不只有"包含/层级"，还可以是：先修（学 target 前要先学 source）、相关、应用、对比（易混淆）。尤其注意：对话中"为了理解A需要先懂B"的，B就是A的先修，不要建成A的子节点。多于一层的关系完全允许。
3. 每个节点给一段"解释"（60-120字）：说明这个概念是什么、和相邻概念的关系，基于资料和对话内容，不要编造。
4. 节点数量控制在 4-8 个（不要更多），覆盖对话中真实学到的重要内容；标题简短（不超过12字）；解释控制在 40-80 字。
5. 必须一次性输出完整 JSON，且 nodes、edges、overview 三个键都要有，edges 至少 2 条。
6. 用中文，贴合输入内容，不要输出输入里没有的知识。
7. overview：写一段对整张导图的总体解读（80-150字），概括这张图的核心脉络——这些概念整体在讲什么、学习主线是什么、关键概念间如何关联。放在图的最下方帮助用户鸟瞰全貌。
返回严格 JSON：
{"overview":"这张图整体讲……（80-150字）",
 "nodes":[{"id":"n1","title":"概念","label":"概念","explanation":"..."}],
 "edges":[{"source":"n1","target":"n2","type":"先修|包含|相关|应用|对比","reason":"10字内"}]}
注意 source→target 的读法：type=先修 表示"学 target 前先学 source"；其余类型读作 source 与 target 的关系。"""


def build_mindmap(nodes: dict[str, Any], chats: dict[str, Any], root_title: str, material_text: str = "") -> dict[str, Any]:
    """AI 综合资料+节点+对话+排布，生成带关系类型与解释的知识导图（非简单层级）。"""
    client = DeepSeekClient()
    node_outline = []
    for nid, n in nodes.items():
        node_outline.append({
            "id": nid,
            "title": n.get("title"),
            "label": (n.get("label") or {}).get("text"),
            "parent": n.get("parent"),
            "x": n.get("x"), "y": n.get("y"),
        })
    # 每个节点优先用沉淀后的 memory 摘要（信息密度高、无长度损失）；
    # 没有摘要时（该节点从未被子节点继承过）才回退到原始对话并截断。
    dialogue_outline = []
    for nid, node in nodes.items():
        title = node.get("title") or nid
        memory = (node.get("memory") or "").strip()
        if memory:
            dialogue_outline.append({"node": title, "summary": memory})
        else:
            msgs = chats.get(nid) or []
            if msgs:
                dialogue_outline.append({"node": title, "dialogue": _format_dialogue(msgs)[:1500]})

    parts = [f"学习主题：{root_title}"]
    if material_text:
        parts.append("课程资料（解析正文）：\n" + material_text[:8000])
    parts.append("用户建的节点（含屏幕坐标 x/y 与父子关系，仅供参考）：\n" + json.dumps(node_outline, ensure_ascii=False))
    parts.append("各节点学习沉淀（优先用摘要，摘要缺失时才是原始对话）：\n" + json.dumps(dialogue_outline, ensure_ascii=False))
    parts.append("请生成知识导图 JSON。")

    messages = [
        {"role": "system", "content": MINDMAP_SYSTEM},
        {"role": "user", "content": "\n\n".join(parts)},
    ]

    def parse_graph(text: str) -> dict[str, Any]:
        # 容忍 ```json 代码块与首尾空白
        cleaned = text.strip()
        if cleaned.startswith("```"):
            cleaned = cleaned.split("```", 2)[1].strip()
            if cleaned.startswith("json"):
                cleaned = cleaned[4:].strip()
        data = json.loads(cleaned)
        # qwen 偶发把 nodes 直接作为顶层数组返回
        if isinstance(data, list):
            return {"nodes": data, "edges": []}
        return data if isinstance(data, dict) else {}

    # qwen 对 json_mode 遵守不稳（有时返回数组、有时截断），用普通 complete + 自解析，重试两次
    result: dict[str, Any] = {}
    for _ in range(2):
        try:
            text = client.complete(messages, max_tokens=6000, thinking=False)
            result = parse_graph(text)
            if (isinstance(result.get("nodes"), list) and isinstance(result.get("edges"), list)
                    and result["edges"] and result.get("overview")):
                break
        except Exception:
            result = {}
    raw_nodes = result.get("nodes") if isinstance(result, dict) else None
    raw_edges = result.get("edges") if isinstance(result, dict) else None
    raw_overview = result.get("overview") if isinstance(result, dict) else None
    if not isinstance(raw_nodes, list) or not isinstance(raw_edges, list):
        raise TypeError("AI 返回的导图格式不正确")

    allowed_types = {"先修", "包含", "相关", "应用", "对比"}
    clean_nodes = []
    for i, nd in enumerate(raw_nodes[:12]):
        if not isinstance(nd, dict):
            continue
        title = str(nd.get("title", "")).strip()[:24]
        if not title:
            continue
        clean_nodes.append({
            "id": str(nd.get("id") or f"m{i}"),
            "title": title,
            "label": str(nd.get("label", "")).strip()[:8],
            "explanation": str(nd.get("explanation", "")).strip()[:400],
        })
    ids = {n["id"] for n in clean_nodes}
    clean_edges = []
    for ed in raw_edges:
        if not isinstance(ed, dict):
            continue
        s, t = str(ed.get("source", "")), str(ed.get("target", ""))
        etype = str(ed.get("type", "")).strip()
        if s in ids and t in ids and s != t and etype in allowed_types:
            clean_edges.append({"source": s, "target": t, "type": etype, "reason": str(ed.get("reason", "")).strip()[:20]})
    return {"nodes": clean_nodes, "edges": clean_edges, "overview": str(raw_overview or "").strip()[:400]}
