"""Agent 工具层：只读检索、学习技能与待审编辑建议。

安全边界：
- 只读工具全部校验课程归属（经 Notebook.course_id）；
- Agent 不直接改写 Notebook 正文：propose_notebook_edits 只创建待审
  NotebookEditSuggestion（ADR-0007），应用必须经审核端点按 CAS 写入正文；
- 仅当会话携带可编辑 Notebook（editable_notebook_id）时暴露编辑建议工具；
- 工具回填文本一律截断，防止多轮循环撑爆上下文。
"""

from __future__ import annotations

import json
import re
from typing import Any

from sqlalchemy.orm import Session

from app.ai.agent_read_tools import (
    _explain_term,
    _get_source_coverage,
    _list_course_materials,
    _list_course_notebooks,
    _read_material_page,
    _read_notebook,
    _search_course,
    _search_forest,
    load_notebook,
    truncate,
)
from app.ai.agent_tool_types import AgentScope, ToolOutcome
from app.db.model_utils import new_id
from app.db.models import Course, Notebook, NotebookEditSuggestion
from app.knowledge.proposals import create_knowledge_proposal
from app.notes.document import document_to_markdown, dump_document, load_document
from app.notes.edits import EditRejected, apply_edits, count_ops

NOTE_SUGGESTION_MAX_CHARS = 20000
_MAX_EDITS = 8
CHAT_MARKERS = (
    "已经提交", "待确认状态", "点「采纳」", "点「忽略」",
    "这版删了什么", "这版做了什么", "留下了什么", "我这边不会直接改动",
)


def resolve_editable_notebook(
    db: Session,
    *,
    scope: AgentScope,
    course_id: str,
    locked_notebook_id: str | None,
    requested_notebook_id: str | None,
    owner_id: str | None,
) -> tuple[Notebook | None, str]:
    """按会话范围解析可编辑笔记；不信任模型传入的 notebook_id。

    允许集合：notebook/note=锁定笔记，course=本课程笔记，global=本人名下笔记。
    归属必须匹配当前主体；无主体（内部调用）时不放宽为全局，仍要求范围边界。
    """
    from app.core.ownership import notebook_owner_id

    target_id = str(requested_notebook_id or locked_notebook_id or "").strip()
    if not target_id:
        return None, "没有指定可编辑的笔记。请先锁定一篇笔记或提供 notebook_id。"
    book = db.get(Notebook, target_id)
    if book is None or book.deleted_at is not None:
        return None, "目标笔记不存在或已删除。"

    if scope in ("notebook", "note"):
        if locked_notebook_id and target_id != locked_notebook_id:
            return None, "只能修改本轮锁定的那一篇笔记。"
    elif scope == "course":
        if course_id and book.course_id != course_id:
            return None, "该笔记不属于当前课程，不能修改。"
    # global：仅按本人归属校验，见下。

    if owner_id is not None and notebook_owner_id(db, book) != owner_id:
        return None, "目标笔记不属于你，不能修改。"
    return book, ""


def _spec(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {"type": "object", "properties": properties, "required": required},
        },
    }


