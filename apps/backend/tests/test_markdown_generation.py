"""Runtime Markdown composition, including retries of legacy JSON jobs."""
from __future__ import annotations

import json
from dataclasses import asdict

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.ai.deepseek import DeepSeekError
from app.db.database import Base
from app.db.models import Notebook, NotebookBlockSource, NotebookGenerationJob, ProcessingStep
from app.document_processing.checkpoints import fingerprint, put_step
from app.generation.composer import Composition, CompositionError, compose
from app.generation.planner import build_plan
from app.notes.document import load_document, validate_document
from app.workers import notebook_generation_worker as worker
from tests.test_generation_pipeline import _create_job, _setup


@pytest.fixture()
def file_db(tmp_path):
    engine = create_engine(f"sqlite:///{(tmp_path / 'markdown.db').as_posix()}")
    Base.metadata.create_all(engine)
    yield engine
    engine.dispose()


@pytest.fixture()
def db(file_db):
    with Session(file_db, autoflush=False, expire_on_commit=False) as session:
        yield session


class TextClient:
    configured = True
    last_finish_reason = 'stop'

    def __init__(self, text='## 讲解\n\n定义含有 "引号" 与 \\frac{1}{2。\n\n- 一个例子'):
        self.text = text
        self.calls = []

    def complete(self, messages, **kwargs):
        assert kwargs.get('json_mode', False) is False
        self.calls.append((messages, kwargs))
        return self.text

    def complete_json(self, *args, **kwargs):
        pytest.fail('runtime generation must not request JSON')


def _client(monkeypatch, client):
    monkeypatch.setattr('app.generation.composer.DeepSeekClient', lambda: client)
    monkeypatch.setattr('app.document_processing.config.provider_client', lambda _: client)


def _prepare(db, *, route='standard', sections=None):
    _, book, asset = _setup(db, sections=sections)
    created = _create_job(db, book, asset)
    job = db.get(NotebookGenerationJob, created['id'])
    job.generator = 'deepseek'
    snapshot = json.loads(job.input_snapshot_json)
    snapshot['processing_route'] = route
    snapshot['generator'] = 'deepseek'
    snapshot['provider'] = {'reading_mode': 'hybrid'}
    job.input_snapshot_json = json.dumps(snapshot, ensure_ascii=False)
    db.commit()
    return book, job, snapshot


@pytest.mark.parametrize('route', ['standard', 'llm'])
def test_runtime_generates_markdown_with_local_plan_and_batch_provenance(
    db, file_db, monkeypatch, route,
):
    book, job, _ = _prepare(db, route=route)
    client = TextClient('## 讲解\n\n含 "引号" 的普通正文。数学写法 $\\frac{1}{2$ 也应保留。')
    _client(monkeypatch, client)
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    def forbidden(*args, **kwargs):
        pytest.fail('runtime must bypass JSON planning and semantic/math gates')
    monkeypatch.setattr('app.generation.llm_planner.build_llm_plan', forbidden)
    monkeypatch.setattr(worker, 'inspect_generated_math', forbidden)
    monkeypatch.setattr('app.generation.resume.inspect_generated_math', forbidden)
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    saved_job = db.get(NotebookGenerationJob, job.id)
    assert saved_job.status == 'completed', saved_job.error_message
    saved = db.get(Notebook, book.id)
    assert saved.document_revision == 1
    content = validate_document(load_document(saved.document_json).content)
    assert '引号' in json.dumps(content, ensure_ascii=False)
    assert len(client.calls) == 1
    plan = json.loads(saved_job.knowledge_plan_json)
    source_ids = {block_id for unit in plan['units'] for block_id in unit['block_ids']}
    assert all(set(ids) == source_ids for ids in json.loads(saved_job.source_map_json).values())
    assert saved_job.generator_version == 'markdown-batch-v1'
    rows = list(db.scalars(select(NotebookBlockSource)))
    assert rows and all(row.confidence is None for row in rows)
    cached = list(db.scalars(select(ProcessingStep).where(ProcessingStep.stage == 'compose')))
    assert any('batch' in json.loads(row.result_json)['warnings'][0] for row in cached)


