"""Automatic cross-course links use Notebook body versions, never legacy Notes."""

import contextlib
import json

import pytest
from sqlalchemy import select

from app.db.models import (
    ForestJob,
    NotebookGenerationJob,
    NotebookRelation,
    ProviderUsageReservation,
)
from app.forest import jobs, notebook_relations
from app.forest.notebook_relations import enqueue_notebook_relations
from app.notes.store import write_document
from tests.notebook_fixtures import make_course, make_notebook, make_sessionmaker

pytest_plugins = ["tests.notebook_fixtures"]


def _document(text):
    return {"type": "doc", "content": [
        {"type": "heading", "attrs": {"blockId": "h-1", "level": 1},
         "content": [{"type": "text", "text": "导数与优化"}]},
        {"type": "paragraph", "attrs": {"blockId": "p-1"},
         "content": [{"type": "text", "text": text}]},
    ]}


def _setup(session):
    books = []
    for name in ("微积分", "机器学习"):
        course = make_course(session, name)
        book = make_notebook(session, course, name + "笔记")
        write_document(session, book, _document(name + "使用函数导数描述局部变化，梯度下降沿负梯度更新参数。"),
                       expected_revision=0)
        books.append(book)
    session.commit()
    return books


def _configure(monkeypatch, engine, client):
    factory = make_sessionmaker(engine)
    monkeypatch.setattr(jobs, "SessionLocal", factory)
    monkeypatch.setattr(notebook_relations, "SessionLocal", factory)
    monkeypatch.setattr(notebook_relations, "DeepSeekClient", lambda: client)


class Client:
    configured = True

    def complete_json(self, messages, **kwargs):
        payload = json.loads(messages[1]["content"])
        assert all(row.get("title") and row.get("excerpt") for row in payload["sources"])
        assert all("block_id" not in row for row in payload["sources"])
        assert "file_usage" not in payload
        return {"relations": [{
            "source_key": payload["sources"][0]["key"],
            "target_key": payload["targets"][0]["key"],
            "relation_type": "application", "reason": "梯度下降应用了导数描述局部变化的概念。",
            "importance": 4,
        }]}


def test_automatic_links_are_versioned_idempotent_and_notebook_scoped(session, engine, monkeypatch):
    source, target = _setup(session)
    first = enqueue_notebook_relations(session, source.course_id)
    again = enqueue_notebook_relations(session, source.course_id)
    assert first.id == again.id
    session.commit()
    _configure(monkeypatch, engine, Client())
    assert jobs.claim_next_forest_job() == first.id
    jobs.process_forest_job(first.id)
    session.expire_all()
    assert session.get(ForestJob, first.id).status == "completed"
    relation = session.scalar(select(NotebookRelation))
    assert relation.source_notebook_id == source.id
    assert relation.target_notebook_id == target.id
    assert relation.source_block_id == relation.target_block_id == "h-1"
    assert relation.source_fingerprint and relation.target_fingerprint
    assert relation.origin == "ai"
    assert relation.importance == 4
    jobs.process_forest_job(first.id)
    assert len(list(session.scalars(select(NotebookRelation)))) == 1


@pytest.mark.parametrize("keep_real_link", [False, True])
def test_automatic_links_skip_superficial_pairs_without_failing_the_batch(
    session, engine, monkeypatch, keep_real_link,
):
    class MixedClient(Client):
        def complete_json(self, messages, **kwargs):
            assert '{"relations":[]}' in messages[0]["content"]
            real = super().complete_json(messages, **kwargs)["relations"][0]
            analogy = {
                **real, "relation_type": "related", "importance": 5,
                "reason": "有权码的权值求和式与最小二乘的平方和形式相似，但仅形式类比，无实质依赖。",
            }
            return {"relations": [analogy, real] if keep_real_link else [analogy]}

    source, _ = _setup(session)
    job = enqueue_notebook_relations(session, source.course_id)
    session.commit()
    _configure(monkeypatch, engine, MixedClient())
    assert jobs.claim_next_forest_job() == job.id
    jobs.process_forest_job(job.id)
    session.expire_all()
    assert session.get(ForestJob, job.id).status == "completed"
    assert list(session.scalars(select(NotebookRelation.relation_type))) == (
        ["application"] if keep_real_link else []
    )