def build_tool_specs(
    *,
    scope: AgentScope,
    editable_notebook: bool,
    allow_web: bool = True,
    allow_quiz: bool = False,
    fixed_material_id: str | None = None,
    write_mode: bool | None = None,
) -> list[dict]:
    # write_mode 是会话级 ask/write 权限，是唯一权威开关；显式传入 False（ask）时
    # 必须关闭编辑工具，即使旧口径 editable_notebook 为真。未传时才回落旧行为以兼容旧调用方。
    can_edit = editable_notebook if write_mode is None else write_mode
    if scope == "notebook":
        # Notebook 会话默认只读；write 模式下追加"对锁定笔记提修改建议"，其余工具仍不开放。
        specs = [_spec(
            "read_notebook",
            "只读取本轮锁定的 Notebook 正文，不得检索课程或其他 Notebook。",
            {}, [],
        )]
        # notebook 范围历史上被硬限制为只读，只有显式 write_mode=True 才解锁编辑，
        # 不因旧口径 editable_notebook 而放开，保持旧调用方行为不变。
        if write_mode is True:
            specs.append(_spec(
                "propose_notebook_edits",
                "对当前锁定的笔记提交结构化修改建议，用户逐块审核后才写入正文。"
                "只能修改本轮锁定的那一篇笔记。",
                {
                    "rationale": {"type": "string", "description": "一句话说明这批修改的意图"},
                    "edits": {
                        "type": "array", "description": "1-8 个按顺序执行的操作",
                        "items": {
                            "type": "object",
                            "properties": {
                                "op": {"type": "string", "enum": [
                                    "append", "insert_after_heading", "replace_section", "remove_section"
                                ]},
                                "anchor": {"type": "string"},
                                "content": {"type": "string"},
                            },
                            "required": ["op"],
                        },
                    },
                },
                ["edits"],
            ))
        return specs
    search_scope_desc = (
        "只检索本轮锁定的 Notebook 正文，不得访问课程其他笔记或课件。"
        if scope == "note" else
        "仅检索用户当前选中的课件，不得扩大到其他资料。"
        if fixed_material_id else "检索当前课程的资料解析内容与学习笔记正文。"
    )
    search_properties = {"query": {"type": "string", "description": "检索关键词或短语"}}
    if scope != "note" and not fixed_material_id:
        search_properties["material_id"] = {"type": "string", "description": "可选：限定某份资料"}
    skill_material_property = (
        {"material_id": {"type": "string", "description": "可选：只针对指定课件"}}
        if scope != "note" and not fixed_material_id else {}
    )
    specs: list[dict] = [
        _spec(
            "search_course",
            f"{search_scope_desc} 回答需要课程依据时先调用它。",
            search_properties,
            ["query"],
        ),
        _spec("explain_term", "在当前范围内定位一个术语出现的原文摘录。",
              {"term": {"type": "string", "description": "术语"},
               **({"material_id": {"type": "string", "description": "可选：限定某份资料"}}
                  if scope != "note" and not fixed_material_id else {})}, ["term"]),
    ]
    if scope == "note" or not fixed_material_id:
        specs.append(_spec(
            "read_notebook",
            "读取当前锁定笔记的完整正文（Markdown 视图）。检查用户写的内容时使用。"
            if scope == "note" else "读取一本课程笔记的完整正文（Markdown 视图）。检查用户写的内容时使用。",
            {} if scope == "note" else {
                "notebook_id": {"type": "string", "description": "笔记 ID；当前打开的笔记可省略"},
            }, [],
        ))
    if scope != "note":
        material_property = (
            {}
            if fixed_material_id else
            {"material_id": {"type": "string", "description": "可选：限定某份资料；省略=按整门课程检索定位"}}
        )
        specs.append(_spec(
            "read_material_page",
            "读取课件某一页的解析原文（标题、段落、公式、表格与图片说明），"
            "需要核对某页到底讲了什么、或用户问到具体页码时使用。"
            + ("只针对当前锁定的课件。" if fixed_material_id else ""),
            {**material_property, "page_number": {"type": "integer", "description": "页码，从 1 开始"}},
            ["page_number"],
        ))
    if allow_web:
        specs.append(_spec(
            "web_search",
            "联网搜索课程外部的补充资料。课程依据不足时使用；结果必须标注为网络来源。",
            {"query": {"type": "string", "description": "搜索关键词"}}, ["query"],
        ))
    if scope in ("course", "global") and not fixed_material_id:
        specs.extend([
            _spec("list_course_notebooks", "列出当前课程全部笔记的标题、ID 与节数。", {}, []),
            _spec(
                "list_course_materials",
                "列出当前课程的课件清单（讲次、ID、页数、解析状态）。"
                "需要把检索或整页阅读定位到某一讲时，先调用它拿到 material_id。",
                {}, [],
            ),
            _spec(
                "get_source_coverage",
                "查询某份资料的解析内容被当前课程笔记正文引用了多少（覆盖/遗漏）。",
                {"material_id": {"type": "string", "description": "资料 ID"}}, ["material_id"],
            ),
        ])
    if scope == "global":
        specs.append(_spec(
            "search_forest",
            "跨全部课程搜索笔记正文（知识森林全局检索）。结果会标明所属课程。",
            {"query": {"type": "string", "description": "课程名、笔记标题或知识点关键词"}},
            ["query"],
        ))
    if can_edit and scope in ("course", "global"):
        specs.append(_spec(
            "propose_knowledge_node",
            "提议在课程知识图谱中新增一个知识点节点（pending，用户审核后才进入图谱）。",
            {
                "candidate_name": {"type": "string", "description": "知识点名称（≤20 字）"},
                "candidate_summary": {"type": "string", "description": "一句话概括"},
                "rationale": {"type": "string", "description": "提议依据"},
                "confidence": {"type": "number", "description": "0-1 置信度"},
            },
            ["candidate_name", "candidate_summary", "rationale"],
        ))
    if can_edit and scope in ("note", "course", "global"):
        # ADR-0007：编辑建议产生端重新开放；只创建待审建议，不直接改动正文。
        specs.append(_spec(
            "propose_notebook_edits",
            (
                "对笔记提交结构化修改建议，用户在前端逐块审核后才写入正文。"
                "用户要求修改、整理、补充或纠错笔记内容时使用；不要在回答正文里复述整篇修改结果。"
                + ("只能修改当前锁定的那一篇笔记。" if scope == "note" else
                   "只能修改当前课程内的笔记，不能改其他课程。" if scope == "course" else
                   "只能修改你本人名下的笔记。")
            ),
            {
                "notebook_id": {"type": "string", "description": "目标笔记 ID；省略时按当前锁定笔记（若有）"},
                "rationale": {"type": "string", "description": "一句话说明这批修改的意图"},
                "edits": {
                    "type": "array",
                    "description": "1-8 个按顺序执行的操作；content 一律为 Markdown，且只包含笔记本身内容",
                    "items": {
                        "type": "object",
                        "properties": {
                            "op": {
                                "type": "string",
                                "enum": ["append", "insert_after_heading", "replace_section", "remove_section"],
                                "description": "append=追加到文末；insert_after_heading=插入到小节标题后；replace_section=替换小节内容（保留标题）；remove_section=删除整个小节",
                            },
                            "anchor": {"type": "string", "description": "目标小节标题原文，必须与正文标题逐字一致；append 不需要"},
                            "content": {"type": "string", "description": "Markdown 内容；remove_section 不需要"},
                        },
                        "required": ["op"],
                    },
                },
            },
            ["edits"],
        ))
    if allow_quiz:
        specs.extend([
            _spec(
                "generate_quiz",
                "根据课程材料生成可作答并自动判分的自测题。用户明确要求出题或测验时调用，禁止直接在回答文本中列题。",
                {
                    **skill_material_property,
                    "count": {"type": "integer", "description": "题目数量，1-5，默认 3"},
                    "focus": {"type": "string", "description": "可选：出题重点"},
                    "difficulty": {"type": "string", "description": "可选：用户指定的难度原话"},
                }, [],
            ),
            _spec(
                "generate_review_outline",
                "根据课程材料整理复习提纲卡。用户明确要求复习提纲、整理或梳理时调用；不要写入笔记。",
                {**skill_material_property, "focus": {"type": "string"}}, [],
            ),
            _spec(
                "generate_concept_contrast",
                "根据课程材料生成易混概念对比卡。用户明确要求概念辨析或比较时调用；不要写入笔记。",
                {**skill_material_property, "focus": {"type": "string"}}, [],
            ),
        ])
    return specs


