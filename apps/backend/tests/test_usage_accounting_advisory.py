"""Optional cost metadata must not reject an otherwise valid model response."""
from __future__ import annotations

import contextlib
import json

import pytest
from sqlalchemy import select

from app.db.models import FileProcessingBudget, ProviderUsageReservation
from app.services import processing_budget as budget
from tests.test_file_budget_end_to_end import _client, _run_stage

pytest_plugins = ['tests.test_processing_budget']


@pytest.mark.parametrize('setting,value', [
    ('DEEPSEEK_PRICE_VERSION', ''),
    ('DEEPSEEK_INPUT_COST_PER_MILLION', ''),
    ('NOTEBOOK_BUDGET_FX_RATE_AS_OF', '2000-01-01'),
])
def test_unknown_prices_or_old_fx_do_not_block_valid_content(ledger, monkeypatch, setting, value):
    client, calls = _client(monkeypatch)
    monkeypatch.setenv(setting, value)
    assert _run_stage('compose', client) == 'ok'
    assert _run_stage('compose', client) == 'ok'
    assert len(calls) == 2
    with budget.SessionLocal() as db:
        records = list(db.scalars(select(ProviderUsageReservation)))
    assert len(records) == 2
    assert all(row.charged_fen is None for row in records)
    assert all(json.loads(row.provider_usage_json)['completion_tokens'] == 10 for row in records)


def test_missing_usage_keeps_valid_output_and_allows_later_requests(ledger, monkeypatch):
    client, calls = _client(monkeypatch)
    original = calls

    class Response:
        def raise_for_status(self):
            pass

        def iter_bytes(self):
            yield json.dumps({
                'choices': [{'finish_reason': 'stop', 'message': {'content': 'Useful text'}}],
            }).encode()

    def post(*_a, **kwargs):
        original.append(kwargs)
        return contextlib.nullcontext(Response())

    monkeypatch.setattr('httpx.stream', post)
    assert _run_stage('compose', client) == 'Useful text'
    assert _run_stage('compose', client) == 'Useful text'
    assert len(calls) == 2
    with budget.SessionLocal() as db:
        record = db.get(FileProcessingBudget, 'asset-a')
        assert record.status == 'uncertain'
    assert budget.budget_read('asset-a')['reservations'][0]['state'] == 'uncertain'


def test_image_cost_uses_reported_tokens_not_a_reservation_bound(ledger, monkeypatch):
    monkeypatch.setenv('NOTEBOOK_VISION_MAX_IMAGE_TOKENS', '100000')
    monkeypatch.setenv('NOTEBOOK_BUDGET_FX_BUFFER_PERCENT', '25')
    with budget.processing_budget_scope(asset_ids=['asset-a'], notebook_id='book-1', stage='read', kind='vision'):
        held = budget.active_budget_guard().before_request(provider='fake', model='text-test',
            messages=[{'role': 'user', 'content': [{'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,eA=='}}]}],
            max_tokens=100)
        budget.active_budget_guard().after_response(held, {'prompt_tokens': 100, 'completion_tokens': 10})
    state = budget.budget_read('asset-a')
    assert state['settled_fen'] == 11
    assert state['settled_fen'] < held['reserved_fen']


def test_partial_usage_is_preserved_with_unknown_cost(ledger):
    from tests.test_processing_budget import reserve

    held = reserve(['asset-a'], max_tokens=100)
    budget._settle(held, {'prompt_tokens': 55})
    with ledger() as db:
        record = db.scalar(select(ProviderUsageReservation))
        usage = json.loads(record.provider_usage_json)
        assert usage['prompt_tokens'] == 55
        assert usage['uncertainty'] == 'usage_missing'
        assert record.charged_fen is None


def test_parallel_settlement_preserves_both_calls_and_totals(ledger, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from sqlalchemy.orm import Session, sessionmaker

    from tests.test_processing_budget import reserve

    held = [reserve(['asset-a'], max_tokens=100) for _ in range(2)]
    barrier = Barrier(2)

    class CoordinatedSession(Session):
        def execute(self, statement, *args, **kwargs):
            if getattr(statement, 'is_update', False):
                self.info['wrote'] = True
            return super().execute(statement, *args, **kwargs)

        def get(self, entity, ident, *args, **kwargs):
            result = super().get(entity, ident, *args, **kwargs)
            if entity is FileProcessingBudget and not self.info.get('wrote'):
                barrier.wait(timeout=5)
            return result

    monkeypatch.setattr(budget, 'SessionLocal', sessionmaker(bind=ledger.kw['bind'], class_=CoordinatedSession))
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda reservation: budget._settle(reservation, {'prompt_tokens': 10, 'completion_tokens': 10}), held))
    with ledger() as db:
        row = db.get(FileProcessingBudget, 'asset-a')
        records = list(db.scalars(select(ProviderUsageReservation)))
        assert row.settled_fen == 4
        assert row.reserved_fen == 0
        assert all(record.state == 'settled' for record in records)