@pytest.mark.parametrize('user_edited', [False, True])
def test_runtime_retry_preserves_two_legacy_validated_checkpoints(db, file_db, monkeypatch, user_edited):
    book, job, snapshot = _prepare(db, route='llm', sections=[
        ('一', ['第一节资料。' * 100]), ('二', ['第二节资料。' * 100]),
        ('三', ['第三节资料。' * 100]),
    ])
    plan = build_plan(snapshot)
    plan['batches'] = [[unit['unit_id']] for unit in plan['units']]
    assert len(plan['batches']) >= 3
    job.knowledge_plan_json = json.dumps(plan, ensure_ascii=False)
    original_snapshot = job.input_snapshot_json
    original_plan = job.knowledge_plan_json
    job.status = 'failed'
    job.error_code = 'model_failed'
    job.error_message = '教学草稿 JSON 修复后仍无效 expected_comma finish_reason=stop'
    db.commit()
    for index, batch in enumerate(plan['batches'][:2]):
        block_id = f'old-paid-{index}'
        unit = next(unit for unit in plan['units'] if unit['unit_id'] == batch[0])
        result = Composition(nodes=[{'type': 'paragraph', 'attrs': {'blockId': block_id},
            'content': [{'type': 'text', 'text': f'已付费成功的旧正文 {index}'}]}],
            source_map={block_id: unit['block_ids']}, generator='deepseek', generator_version='4')
        identity = fingerprint([snapshot, plan, batch, 'deepseek', 'composition-v2-draft-v1'])
        put_step(db, job.id, 'compose', fingerprint(batch), identity, asdict(result))
    if user_edited:
        from app.notes.store import write_document
        write_document(db, book, {'type': 'doc', 'content': [{'type': 'paragraph',
            'attrs': {'blockId': 'user-edit'},
            'content': [{'type': 'text', 'text': '用户重试前的新内容'}]}]},
            expected_revision=0, origin='autosave')
        db.commit()
    from app.api.v1.generation import retry_generation_job
    retry_generation_job(book.id, job.id, db)
    client = TextClient('## 新批次\n\n继续讲解。')
    _client(monkeypatch, client)
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    saved_job = db.get(NotebookGenerationJob, job.id)
    assert saved_job.status == 'completed', saved_job.error_message
    assert saved_job.input_snapshot_json == original_snapshot
    assert saved_job.knowledge_plan_json == original_plan
    assert len(client.calls) == len(plan['batches']) - 2
    body = db.get(Notebook, book.id).document_json
    assert '已付费成功的旧正文 0' in body and '已付费成功的旧正文 1' in body


@pytest.mark.parametrize('text', [
    '$' + 'x' * 2100 + '$',
    'x' * 21000,
])
def test_unsupported_markdown_is_preserved_as_safe_literal_text(db, monkeypatch, text):
    _, _, snapshot = _prepare(db)
    plan = build_plan(snapshot)
    _client(monkeypatch, TextClient(text))
    result = compose(snapshot, plan, plan['batches'][0], generator='deepseek')
    document = validate_document({'type': 'doc', 'content': result.nodes})
    rendered = ''.join(child.get('text', '') for node in document['content']
                       for child in node.get('content', []))
    assert rendered == text
    assert set(result.source_map) == {node['attrs']['blockId'] for node in document['content']}


def test_markdown_divider_and_unsupported_markup_do_not_flatten_surrounding_notes():
    from app.generation.markdown import safe_markdown_nodes

    nodes = safe_markdown_nodes(
        '1. 设 \\(B\\) 为方阵。\n'
        '2. 计算特征方程。\n'
        '   \\[\n   \\det(B-\\mu I)=0\n   \\]\n\n'
        '---\n\n### 例题\n\n'
        '函数满足 $x<y$。\n\n'
        '\\[B=\\begin{bmatrix}\n\n    1 & 2 \\\\\n0 & 3\n\\end{bmatrix}\\]\n\n'
        '![资料图](https://example.test/image.png)\n\n<details>保留 HTML 原文</details>\n\n'
        '**解：**\n\n- 下一条结论'
    )
    assert [node['type'] for node in nodes] == [
        'orderedList', 'blockMath', 'heading', 'paragraph', 'blockMath',
        'paragraph', 'paragraph', 'paragraph', 'bulletList',
    ]
    first_item = nodes[0]['content'][0]['content'][0]['content']
    assert first_item[1] == {'type': 'inlineMath', 'attrs': {'latex': 'B'}}
    assert nodes[1]['attrs']['latex'] == r'\det(B-\mu I)=0'
    assert nodes[3]['content'][1] == {'type': 'inlineMath', 'attrs': {'latex': 'x<y'}}
    assert nodes[4]['attrs']['latex'].splitlines()[2].strip() == r'1 & 2 \\'
    assert nodes[5]['content'] == [{'type': 'text', 'text': '![资料图](https://example.test/image.png)'}]
    assert nodes[6]['content'] == [{'type': 'text', 'text': '<details>保留 HTML 原文</details>'}]
    assert nodes[7]['content'] == [{'type': 'text', 'text': '解：', 'marks': [{'type': 'bold'}]}]