def _learning_material(db: Session, *, course_id: str, material_id: str | None, notebook_id: str | None) -> str:
    """优先遵守用户明确选中的资料，其次使用锁定 Notebook，再回退课程资料。"""
    from app.services.skills import _skill_source

    if material_id:
        return _skill_source(db, course_id=course_id, material_id=material_id, notebook_id=None)
    return _skill_source(db, course_id=course_id, material_id=None, notebook_id=notebook_id)


def _search_course_scoped(
    db: Session, *, course_id: str, arguments: dict[str, Any],
    scope: AgentScope, locked_notebook_id: str | None, fixed_material_id: str | None,
) -> ToolOutcome:
    scoped = dict(arguments)
    if fixed_material_id:
        scoped["material_id"] = fixed_material_id
    return _search_course(db, course_id=course_id, arguments=scoped,
                          scope=scope, locked_notebook_id=locked_notebook_id)


def _generate_quiz(
    db: Session, *, course_id: str, arguments: dict[str, Any], conversation_id: str | None,
    scope: AgentScope, locked_notebook_id: str | None, fixed_material_id: str | None,
) -> ToolOutcome:
    from app.services.quiz import QuizSchemaError, create_quiz, generate_quiz_payload

    if scope == "note" and not locked_notebook_id:
        return ToolOutcome("笔记范围不可用", "当前锁定笔记不存在，已拒绝使用课程其他素材。")
    material_id = None if scope == "note" else fixed_material_id or str(arguments.get("material_id") or "").strip() or None
    notebook_id = locked_notebook_id if scope == "note" else None
    source = _learning_material(db, course_id=course_id, material_id=material_id, notebook_id=notebook_id)
    if not source.strip():
        return ToolOutcome("没有可出题的材料", "当前课程没有可用的解析资料或笔记，暂时无法出题。")
    try:
        count = max(1, min(5, int(arguments.get("count") or 3)))
    except (TypeError, ValueError):
        count = 3
    course = db.get(Course, course_id)
    try:
        payload = generate_quiz_payload(
            source, count=count, focus=str(arguments.get("focus") or "")[:200],
            course_name=course.name if course else "课程",
            difficulty=str(arguments.get("difficulty") or "")[:30],
        )
    except QuizSchemaError as exc:
        return ToolOutcome("出题未通过校验", f"题目未通过质量校验（{exc}），请如实告知用户并建议换个重点。")
    except Exception as exc:
        return ToolOutcome("出题失败", f"出题服务暂时不可用（{type(exc).__name__}），请稍后再试。")
    quiz = create_quiz(
        db, course_id=course_id, conversation_id=conversation_id, material_id=material_id,
        title=payload["title"], items=payload["items"],
    )
    count_created = len(payload["items"])
    return ToolOutcome(
        f"生成了 {count_created} 道自测题《{quiz.title}》",
        f"已生成自测卷《{quiz.title}》（{count_created} 题）。请简要介绍考查内容，用户可在前端卡片作答并查看讲评。",
        suggestions=[{"type": "quiz", "id": quiz.id, "quiz_id": quiz.id, "title": quiz.title, "item_count": count_created}],
    )


