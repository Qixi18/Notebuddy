"""业务归属判定（ADR-0021）。

统一入口：所有私人资源的 owner 校验都从这里走，避免各路由各写一套。
规则：
- 主体存在时必须匹配归属，否则与"不存在"同样返回 404（不泄露存在性）。
- local 单机直连请求由身份中间件绑定到固定本地主体；shared 请求必须由 Gateway 签名。
- Notebook 的归属：自身 `owner_id` 优先；缺失时继承所属课程的 `owner_id`。
"""

from __future__ import annotations

from fastapi import HTTPException
from app.services.errors import ApplicationError
from sqlalchemy.orm import Session

from app.core.identity import current_principal
from app.db.forest_models import ForestJob
from app.db.models import (
    Conversation,
    Course,
    KnowledgeProposal,
    Material,
    Notebook,
    NotebookRelation,
    Quiz,
    QuizItem,
    ReviewArtifact,
)

NOT_FOUND_DETAIL = "resource not found"


def current_owner_id() -> str | None:
    """当前已验证或本地单机主体 id；纯内部调用可能没有请求主体。"""
    principal = current_principal()
    return principal.id if principal else None


def require_owner_id(owner_id: str | None = None) -> str:
    """Resolve an explicit or request-scoped principal; never interpret missing identity as global scope."""
    resolved = owner_id or current_owner_id()
    if not resolved:
        raise ApplicationError(401, "authenticated principal required")
    return resolved


def _reject() -> HTTPException:
    return HTTPException(status_code=404, detail=NOT_FOUND_DETAIL)


def owned_course(db: Session, course_id: str, owner_id: str | None) -> Course:
    course = db.get(Course, course_id)
    if course is None or (owner_id is not None and course.owner_id != owner_id):
        raise _reject()
    return course


def notebook_owner_id(db: Session, book: Notebook) -> str | None:
    """Notebook 的有效归属：自身优先，其次继承课程。"""
    if book.owner_id is not None:
        return book.owner_id
    if book.course_id is None:
        return None
    course = db.get(Course, book.course_id)
    return course.owner_id if course is not None else None


def owned_notebook(db: Session, notebook_id: str, owner_id: str | None) -> Notebook:
    book = db.get(Notebook, notebook_id)
    if book is None or (owner_id is not None and notebook_owner_id(db, book) != owner_id):
        raise _reject()
    return book


def conversation_owner_id(db: Session, conversation: Conversation) -> str | None:
    """会话归属：课程会话继承课程 owner；Notebook 会话继承 Notebook owner。

    `scope=global`/旧 `note` 会话没有课程或 Notebook 挂载，无法归属 ——
    多用户模式下视为不可见。
    """
    if conversation.course_id is not None:
        course = db.get(Course, conversation.course_id)
        return course.owner_id if course is not None else None
    if conversation.notebook_id is not None:
        book = db.get(Notebook, conversation.notebook_id)
        return notebook_owner_id(db, book) if book is not None else None
    return None


def owned_conversation(
    db: Session, conversation_id: str, owner_id: str | None
) -> Conversation:
    conversation = db.get(Conversation, conversation_id)
    if conversation is None or (
        owner_id is not None and conversation_owner_id(db, conversation) != owner_id
    ):
        raise _reject()
    return conversation


def material_owner_id(db: Session, material: Material) -> str | None:
    """资料归属：优先所属 Notebook，其次旧版课程归属。"""
    if material.notebook_id is not None:
        book = db.get(Notebook, material.notebook_id)
        return notebook_owner_id(db, book) if book is not None else None
    if material.course_id is not None:
        course = db.get(Course, material.course_id)
        return course.owner_id if course is not None else None
    return None


def owned_material(db: Session, material_id: str, owner_id: str | None) -> Material:
    material = db.get(Material, material_id)
    if material is None or (
        owner_id is not None and material_owner_id(db, material) != owner_id
    ):
        raise _reject()
    return material


def require_owned_resource_ids(
    db: Session,
    owner_id: str | None,
    *,
    material_id: str | None = None,
    notebook_id: str | None = None,
) -> None:
    """校验请求体里客户端自带的资源 id。

    会话/课程本身已由路由守卫，但请求体仍可携带任意 `material_id`、
    `notebook_context.notebook_id`；这些必须与主体归属一致，否则检索会把
    别人的资料送进提示词（ADR-0021 决定 2）。
    """
    if owner_id is None:
        return
    if notebook_id:
        owned_notebook(db, notebook_id, owner_id)
    if material_id:
        owned_material(db, material_id, owner_id)


def owned_quiz(db: Session, quiz_id: str, owner_id: str | None) -> Quiz:
    quiz = db.get(Quiz, quiz_id)
    if quiz is None:
        raise _reject()
    if owner_id is not None:
        if quiz.course_id is None:
            raise _reject()
        owned_course(db, quiz.course_id, owner_id)
    return quiz


def owned_quiz_item(db: Session, item_id: str, owner_id: str | None) -> QuizItem:
    item = db.get(QuizItem, item_id)
    if item is None:
        raise _reject()
    owned_quiz(db, item.quiz_id, owner_id)
    return item


def owned_review_artifact(db: Session, artifact_id: str, owner_id: str | None) -> ReviewArtifact:
    artifact = db.get(ReviewArtifact, artifact_id)
    if artifact is None:
        raise _reject()
    if artifact.course_id is not None:
        owned_course(db, artifact.course_id, owner_id)
    elif owner_id is not None:
        raise _reject()
    return artifact


def owned_notebook_relation(
    db: Session, relation_id: str, owner_id: str | None
) -> NotebookRelation:
    """关系两端都必须属于同一主体（ADR-0021 决定 2：关联两端同 owner）。"""
    relation = db.get(NotebookRelation, relation_id)
    if relation is None:
        raise _reject()
    if owner_id is None:
        return relation
    owned_notebook(db, relation.source_notebook_id, owner_id)
    owned_notebook(db, relation.target_notebook_id, owner_id)
    return relation


def deny_unattributable(owner_id: str | None, reason: str) -> None:
    """无法归属的全局实体：多用户模式下默认拒绝（ADR-0021 决定 4）。"""
    if owner_id is not None:
        raise HTTPException(status_code=403, detail=reason)


def owned_forest_job(db: Session, job_id: str, owner_id: str | None) -> ForestJob:
    """森林任务归属：按挂载课程判定；无课程的导入类任务无法归属 → 403。"""
    job = db.get(ForestJob, job_id)
    if job is None:
        raise _reject()
    if owner_id is None:
        return job
    if job.course_id is None:
        raise HTTPException(status_code=403, detail="该森林任务无法归属到当前主体")
    owned_course(db, job.course_id, owner_id)
    return job


def owned_knowledge_proposal(
    db: Session, proposal_id: str, owner_id: str | None
) -> KnowledgeProposal:
    """知识提案归属：按所属课程判定。"""
    proposal = db.get(KnowledgeProposal, proposal_id)
    if proposal is None:
        raise _reject()
    if owner_id is not None:
        if proposal.course_id is None:
            raise _reject()
        owned_course(db, proposal.course_id, owner_id)
    return proposal