@pytest.mark.parametrize('display_math', [
    '$$\n\\frac{1}{2}mv^2\n$$', '$$ \\frac{1}{2}mv^2 $$',
    '\\[\n\\frac{1}{2}mv^2\n\\]', '\\[ \\frac{1}{2}mv^2 \\]',
])
def test_generated_notebook_saves_renderable_equations_and_sources(db, file_db, monkeypatch, display_math):
    book, job, _ = _prepare(db, route='llm')
    _client(monkeypatch, TextClient(
        '## 动能\n\n质量为 **\\(m\\)**，速度为 $v$。\n'
        f'{display_math}\n\n- 保留说明。'
    ))
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()

    saved_job = db.get(NotebookGenerationJob, job.id)
    assert saved_job.status == 'completed', saved_job.error_message
    nodes = validate_document(load_document(db.get(Notebook, book.id).document_json).content)['content']
    assert [node['type'] for node in nodes] == ['heading', 'paragraph', 'blockMath', 'bulletList']
    assert [child['attrs']['latex'] for child in nodes[1]['content'] if child['type'] == 'inlineMath'] == ['m', 'v']
    assert nodes[2]['attrs']['latex'] == r'\frac{1}{2}mv^2'
    assert {row.block_id for row in db.scalars(select(NotebookBlockSource))} == {
        node['attrs']['blockId'] for node in nodes
    }


def test_markdown_math_keeps_unpaired_delimiters_and_fenced_code_literal():
    from app.generation.markdown import safe_markdown_nodes

    nodes = safe_markdown_nodes(
        '\\[\n缺少公式闭合符\n\n## 下一节\n\n'
        '代码示例：\n\n```text\n$$ \\frac{1}{2} $$\n---\n```'
    )
    assert [node['type'] for node in nodes[-3:]] == ['heading', 'paragraph', 'codeBlock']
    assert nodes[0]['content'][0]['text'] == r'\['
    assert nodes[-1]['content'][0]['text'] == '$$ \\frac{1}{2} $$\n---'


@pytest.mark.parametrize('reason,text,expected', [
    ('length', '看似完整但实际截断', 'model_output_limit'),
    ('stop', '   ', 'empty_generation'),
])
def test_true_empty_and_truncated_outputs_are_not_saved(db, monkeypatch, reason, text, expected):
    _, _, snapshot = _prepare(db)
    plan = build_plan(snapshot)
    # A single indivisible block cannot be retried with smaller batches.
    unit = plan['units'][0]
    unit['block_ids'] = unit['block_ids'][:1]
    client = TextClient(text)
    client.last_finish_reason = reason
    _client(monkeypatch, client)
    with pytest.raises(CompositionError) as captured:
        compose(snapshot, plan, [unit['unit_id']], generator='deepseek')
    assert captured.value.code == expected


def test_provider_error_is_reported_without_json_repair(db, monkeypatch):
    _, _, snapshot = _prepare(db)
    plan = build_plan(snapshot)
    client = TextClient()
    def failed(*args, **kwargs):
        raise DeepSeekError('authentication failed', status_code=401)
    client.complete = failed
    _client(monkeypatch, client)
    with pytest.raises(CompositionError, match='authentication failed'):
        compose(snapshot, plan, plan['batches'][0], generator='deepseek')