def _generate_review_outline(
    db: Session, *, course_id: str, arguments: dict[str, Any], conversation_id: str | None,
    scope: AgentScope, locked_notebook_id: str | None, fixed_material_id: str | None,
) -> ToolOutcome:
    from app.services.quiz import create_review_artifact
    from app.services.skills import SkillSchemaError, generate_review_outline_payload

    if scope == "note" and not locked_notebook_id:
        return ToolOutcome("笔记范围不可用", "当前锁定笔记不存在，已拒绝使用课程其他素材。")
    material_id = None if scope == "note" else fixed_material_id or str(arguments.get("material_id") or "").strip() or None
    notebook_id = locked_notebook_id if scope == "note" else None
    source = _learning_material(db, course_id=course_id, material_id=material_id, notebook_id=notebook_id)
    if not source.strip():
        return ToolOutcome("没有可整理的材料", "当前课程没有可用的解析资料或笔记，暂时无法整理提纲。")
    course = db.get(Course, course_id)
    try:
        payload = generate_review_outline_payload(
            source, course_name=course.name if course else "课程", focus=str(arguments.get("focus") or "")[:200],
        )
    except SkillSchemaError as exc:
        return ToolOutcome("提纲未通过校验", f"提纲未通过质量校验（{exc}），请如实告知用户。")
    except Exception as exc:
        return ToolOutcome("提纲整理失败", f"提纲服务暂时不可用（{type(exc).__name__}），请稍后再试。")
    artifact = create_review_artifact(
        db, course_id=course_id, conversation_id=conversation_id,
        kind="review_outline", title=payload["title"], payload=payload,
    )
    item_count = sum(len(module["items"]) for module in payload["modules"])
    return ToolOutcome(
        f"整理出 {len(payload['modules'])} 个复习模块",
        f"已生成复习提纲《{payload['title']}》，可在卡片上查看与勾选。",
        suggestions=[{"type": "review_outline", "id": artifact.id, "artifact_id": artifact.id,
                      "title": payload["title"], "module_count": len(payload["modules"]),
                      "item_count": item_count, "modules": payload["modules"]}],
    )