@pytest.mark.parametrize("mode", ["missing_model", "invented_key", "body_changed", "invalid_importance"])
def test_invalid_automatic_links_never_commit(session, engine, monkeypatch, mode):
    source, _target = _setup(session)
    task = enqueue_notebook_relations(session, source.course_id)
    session.commit()

    class InvalidClient(Client):
        configured = mode != "missing_model"

        def complete_json(self, *args, **kwargs):
            result = super().complete_json(*args, **kwargs)
            if mode == "invented_key":
                result["relations"].append({**result["relations"][0], "target_key": "not-in-input"})
            elif mode == "invalid_importance":
                result["relations"][0]["importance"] = 6
            else:
                write_document(session, source, _document("用户已经修改了此处正文"), expected_revision=1)
                session.commit()
            return result

    _configure(monkeypatch, engine, InvalidClient())
    assert jobs.claim_next_forest_job() == task.id
    jobs.process_forest_job(task.id)
    session.expire_all()
    assert session.get(ForestJob, task.id).status == "failed"
    assert session.scalar(select(NotebookRelation)) is None


def test_relation_job_requires_live_body_in_two_courses(session):
    book = make_notebook(session, make_course(session))
    write_document(session, book, _document("只有一门课程的正文"), expected_revision=0)
    assert enqueue_notebook_relations(session, book.course_id) is None


def test_relation_generation_uses_only_owner_notebooks(session, engine, monkeypatch):
    source, target = _setup(session)
    foreign_course = make_course(session, "Other tenant", owner_id="forest-other")
    foreign = make_notebook(session, foreign_course, "Foreign private notebook")
    write_document(session, foreign, _document("Foreign private source text"), expected_revision=0)
    job = enqueue_notebook_relations(session, source.course_id)
    snapshot = json.loads(job.source_snapshot_json)
    assert {row["notebook_id"] for row in snapshot["targets"]} == {target.id}
    session.commit()

    class TenantClient(Client):
        def complete_json(self, messages, **kwargs):
            assert "Foreign private" not in messages[1]["content"]
            return super().complete_json(messages, **kwargs)

    _configure(monkeypatch, engine, TenantClient())
    assert jobs.claim_next_forest_job() == job.id
    jobs.process_forest_job(job.id)
    assert [(row.source_notebook_id, row.target_notebook_id)
            for row in session.scalars(select(NotebookRelation))] == [(source.id, target.id)]


def test_relation_worker_rejects_owner_change_before_dispatch(session, engine, monkeypatch):
    source, target = _setup(session)
    foreign = make_course(session, "Other tenant", owner_id="forest-other")
    job = enqueue_notebook_relations(session, source.course_id)
    target.owner_id = foreign.owner_id
    session.commit()

    class UnexpectedClient(Client):
        def complete_json(self, messages, **kwargs):
            pytest.fail("cross-tenant snapshot reached provider dispatch")

    _configure(monkeypatch, engine, UnexpectedClient())
    assert jobs.claim_next_forest_job() == job.id
    jobs.process_forest_job(job.id)
    session.refresh(job)
    assert job.status == "failed"
    assert session.scalar(select(NotebookRelation)) is None


def test_relation_worker_rechecks_owner_before_commit(session, engine, monkeypatch):
    source, target = _setup(session)
    foreign = make_course(session, "Other tenant", owner_id="forest-other")
    job = enqueue_notebook_relations(session, source.course_id)
    session.commit()

    class OwnershipChanges(Client):
        def complete_json(self, messages, **kwargs):
            result = super().complete_json(messages, **kwargs)
            target.owner_id = foreign.owner_id
            session.commit()
            return result

    _configure(monkeypatch, engine, OwnershipChanges())
    assert jobs.claim_next_forest_job() == job.id
    jobs.process_forest_job(job.id)
    session.refresh(job)
    assert job.status == "failed"
    assert session.scalar(select(NotebookRelation)) is None