def test_normal_markdown_completes_more_than_32_finite_input_batches(monkeypatch):
    from tests.test_generation_limits import _snapshot

    snapshot = _snapshot(blocks=33, text='来源资料。' * 400)
    plan = build_plan(snapshot)
    client = TextClient('本批次的简明讲解。')
    _client(monkeypatch, client)
    result = compose(snapshot, plan, [unit['unit_id'] for unit in plan['units']], generator='deepseek')
    assert len(client.calls) == 33
    assert len(result.nodes) == 33
    assert {source for refs in result.source_map.values() for source in refs} == {
        f'b{index}' for index in range(33)
    }


@pytest.mark.parametrize('text', ['    if x:\n        y = 1', '\tif x:\n\t\ty = 1'])
def test_indented_markdown_code_is_stored_with_exact_indentation(db, file_db, monkeypatch, text):
    book, job, _ = _prepare(db)
    _client(monkeypatch, TextClient(text))
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    saved_job = db.get(NotebookGenerationJob, job.id)
    assert saved_job.status == 'completed', saved_job.error_message
    nodes = load_document(db.get(Notebook, book.id).document_json).content['content']
    assert ''.join(child.get('text', '') for node in nodes for child in node.get('content', [])) == text


def test_indented_code_detection_keeps_existing_fenced_code_and_list_conversion():
    from app.generation.markdown import safe_markdown_nodes

    code = '    if x:\n        y = 1'
    fenced = safe_markdown_nodes(f'```python\n{code}\n```')
    assert fenced[0]['type'] == 'codeBlock'
    assert fenced[0]['content'][0]['text'] == code
    nested_list = safe_markdown_nodes('- Parent\n    - Child')
    assert nested_list[0]['type'] == 'bulletList'


def test_markdown_late_failure_is_atomic_and_retry_only_calls_missing_batch(db, file_db, monkeypatch):
    book, job, snapshot = _prepare(db, sections=[('甲', ['甲资料。' * 40]), ('乙', ['乙资料。' * 40])])
    plan = build_plan(snapshot)
    plan['batches'] = [[unit['unit_id']] for unit in plan['units']]
    assert len(plan['batches']) == 2
    job.knowledge_plan_json = json.dumps(plan, ensure_ascii=False)
    db.commit()
    client = TextClient('## 学习笔记\n\n有效正文。')
    original_complete = client.complete
    attempts = []
    def complete(*args, **kwargs):
        attempts.append(1)
        if len(attempts) == 2:
            raise DeepSeekError('synthetic disconnected', code='provider_transport')
        return original_complete(*args, **kwargs)
    client.complete = complete
    _client(monkeypatch, client)
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    assert db.get(NotebookGenerationJob, job.id).status == 'failed'
    assert db.get(Notebook, book.id).document_revision == 0
    assert db.scalar(select(NotebookBlockSource)) is None
    from app.api.v1.generation import retry_generation_job
    retry_generation_job(book.id, job.id, db)
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    assert db.get(NotebookGenerationJob, job.id).status == 'completed'
    assert len(attempts) == 3
    assert db.get(Notebook, book.id).document_revision == 1


def test_cancel_during_markdown_response_never_appends(db, file_db, monkeypatch):
    book, job, _ = _prepare(db)
    client = TextClient()
    def complete(*args, **kwargs):
        from app.api.v1.generation import cancel_generation_job
        cancel_generation_job(book.id, job.id, db)
        return '## 已返回的正文\n\n用户已取消，不能写入。'
    client.complete = complete
    _client(monkeypatch, client)
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    assert db.get(NotebookGenerationJob, job.id).status == 'cancelled'
    assert db.get(Notebook, book.id).document_revision == 0
    assert db.scalar(select(NotebookBlockSource)) is None