def _generate_concept_contrast(
    db: Session, *, course_id: str, arguments: dict[str, Any], conversation_id: str | None,
    scope: AgentScope, locked_notebook_id: str | None, fixed_material_id: str | None,
) -> ToolOutcome:
    from app.services.quiz import create_review_artifact
    from app.services.skills import SkillSchemaError, generate_concept_contrast_payload

    if scope == "note" and not locked_notebook_id:
        return ToolOutcome("笔记范围不可用", "当前锁定笔记不存在，已拒绝使用课程其他素材。")
    material_id = None if scope == "note" else fixed_material_id or str(arguments.get("material_id") or "").strip() or None
    notebook_id = locked_notebook_id if scope == "note" else None
    source = _learning_material(db, course_id=course_id, material_id=material_id, notebook_id=notebook_id)
    if not source.strip():
        return ToolOutcome("没有可辨析的材料", "当前课程没有可用的解析资料或笔记，暂时无法整理概念对比。")
    course = db.get(Course, course_id)
    try:
        payload = generate_concept_contrast_payload(
            source, course_name=course.name if course else "课程", focus=str(arguments.get("focus") or "")[:200],
        )
    except SkillSchemaError as exc:
        return ToolOutcome("辨析未通过校验", f"概念辨析未通过质量校验（{exc}），请如实告知用户。")
    except Exception as exc:
        return ToolOutcome("概念辨析失败", f"辨析服务暂时不可用（{type(exc).__name__}），请稍后再试。")
    title = "、".join(f"{pair['a']} vs {pair['b']}" for pair in payload["pairs"])[:300]
    artifact = create_review_artifact(
        db, course_id=course_id, conversation_id=conversation_id,
        kind="concept_contrast", title=title, payload=payload,
    )
    return ToolOutcome(
        f"辨析了 {len(payload['pairs'])} 组概念",
        f"已生成概念对比卡：{title}。请简要说明核心区别，完整对比见卡片。",
        suggestions=[{"type": "concept_contrast", "id": artifact.id, "artifact_id": artifact.id,
                      "pair_count": len(payload["pairs"]), "pairs": payload["pairs"]}],
    )


def _web_search(db: Session, *, course_id: str, arguments: dict[str, Any], allow_web: bool = True) -> ToolOutcome:
    from app.web_search.service import availability, search_policy, search_with_sources
    from app.web_search.tavily import WebSearchError

    query = str(arguments.get("query") or "").strip()[:200]
    if not query:
        return ToolOutcome("搜索词为空", "请提供非空 query。")
    policy = search_policy(allow=allow_web)
    available, reason = availability(policy)
    if not available:
        detail = f"联网搜索当前不可用（{reason or '未配置'}）。请只依据课程资料回答，并向用户说明该限制。"
        return ToolOutcome("联网补充不可用", detail)
    try:
        results = search_with_sources(
            db, course_id=course_id, query=query, policy=policy, origin="agent_tool",
        )
        if not results:
            return ToolOutcome("联网搜索无结果", "联网搜索没有返回可用结果。")
        body = "\n\n".join(
            f"[网络来源 {index + 1} | {item['title']} | {item['url']}]\n{item['snippet'][:300]}"
            for index, item in enumerate(results)
        )
        return ToolOutcome(f"联网搜索「{query}」得到 {len(results)} 条", truncate(body), web_results=results)
    except WebSearchError:
        return ToolOutcome("联网搜索失败", "联网搜索失败，请只依据课程资料回答并说明限制。")