def test_anonymous_document_save_does_not_enqueue_paid_relations(session):
    from app.core.identity import _CURRENT_PRINCIPAL, Principal
    from app.db.identity_models import UserPrincipal

    courses = [make_course(session, name, owner_id="anonymous-forest") for name in ("First", "Second")]
    first, second = [make_notebook(session, course) for course in courses]
    session.get(UserPrincipal, "anonymous-forest").kind = "anonymous"
    write_document(session, first, _document("first course contents"), expected_revision=0)
    session.commit()
    token = _CURRENT_PRINCIPAL.set(Principal("anonymous-forest", "anonymous"))
    try:
        write_document(session, second, _document("second course contents"), expected_revision=0, refresh_relations=True)
        session.commit()
    finally:
        _CURRENT_PRINCIPAL.reset(token)
    assert second.document_revision == 1
    assert session.scalar(select(ForestJob)) is None


def test_old_claim_cannot_execute_replacement_attempt(session, engine, monkeypatch):
    source, _ = _setup(session)
    job = enqueue_notebook_relations(session, source.course_id)
    session.commit()
    _configure(monkeypatch, engine, Client())
    old_claim = jobs.claim_next_forest_job()
    session.refresh(job)
    job.status, job.lease_token = "pending", None
    session.commit()
    new_claim = jobs.claim_next_forest_job()
    assert old_claim == new_claim == job.id

    jobs.process_forest_job(old_claim)
    session.refresh(job)
    assert job.status == "processing"
    assert session.scalar(select(NotebookRelation)) is None

    jobs.process_forest_job(new_claim)
    session.refresh(job)
    assert job.status == "completed"


@pytest.mark.parametrize("changed", [False, True])
def test_existing_links_are_rated_without_rewriting_evidence(session, engine, monkeypatch, changed):
    from app.forest.service import relation_anchor_fingerprint
    from app.services.forest_imports import rate_forest_relations
    from app.services.forest_reads import get_relations

    source, target = _setup(session)
    third = make_notebook(session, make_course(session, "另一门课"))
    link = NotebookRelation(source_notebook_id=target.id, target_notebook_id=source.id,
                            target_block_id="h-1", target_fingerprint=relation_anchor_fingerprint(source, "h-1"),
                            relation_type="related", description="两端都用导数描述局部变化。")
    outside = NotebookRelation(source_notebook_id=third.id, target_notebook_id=source.id,
                               relation_type="related", description="另一门课的关联")
    session.add_all([link, outside])
    session.commit()
    task = rate_forest_relations(session, source.course_id, target.course_id)
    assert task.id == rate_forest_relations(session, target.course_id, source.course_id).id

    class Rater:
        configured = True
        last_finish_reason = "stop"
        last_usage = None

        def complete_json(self, messages, **kwargs):
            payload = json.loads(messages[1]["content"])
            assert list(payload) == ["r0"]
            assert payload["r0"]["reason"] == "两端都用导数描述局部变化。"
            if changed:
                write_document(session, source, _document("用户已经修改了关联小节"), expected_revision=1)
                session.commit()
            return {"ratings": {"r0": 5}}

    _configure(monkeypatch, engine, Rater())
    assert jobs.claim_next_forest_job() == task.id
    jobs.process_forest_job(task.id)
    session.expire_all()
    assert task.status == "completed"
    assert link.description == "两端都用导数描述局部变化。"
    assert link.origin == "manual"
    assert outside.importance is None
    rows = {row["id"]: row for row in get_relations(session)}
    assert rows[link.id]["importance"] == (None if changed else 5)