@pytest.mark.parametrize('overlap', ['all', 'separate_batch', 'mixed_batch'])
def test_retry_skips_runs_completed_by_an_intervening_job_without_discarding_checkpoints(
    db, file_db, monkeypatch, overlap,
):
    from app.api.v1.generation import create_generation_job, retry_generation_job
    from app.db.models import DocumentParseRun
    from app.schemas.generation import NotebookGenerationCreate
    from tests.notebook_fixtures import make_asset, persist_ir

    _, book, first_asset = _setup(db, sections=[
        ('X 一', ['X 来源资料。' * 30]), ('X 二', ['X 补充资料。' * 30]),
    ])
    asset_ids = [first_asset.id]
    second_asset = None
    if overlap != 'all':
        second_asset = make_asset(db, book, name='Y.pdf')
        persist_ir(db, book, second_asset, sections=[
            ('Y 一', ['Y 来源资料。' * 30]), ('Y 二', ['Y 补充资料。' * 30]),
        ])
        asset_ids.append(second_asset.id)
    created = create_generation_job(book.id, NotebookGenerationCreate(asset_ids=asset_ids),
                                    'retry-overlap-A', db)
    job = db.get(NotebookGenerationJob, created['id'])
    snapshot = json.loads(job.input_snapshot_json)
    snapshot['generator'] = 'deepseek'
    job.generator = 'deepseek'
    job.input_snapshot_json = json.dumps(snapshot, ensure_ascii=False)
    plan = build_plan(snapshot)
    first_units = [unit['unit_id'] for unit in plan['units'] if unit['source_asset_id'] == first_asset.id]
    second_units = [unit['unit_id'] for unit in plan['units'] if second_asset
                    and unit['source_asset_id'] == second_asset.id]
    if overlap == 'all':
        plan['batches'] = [[first_units[0]], first_units[1:]]
    elif overlap == 'separate_batch':
        plan['batches'] = [second_units, first_units]
    else:
        plan['batches'] = [[*first_units, second_units[0]], second_units[1:]]
    job.knowledge_plan_json = json.dumps(plan, ensure_ascii=False)
    original_snapshot, original_plan = job.input_snapshot_json, job.knowledge_plan_json
    db.commit()
    client = TextClient()
    attempted_materials = []
    should_fail = True
    def complete(messages, **kwargs):
        materials = json.loads(messages[1]['content'])['materials']
        attempted_materials.append(materials)
        if should_fail and len(attempted_materials) == 2:
            raise DeepSeekError('synthetic late failure', code='provider_transport')
        names = ','.join(sorted({material['source_name'] for material in materials}))
        return f'本次 A 的内容：{names}'
    client.complete = complete
    _client(monkeypatch, client)
    monkeypatch.setattr(worker, 'SessionLocal', sessionmaker(
        bind=file_db, autoflush=False, expire_on_commit=False))
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    assert db.get(NotebookGenerationJob, job.id).status == 'failed'
    assert db.get(Notebook, book.id).document_revision == 0
    checkpoint_before = list(db.scalars(select(ProcessingStep.fingerprint).where(
        ProcessingStep.scope == job.id, ProcessingStep.stage == 'compose')))
    assert len(checkpoint_before) == 1

    other = _create_job(db, book, first_asset, key='intervening-B')
    assert worker.claim_next_generation_job() == other['id']
    worker.process_generation_job(other['id'])
    db.expire_all()
    assert db.get(NotebookGenerationJob, other['id']).status == 'completed'
    after_other = db.get(Notebook, book.id).document_json
    assert db.get(Notebook, book.id).document_revision == 1
    should_fail = False
    retry_generation_job(book.id, job.id, db)
    assert worker.claim_next_generation_job() == job.id
    worker.process_generation_job(job.id)
    db.expire_all()
    saved_job = db.get(NotebookGenerationJob, job.id)
    assert saved_job.status == 'completed', saved_job.error_message
    assert saved_job.input_snapshot_json == original_snapshot
    assert saved_job.knowledge_plan_json == original_plan
    assert set(checkpoint_before) <= set(db.scalars(select(ProcessingStep.fingerprint).where(
        ProcessingStep.scope == job.id, ProcessingStep.stage == 'compose')))
    saved_book = db.get(Notebook, book.id)
    rows = list(db.scalars(select(NotebookBlockSource).where(
        NotebookBlockSource.generation_job_id == job.id)))
    if overlap == 'all':
        assert saved_book.document_revision == 1
        assert saved_book.document_json == after_other
        assert rows == []
        assert len(attempted_materials) == 2
    else:
        assert saved_book.document_revision == 2
        assert rows and all(db.get(DocumentParseRun, row.parse_run_id).asset_id == second_asset.id
                            for row in rows)
        if overlap == 'separate_batch':
            assert len(attempted_materials) == 2, 'The unaffected Y checkpoint must be reused'
        else:
            assert len(attempted_materials) == 4
            assert all(material['source_name'] == 'Y.pdf' for materials in attempted_materials[2:]
                       for material in materials), 'Mixed cached content must not replay consumed X'