def _propose_notebook_edits(
    db: Session,
    *,
    course_id: str,
    scope: AgentScope,
    editable_notebook_id: str | None,
    arguments: dict[str, Any],
) -> ToolOutcome:
    from app.core.identity import current_principal

    principal = current_principal()
    owner_id = principal.id if principal else None
    notebook, error = resolve_editable_notebook(
        db, scope=scope, course_id=course_id,
        locked_notebook_id=editable_notebook_id,
        requested_notebook_id=arguments.get("notebook_id"),
        owner_id=owner_id,
    )
    if notebook is None:
        return ToolOutcome("超出可编辑范围", error)
    edits = arguments.get("edits")
    if not isinstance(edits, list) or not 1 <= len(edits) <= _MAX_EDITS:
        return ToolOutcome(
            "操作列表无效",
            f"edits 必须是 1-{_MAX_EDITS} 个操作对象的数组。不要提交整篇重写。",
        )
    if any(isinstance(edit, dict) and edit.get("op") == "replace_selection" for edit in edits):
        return ToolOutcome("操作无法执行", "局部选区修订须从 Notebook 编辑器发起。")
    rationale = str(arguments.get("rationale") or "").strip()[:200] or "AI 学习助手提出的修改建议"
    stored = load_document(notebook.document_json)
    try:
        final = apply_edits(stored.content, edits)
    except EditRejected as exc:
        return ToolOutcome("操作无法执行", f"{exc}。请修正后重新提交。")
    markdown = document_to_markdown(final)
    if not markdown.strip():
        return ToolOutcome("结果为空", "按这批操作修改后笔记正文为空，已拒绝。")
    if len(markdown) > NOTE_SUGGESTION_MAX_CHARS:
        return ToolOutcome("超出长度上限", "修改后的笔记超过长度上限，请拆分成多次较小的修改。")
    markers = [marker for marker in CHAT_MARKERS if marker in markdown]
    if markers:
        return ToolOutcome(
            "建议混入对话文字",
            f"修改后的正文中出现了对话性文字（{'、'.join(markers[:3])}）。操作的 content 只能包含笔记本身。",
        )
    paragraphs = [paragraph.strip() for paragraph in re.split(r"\n\s*\n", markdown) if paragraph.strip()]
    duplicated = {paragraph for paragraph in paragraphs if paragraphs.count(paragraph) > 1}
    if duplicated:
        return ToolOutcome(
            "建议含重复段落",
            "修改后的正文里出现了完全重复的段落。请检查操作列表：每个段落只应出现一次。",
        )
    suggestion = NotebookEditSuggestion(
        id=new_id(),
        notebook_id=notebook.id,
        base_revision=notebook.document_revision,
        rationale=rationale,
        ops_json=json.dumps(edits, ensure_ascii=False),
        proposed_document_json=dump_document(final),
        status="pending",
    )
    db.add(suggestion)
    db.flush()
    return ToolOutcome(
        f"提交《{notebook.title}》修改建议：{len(edits)} 项操作（待用户确认）",
        f"已为笔记《{notebook.title}》创建结构化修改建议（{count_ops(edits)}；待确认状态，不会直接改动正文）。"
        "请在回答里向用户说明每项操作的意图，由用户在前端逐块审阅后采纳。",
        suggestions=[{
            "type": "notebook_edit_suggestion", "id": suggestion.id,
            "notebook_id": notebook.id, "notebook_title": notebook.title,
            "base_revision": suggestion.base_revision, "impact": rationale,
        }],
    )


def _propose_knowledge_node(db: Session, *, course_id: str, arguments: dict[str, Any]) -> ToolOutcome:
    name = str(arguments.get("candidate_name") or "").strip()[:300]
    summary = str(arguments.get("candidate_summary") or "").strip()[:500]
    rationale = str(arguments.get("rationale") or "").strip()[:500] or "AI 学习助手提议的新知识点"
    try:
        confidence = float(arguments.get("confidence") or 0.6)
    except (TypeError, ValueError):
        confidence = 0.6
    if not name or not summary:
        return ToolOutcome("提案字段缺失", "candidate_name 与 candidate_summary 均不能为空。")
    proposal = create_knowledge_proposal(
        db, course_id=course_id, material_id=None, candidate_name=name,
        candidate_summary=summary, kind="new", confidence=confidence,
        rationale=rationale, model_version="agent-dock-2",
    )
    return ToolOutcome(
        f"提议新知识节点《{name}》（待审核）",
        f"已创建知识图谱节点提案《{name}》（待审核状态）。请在回答里说明提议理由，由用户在知识图谱中审核。",
        suggestions=[{"type": "knowledge_proposal", "id": proposal.id, "name": proposal.candidate_name}],
    )