@pytest.mark.parametrize("external_notebook", [True, False])
def test_file_generation_enqueues_relations_only_with_two_courses(session, engine, monkeypatch, external_notebook):
    from app.api.v1.generation import create_generation_job
    from app.schemas.generation import NotebookGenerationCreate
    from app.workers import notebook_generation_worker
    from tests.notebook_fixtures import make_asset, persist_ir

    if external_notebook:
        source, _target = _setup(session)
    else:
        source = make_notebook(session, make_course(session))
    asset = make_asset(session, source)
    persist_ir(session, source, asset)
    created = create_generation_job(source.id, NotebookGenerationCreate(asset_ids=[asset.id]),
                                    "auto-relations", session)
    monkeypatch.setattr(notebook_generation_worker, "SessionLocal", make_sessionmaker(engine))
    assert notebook_generation_worker.claim_next_generation_job() == created["id"]
    notebook_generation_worker.process_generation_job(created["id"])
    session.expire_all()
    generated = session.get(NotebookGenerationJob, created["id"])
    assert generated.status == "completed"
    if not external_notebook:
        assert generated.relation_job_id is None
        assert session.scalar(select(ForestJob)) is None
        return
    assert generated.relation_job_id
    task = session.get(ForestJob, generated.relation_job_id)
    assert task.kind == "notebook_relations"
    assert task.status == "pending"
    assert task.course_id == source.course_id
    snapshot = json.loads(task.source_snapshot_json)
    assert {row["notebook_id"] for row in snapshot["sources"]} == {source.id}
    assert any(row["block_id"] != "h-1" for row in snapshot["sources"])
    notebook_generation_worker.process_generation_job(created["id"])
    assert list(session.scalars(select(ForestJob.id))) == [task.id]


def test_automatic_forest_failure_and_retry_are_independent_and_attributed(session, engine, monkeypatch):
    from dataclasses import replace

    import httpx

    from app.ai.deepseek import DeepSeekClient
    from app.api.v1.forest_imports import retry_forest_job
    from app.api.v1.generation import create_generation_job
    from app.core.config import settings
    from app.schemas.generation import NotebookGenerationCreate
    from app.services import processing_budget
    from app.workers import notebook_generation_worker
    from tests.notebook_fixtures import make_asset, persist_ir

    source, _target = _setup(session)
    asset = make_asset(session, source)
    persist_ir(session, source, asset)
    monkeypatch.setenv("NOTEBOOK_ENABLE_COST_ESTIMATES", "true")
    created = create_generation_job(source.id, NotebookGenerationCreate(asset_ids=[asset.id]),
                                    "auto-relations-retry", session)
    client = DeepSeekClient(replace(settings, deepseek_api_key="fixture"))
    _configure(monkeypatch, engine, client)
    monkeypatch.setattr(notebook_generation_worker, "SessionLocal", make_sessionmaker(engine))
    monkeypatch.setattr(processing_budget, "SessionLocal", make_sessionmaker(engine))
    assert notebook_generation_worker.claim_next_generation_job() == created["id"]
    notebook_generation_worker.process_generation_job(created["id"])
    session.expire_all()
    revision = source.document_revision
    generation = session.get(NotebookGenerationJob, created["id"])
    forest_id = generation.relation_job_id
    assert forest_id

    def truncated(_method, url, *, json, **kwargs):
        return contextlib.nullcontext(httpx.Response(200, request=httpx.Request("POST", url), json={
            "choices": [{"finish_reason": "length", "message": {"content": '{"relations":['}}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 200},
        }))

    monkeypatch.setattr(httpx, "stream", truncated)
    assert jobs.claim_next_forest_job() == forest_id
    jobs.process_forest_job(forest_id)
    session.expire_all()
    assert session.get(ForestJob, forest_id).status == "failed"
    assert generation.status == "completed"
    assert source.document_revision == revision
    assert session.scalar(select(NotebookRelation)) is None
    usage = session.scalar(select(ProviderUsageReservation))
    assert (usage.notebook_id, usage.asset_id, usage.job_id, usage.stage) == (source.id, asset.id, forest_id, "relations")

    def finished(_method, url, *, json, **kwargs):
        assert json["thinking"] == {"type": "disabled"}
        message = '{"relations":[{"source_key":"s0","target_key":"t0","relation_type":"application",'
        message += '"reason":"s0 中的导数可用于 t0 的梯度下降。","importance":4}]}'
        return contextlib.nullcontext(httpx.Response(200, request=httpx.Request("POST", url), json={
            "choices": [{"finish_reason": "stop", "message": {"content": message}}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 40},
        }))

    monkeypatch.setattr(httpx, "stream", finished)
    retry_forest_job(forest_id, session)
    assert jobs.claim_next_forest_job() == forest_id
    jobs.process_forest_job(forest_id)
    session.expire_all()
    assert session.get(ForestJob, forest_id).status == "completed"
    assert generation.status == "completed" and source.document_revision == revision
    reason = session.scalar(select(NotebookRelation)).description
    assert "导数" in reason and "梯度下降" in reason
    assert "s0" not in reason and "t0" not in reason


