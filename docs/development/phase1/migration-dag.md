# 第一阶段 · 迁移 DAG 与方言风险

> 由 `scripts/qa/phase1_baseline.py` 解析 `apps/backend/migrations/versions/*.py` 生成。

## 统计

- revision 数：**38**
- head 数：**1**
- 根 revision 数：**1**
- merge revision 数：**4**
- 含 SQLite 专有构造（`sqlite_where`/`PRAGMA`/`sqlite_master`）的 revision：**4**
- 使用 `batch_alter_table`（Alembic 通用助手，非专有）的 revision：**11**
- 孤儿字节码（有 .pyc 无 .py）：**1**

## 孤儿字节码

- `apps/backend/migrations/versions/__pycache__/c6f0b4a2e913_cloud_ownership.cpython-314.pyc`

这些 .pyc 没有对应源码，不在任何 Git 引用中；`alembic.ini` 的 `sourceless` 未开启时惰性失效。
但它们证明「加 owner 列」曾以未完成形态存在过，不应被误当现有能力。

## revision 明细

| 文件 | revision | down_revision | SQLite 专有构造 | batch_alter |
| --- | --- | --- | --- | --- |
| `964d70a06320_initial_schema.py` | `964d70a06320` | —（根） | — | 否 |
| `9a4b7c2d1e60_notebook_generation_input_tracking.py` | `9a4b7c2d1e60` | c8f4a2d91b70 | — | 是 |
| `a06cd2d44ded_phase_one_safety_and_jobs.py` | `a06cd2d44ded` | 964d70a06320 | sqlite_where | 否 |
| `a0f9e62cc183_notebook_relation_importance.py` | `a0f9e62cc183` | b6e1a9d420fc | — | 否 |
| `a14c6e82d903_notebook_cover_and_soft_delete.py` | `a14c6e82d903` | f82c4a1d9e60 | — | 否 |
| `a41d9c7e2b60_message_evidence_source_snapshot.py` | `a41d9c7e2b60` | d8e3f0b15c27 | — | 否 |
| `a4c8e1d2f609_notebook_relations.py` | `a4c8e1d2f609` | f82c4a1d9e60, b29f17c5a640 | — | 否 |
| `a5e3c8d1f209_dual_processing_routes.py` | `a5e3c8d1f209` | d9e4a7b21c60 | — | 否 |
| `a7c4d2e91b60_notebook_web_sources.py` | `a7c4d2e91b60` | f2b7d9a1406c | — | 是 |
| `a81c6e204f35_course_notebook.py` | `a81c6e204f35` | f7b9c2d6e401 | — | 是 |
| `a93f1c7d6e42_notebook_document.py` | `a93f1c7d6e42` | f82c4a1d9e60 | — | 否 |
| `b29f17c5a640_merge_notebook_cover_heads.py` | `b29f17c5a640` | a14c6e82d903, f7a5c2d901be | — | 否 |
| `b3f1c7d92a10_document_processing.py` | `b3f1c7d92a10` | 9a4b7c2d1e60 | sqlite_where | 是 |
| `b6e1a9d420fc_file_processing_budgets.py` | `b6e1a9d420fc` | a7c4d2e91b60 | — | 否 |
| `b7c2e1f5a901_phase_two_parse_evidence.py` | `b7c2e1f5a901` | a06cd2d44ded | — | 否 |
| `b7c2e5a910df_notebook_owns_materials.py` | `b7c2e5a910df` | a4c8e1d2f609 | — | 是 |
| `b7e4c2a19f63_unbound_notebooks.py` | `b7e4c2a19f63` | a93f1c7d6e42 | — | 否 |
| `b93a1c7e5d20_notebook_history_attachments.py` | `b93a1c7e5d20` | d0a6f3c9b812 | — | 否 |
| `c31e7a4b2d9f_active_parse_pages.py` | `c31e7a4b2d9f` | b7c2e1f5a901 | — | 否 |
| `c4b8e2f7a910_quiz_attempt_request_key.py` | `c4b8e2f7a910` | e29a10c7f501 | — | 否 |
| `c5a7b2e91f34_conversation_scope.py` | `c5a7b2e91f34` | f82c4a1d9e60 | — | 是 |
| `c7d2e9a04b16_notebook_source_fingerprints.py` | `c7d2e9a04b16` | b3f1c7d92a10 | — | 是 |
| `c8f4a2d91b70_notebook_assets_and_generation.py` | `c8f4a2d91b70` | b7c2e5a910df | sqlite_where | 是 |
| `c9e21f4a7b30_user_principals.py` | `c9e21f4a7b30` | a0f9e62cc183 | — | 否 |
| `d0a6f3c9b812_merge_course_and_agent_heads.py` | `d0a6f3c9b812` | b7e4c2a19f63, c5a7b2e91f34 | — | 否 |
| `d51e8f0a2b63_knowledge_forest.py` | `d51e8f0a2b63` | a81c6e204f35 | — | 否 |
| `d5b8a1c3f720_owner_columns.py` | `d5b8a1c3f720` | c9e21f4a7b30 | — | 否 |
| `d8e3f0b15c27_notebook_relation_anchors.py` | `d8e3f0b15c27` | c7d2e9a04b16 | — | 是 |
| `d9e4a7b21c60_document_ir_persistence_contract.py` | `d9e4a7b21c60` | a41d9c7e2b60 | — | 是 |
| `e29a10c7f501_agent_learning_artifacts.py` | `e29a10c7f501` | d9e4a7b21c60 | — | 否 |
| `e42af81c6d90_phase_three_four.py` | `e42af81c6d90` | c31e7a4b2d9f | — | 否 |
| `e4c73a10d2f5_unbound_notebook_documents.py` | `e4c73a10d2f5` | b93a1c7e5d20 | — | 否 |
| `e61a9b3c4d82_multi_notebook.py` | `e61a9b3c4d82` | d51e8f0a2b63 | sqlite_where | 否 |
| `f1a7c9d3e620_merge_processing_and_agent_heads.py` | `f1a7c9d3e620` | a5e3c8d1f209, c4b8e2f7a910 | — | 否 |
| `f2b7d9a1406c_notebook_scoped_conversations.py` | `f2b7d9a1406c` | f1a7c9d3e620 | — | 是 |
| `f7a5c2d901be_unify_unbound_notebooks.py` | `f7a5c2d901be` | e4c73a10d2f5 | — | 否 |
| `f7b9c2d6e401_provider_call_audit.py` | `f7b9c2d6e401` | e42af81c6d90 | — | 否 |
| `f82c4a1d9e60_automatic_relations.py` | `f82c4a1d9e60` | e61a9b3c4d82 | — | 否 |

## 结论

- 全部 36 个 revision 均按 SQLite 方言编写，`migrations/env.py` 依赖应用 engine（而非 `sqlalchemy.url`）
  且拒绝 offline；直接 `alembic upgrade head` 到 PostgreSQL 不可行。
- 按规划 7 节，PG baseline 必须是可复审的 Alembic revision，不得用 `create_all()+stamp`。