_EXECUTORS = {
    "search_course": _search_course,
    "read_notebook": _read_notebook,
    "list_course_notebooks": _list_course_notebooks,
    "list_course_materials": _list_course_materials,
    "read_material_page": _read_material_page,
    "search_forest": _search_forest,
    "get_source_coverage": _get_source_coverage,
    "explain_term": _explain_term,
    "web_search": _web_search,
    "propose_knowledge_node": _propose_knowledge_node,
    "propose_notebook_edits": _propose_notebook_edits,
    "generate_quiz": _generate_quiz,
    "generate_review_outline": _generate_review_outline,
    "generate_concept_contrast": _generate_concept_contrast,
}

_EXECUTOR_PARAMS: dict[str, tuple[str, ...]] = {
    "search_course": ("course_id", "arguments", "scope", "locked_notebook_id", "fixed_material_id"),
    "read_notebook": ("course_id", "arguments", "scope", "locked_notebook_id"),
    "list_course_notebooks": ("course_id",),
    "list_course_materials": ("course_id",),
    "read_material_page": ("course_id", "arguments", "fixed_material_id"),
    "search_forest": ("course_id", "arguments"),
    "get_source_coverage": ("course_id", "arguments"),
    "explain_term": ("course_id", "arguments", "scope", "locked_notebook_id", "fixed_material_id"),
    "web_search": ("course_id", "arguments", "allow_web"),
    "propose_knowledge_node": ("course_id", "arguments"),
    "propose_notebook_edits": ("course_id", "scope", "arguments", "editable_notebook_id"),
    "generate_quiz": ("course_id", "arguments", "conversation_id", "scope", "locked_notebook_id", "fixed_material_id"),
    "generate_review_outline": ("course_id", "arguments", "conversation_id", "scope", "locked_notebook_id", "fixed_material_id"),
    "generate_concept_contrast": ("course_id", "arguments", "conversation_id", "scope", "locked_notebook_id", "fixed_material_id"),
}
_EXECUTORS["search_course"] = _search_course_scoped


def execute_tool(
    db: Session,
    *,
    course_id: str,
    name: str,
    arguments: dict[str, Any],
    scope: AgentScope = "course",
    locked_notebook_id: str | None = None,
    editable_notebook_id: str | None = None,
    allow_web: bool = True,
    allow_quiz: bool = False,
    conversation_id: str | None = None,
    fixed_material_id: str | None = None,
    write_mode: bool | None = None,
) -> ToolOutcome:
    if name in {"generate_quiz", "generate_review_outline", "generate_concept_contrast"} and not allow_quiz:
        return ToolOutcome("学习技能未启用", "当前对话未启用测验与复习技能。")
    handler = _EXECUTORS.get(name)
    if handler is None:
        return ToolOutcome(f"未知工具 {name}", f"工具 {name} 不存在；可用工具见系统提示。")
    allowed_names = {
        spec["function"]["name"] for spec in build_tool_specs(
            scope=scope,
            editable_notebook=bool(editable_notebook_id),
            allow_web=allow_web,
            allow_quiz=allow_quiz,
            fixed_material_id=fixed_material_id,
            write_mode=write_mode,
        )
    }
    if name not in allowed_names:
        return ToolOutcome("工具超出当前范围", f"当前提问范围不允许执行 {name}，已拒绝访问。")
    available: dict[str, Any] = {
        "course_id": course_id,
        "arguments": arguments,
        "scope": scope,
        "locked_notebook_id": locked_notebook_id,
        "editable_notebook_id": editable_notebook_id,
        "allow_web": allow_web,
        "allow_quiz": allow_quiz,
        "conversation_id": conversation_id,
        "fixed_material_id": fixed_material_id,
    }
    kwargs = {key: available[key] for key in _EXECUTOR_PARAMS.get(name, ())}
    try:
        return handler(db, **kwargs)
    except Exception as exc:  # 工具失败必须降级为文本回给模型，不能打断 SSE 流
        return ToolOutcome(
            f"工具 {name} 执行失败",
            f"工具执行失败（{type(exc).__name__}）。请换一种方式继续，或如实告知用户该步骤失败。",
        )


def arguments_from_json(raw: str) -> dict[str, Any]:
    if not raw or not raw.strip():
        return {}
    try:
        decoded = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return decoded if isinstance(decoded, dict) else {}


__all__ = ["Notebook", "arguments_from_json", "build_tool_specs", "execute_tool"]