def test_relation_candidates_keep_coverage_across_target_notebooks(session):
    source, target = _setup(session)
    large_document = {"type": "doc", "content": []}
    for index in range(32):
        nodes = _document("导数与优化讨论梯度下降。 ")["content"]
        for node in nodes:
            node["attrs"]["blockId"] += f"-{index}"
        large_document["content"].extend(nodes)
    write_document(session, target, large_document, expected_revision=1)
    smaller = make_notebook(session, make_course(session, "数值方法"), "数值方法笔记")
    smaller_document = _document("梯度下降用导数判断迭代方向。")
    smaller_document["content"][0]["content"][0]["text"] = "一阶方法"
    write_document(session, smaller, smaller_document, expected_revision=0)

    task = enqueue_notebook_relations(session, source.course_id)
    targets = json.loads(task.source_snapshot_json)["targets"]
    assert {row["notebook_id"] for row in targets} == {target.id, smaller.id}
    assert len(targets) <= 24


@pytest.mark.parametrize("origin", ["manual", "ai"])
def test_related_links_are_not_duplicated_in_the_reverse_direction(session, engine, monkeypatch, origin):
    from app.forest.service import relation_anchor_fingerprint

    source, target = _setup(session)
    first = NotebookRelation(
        source_notebook_id=target.id, target_notebook_id=source.id,
        source_block_id="h-1", target_block_id="h-1", relation_type="related", origin=origin,
        source_fingerprint=relation_anchor_fingerprint(target, "h-1"),
        target_fingerprint=relation_anchor_fingerprint(source, "h-1"), description="原有依据",
    )
    session.add(first)
    task = enqueue_notebook_relations(session, source.course_id)
    session.commit()

    class RelatedClient(Client):
        def complete_json(self, *args, **kwargs):
            result = super().complete_json(*args, **kwargs)
            result["relations"][0]["relation_type"] = "related"
            return result

    _configure(monkeypatch, engine, RelatedClient())
    assert jobs.claim_next_forest_job() == task.id
    jobs.process_forest_job(task.id)
    session.expire_all()
    assert task.status == "completed"
    assert list(session.scalars(select(NotebookRelation.id))) == [first.id]
    assert first.description == "原有依据"


def test_retry_commits_pending_state_and_keeps_attempt_identity(session, engine):
    from sqlalchemy.orm import Session

    from app.api.v1.forest_imports import retry_forest_job

    source, _target = _setup(session)
    task = enqueue_notebook_relations(session, source.course_id)
    task.status = "failed"
    task.attempt_count = 2
    session.commit()
    retry_forest_job(task.id, session)
    with Session(engine) as independent:
        persisted = independent.get(ForestJob, task.id)
        assert persisted.status == "pending"
        assert persisted.attempt_count == 2


def test_deleted_automatic_relation_is_not_recreated(session, engine, monkeypatch):
    from app.api.v1.notebook import delete_notebook_relation
    source, target = _setup(session)
    first = enqueue_notebook_relations(session, source.course_id)
    session.commit()
    _configure(monkeypatch, engine, Client())
    jobs.claim_next_forest_job()
    jobs.process_forest_job(first.id)
    session.expire_all()
    relation = session.scalar(select(NotebookRelation))
    delete_notebook_relation(source.id, relation.id, session)
    write_document(session, target, _document('更新后正文仍然讨论导数与梯度下降。'), expected_revision=1)
    session.commit()
    next_job = enqueue_notebook_relations(session, source.course_id)
    session.commit()
    jobs.claim_next_forest_job()
    jobs.process_forest_job(next_job.id)
    session.expire_all()
    assert session.scalar(select(NotebookRelation)) is None
