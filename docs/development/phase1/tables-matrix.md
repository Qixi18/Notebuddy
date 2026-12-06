# 第一阶段 · 表归属矩阵

> 由 `scripts/qa/phase1_baseline.py` 从 `Base.metadata` 生成，请勿手工编辑。

## 统计

- 表数：**61**（ORM 映射类 59）
- FK 列引用：**113**（ondelete 分布：CASCADE=83、NO ACTION=1、RESTRICT=4、SET NULL=25）
- 方言风险项（`sqlite_where` / 布尔 `server_default`）：**14**
- 无法通过 FK 到达 `courses` 的表：**5**
- 存在多条等长归属路径、需逐条裁决的表：**14**

## 矩阵

> 箭头含义：`A → B` 表示 A 持有指向 B 的外键。
> 「归属路径」是**图上的最短路径之一**；「候选路径数」>1 表示存在多条等长链，
> 单条路径不代表业务唯一归属，必须逐表裁决。

| 表 | ORM 类 | 列 | FK 出边 | FK 目标（ondelete） | 候选归属路径 | 跳数 | 候选路径数 | 删除策略 | 唯一约束 | 方言风险 |
| --- | --- | ---: | ---: | --- | --- | ---: | ---: | --- | ---: | --- |
| `asset_migration_issues` | AssetMigrationIssue | 7 | 0 | — | 不可达：无 FK 路径到 courses | -1 | 0 | 根对象（需显式生命周期） | 1 | — |
| `asset_parse_results` | AssetParseResult | 10 | 2 | asset_processing_jobs.job_id(CASCADE), assets.asset_id(CASCADE) | asset_parse_results→asset_processing_jobs→notebooks→courses | 3 | 3 | 随父级 CASCADE | 0 | — |
| `asset_processing_jobs` | AssetProcessingJob | 15 | 5 | assets.asset_id(CASCADE), notebook_assets.asset_id(CASCADE), notebook_assets.notebook_id(CASCADE), notebook_assets.owner_link_id(CASCADE), notebooks.notebook_id(CASCADE) | asset_processing_jobs→notebooks→courses | 2 | 1 | 随父级 CASCADE | 1 | sqlite_where: uq_asset_processing_jobs_active |
| `assets` | Asset | 15 | 1 | notebook_upload_batches.upload_batch_id(SET NULL) | assets←materials→courses | 2 | 2 | 状态机（staging→ready→delete_pending→deleted） | 1 | — |
| `backup_records` | BackupRecord | 9 | 1 | courses.course_id(SET NULL) | backup_records→courses | 1 | 1 | 父级删除时解绑（SET NULL） | 0 | — |
| `conversation_messages` | ConversationMessage | 12 | 1 | conversations.conversation_id(CASCADE) | conversation_messages→conversations→courses | 2 | 1 | 随父级 CASCADE | 1 | — |
| `conversations` | Conversation | 10 | 2 | courses.course_id(CASCADE), notebooks.notebook_id(SET NULL) | conversations→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | — |
| `courses` | Course | 8 | 0 | — | courses（自身即根） | 0 | 1 | 软删除（deleted_at）+ 需显式清理 | 0 | — |
| `cross_course_relations` | CrossCourseRelation | 16 | 4 | courses.source_course_id(CASCADE), courses.target_course_id(CASCADE), notes.source_note_id(CASCADE), notes.target_note_id(CASCADE) | cross_course_relations→courses | 1 | 2 | 随父级 CASCADE | 1 | — |
| `curriculum_imports` | CurriculumImport | 11 | 0 | — | curriculum_imports←forest_jobs→courses | 2 | 1 | 根对象（需显式生命周期） | 0 | — |
| `document_blocks` | DocumentBlock | 19 | 2 | document_pages.page_id(CASCADE), document_parse_runs.parse_run_id(CASCADE) | document_blocks→document_parse_runs→assets←materials→courses | 4 | 2 | 随父级 CASCADE | 1 | — |
| `document_chunks` | DocumentChunk | 11 | 2 | assets.asset_id(CASCADE), document_parse_runs.parse_run_id(CASCADE) | document_chunks→assets←materials→courses | 3 | 2 | 随父级 CASCADE | 0 | — |
| `document_pages` | DocumentPage | 15 | 1 | document_parse_runs.parse_run_id(CASCADE) | document_pages→document_parse_runs→assets←materials→courses | 4 | 2 | 随父级 CASCADE | 1 | — |
| `document_parse_runs` | DocumentParseRun | 24 | 1 | assets.asset_id(CASCADE) | document_parse_runs→assets←materials→courses | 3 | 2 | 随父级 CASCADE | 1 | sqlite_where: uq_document_parse_runs_current; 布尔 server_default=0: is_current |
| `document_sections` | DocumentSection | 10 | 1 | document_parse_runs.parse_run_id(CASCADE) | document_sections→document_parse_runs→assets←materials→courses | 4 | 2 | 随父级 CASCADE | 1 | — |
| `feedback` | Feedback | 10 | 1 | courses.course_id(CASCADE) | feedback→courses | 1 | 1 | 随父级 CASCADE | 1 | — |
| `file_processing_budgets` | FileProcessingBudget | 9 | 0 | — | 不可达：无 FK 路径到 courses | -1 | 0 | 根对象（需显式生命周期） | 0 | — |
| `forest_course_profiles` | ForestCourseProfile | 7 | 1 | courses.course_id(CASCADE) | forest_course_profiles→courses | 1 | 1 | 随父级 CASCADE | 0 | — |
| `forest_jobs` | ForestJob | 16 | 2 | courses.course_id(CASCADE), curriculum_imports.curriculum_import_id(CASCADE) | forest_jobs→courses | 1 | 1 | 随父级 CASCADE | 1 | — |
| `knowledge_changes` | KnowledgeChange | 9 | 3 | courses.course_id(CASCADE), knowledge_nodes.node_id(SET NULL), knowledge_proposals.proposal_id(SET NULL) | knowledge_changes→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | — |
| `knowledge_edges` | KnowledgeEdge | 8 | 3 | courses.course_id(CASCADE), knowledge_nodes.source_node_id(CASCADE), knowledge_nodes.target_node_id(CASCADE) | knowledge_edges→courses | 1 | 1 | 随父级 CASCADE | 1 | — |
| `knowledge_node_source_refs` | —（Core Table） | 2 | 2 | knowledge_nodes.knowledge_node_id(CASCADE), source_refs.source_ref_id(CASCADE) | knowledge_node_source_refs→knowledge_nodes→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `knowledge_nodes` | KnowledgeNode | 7 | 1 | courses.course_id(CASCADE) | knowledge_nodes→courses | 1 | 1 | 随父级 CASCADE | 1 | — |
| `knowledge_proposals` | KnowledgeProposal | 17 | 4 | courses.course_id(CASCADE), knowledge_nodes.source_node_id(SET NULL), knowledge_nodes.target_node_id(SET NULL), materials.material_id(SET NULL) | knowledge_proposals→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | — |
| `material_pages` | MaterialPage | 13 | 1 | materials.material_id(CASCADE) | material_pages→materials→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `materials` | Material | 19 | 3 | assets.asset_id(SET NULL), courses.course_id(SET NULL), notebooks.notebook_id(SET NULL) | materials→courses | 1 | 1 | 软删除（deleted_at）+ 需显式清理 | 1 | — |
| `message_evidence` | MessageEvidence | 18 | 3 | conversation_messages.message_id(CASCADE), source_refs.source_ref_id(CASCADE), web_sources.web_source_id(CASCADE) | message_evidence→web_sources→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `note_revisions` | NoteRevision | 7 | 1 | notes.note_id(CASCADE) | note_revisions→notes→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `note_source_mappings` | NoteSourceMapping | 8 | 2 | notes.note_id(CASCADE), source_refs.source_ref_id(CASCADE) | note_source_mappings→notes→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `note_source_refs` | —（Core Table） | 2 | 2 | notes.note_id(CASCADE), source_refs.source_ref_id(CASCADE) | note_source_refs→notes→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `note_suggestions` | NoteSuggestion | 8 | 1 | notes.note_id(CASCADE) | note_suggestions→notes→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `notebook_assets` | NotebookAsset | 7 | 2 | assets.asset_id(RESTRICT), notebooks.notebook_id(CASCADE) | notebook_assets→notebooks→courses | 2 | 1 | CASCADE 为主 + 混合 | 3 | sqlite_where: uq_notebook_assets_active_use; sqlite_where: uq_notebook_assets_one_active_owner_per_asset; 布尔 server_default=0: is_owner |
| `notebook_attachments` | NotebookAttachment | 9 | 3 | assets.asset_id(SET NULL), courses.course_id(SET NULL), notebooks.notebook_id(CASCADE) | notebook_attachments→courses | 1 | 1 | CASCADE 为主 + 混合 | 1 | — |
| `notebook_block_sources` | NotebookBlockSource | 11 | 1 | notebooks.notebook_id(CASCADE) | notebook_block_sources→notebooks→courses | 2 | 1 | 随父级 CASCADE | 1 | — |
| `notebook_cover_assets` | NotebookCoverAsset | 4 | 5 | assets.asset_id(CASCADE), notebook_assets.asset_id(CASCADE), notebook_assets.notebook_id(CASCADE), notebook_assets.owner_link_id(CASCADE), notebooks.notebook_id(CASCADE) | notebook_cover_assets→notebooks→courses | 2 | 1 | 随父级 CASCADE | 1 | — |
| `notebook_document_revisions` | NotebookDocumentRevision | 9 | 1 | notebooks.notebook_id(CASCADE) | notebook_document_revisions→notebooks→courses | 2 | 1 | 随父级 CASCADE | 2 | — |
| `notebook_edit_suggestions` | NotebookEditSuggestion | 9 | 1 | notebooks.notebook_id(CASCADE) | notebook_edit_suggestions→notebooks→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `notebook_generation_candidates` | NotebookGenerationCandidate | 7 | 3 | notebook_generation_jobs.job_id(CASCADE), notebook_generation_jobs.notebook_id(CASCADE), notebooks.notebook_id(CASCADE) | notebook_generation_candidates→notebooks→courses | 2 | 1 | 随父级 CASCADE | 1 | — |
| `notebook_generation_inputs` | NotebookGenerationInput | 15 | 4 | assets.asset_id(CASCADE), notebook_generation_jobs.generation_job_id(SET NULL), notebook_upload_batches.batch_id(CASCADE), notebooks.notebook_id(CASCADE) | notebook_generation_inputs→notebooks→courses | 2 | 1 | CASCADE 为主 + 混合 | 1 | — |
| `notebook_generation_jobs` | NotebookGenerationJob | 23 | 2 | forest_jobs.relation_job_id(SET NULL), notebooks.notebook_id(CASCADE) | notebook_generation_jobs→notebooks→courses | 2 | 2 | CASCADE 为主 + 混合 | 2 | — |
| `notebook_reading_positions` | NotebookReadingPosition | 8 | 1 | notebooks.notebook_id(CASCADE) | notebook_reading_positions→notebooks→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `notebook_relation_suppressions` | NotebookRelationSuppression | 5 | 2 | notebooks.left_notebook_id(CASCADE), notebooks.right_notebook_id(CASCADE) | notebook_relation_suppressions→notebooks→courses | 2 | 2 | 随父级 CASCADE | 0 | — |
| `notebook_relations` | NotebookRelation | 12 | 2 | notebooks.source_notebook_id(CASCADE), notebooks.target_notebook_id(CASCADE) | notebook_relations→notebooks→courses | 2 | 2 | 随父级 CASCADE | 1 | — |
| `notebook_revision_assets` | NotebookRevisionAsset | 6 | 5 | notebook_assets.asset_id(RESTRICT), notebook_assets.notebook_id(RESTRICT), notebook_assets.owner_link_id(RESTRICT), notebook_document_revisions.notebook_id(CASCADE), notebook_document_revisions.revision_id(CASCADE) | notebook_revision_assets→notebook_assets→notebooks→courses | 3 | 5 | CASCADE 为主 + 混合 | 1 | — |
| `notebook_sections` | NotebookSection | 10 | 2 | courses.course_id(SET NULL), notebooks.notebook_id(CASCADE) | notebook_sections→courses | 1 | 1 | CASCADE 为主 + 混合 | 1 | — |
| `notebook_upload_batches` | NotebookUploadBatch | 6 | 1 | notebooks.notebook_id(CASCADE) | notebook_upload_batches→notebooks→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `notebooks` | Notebook | 16 | 1 | courses.course_id(SET NULL) | notebooks→courses | 1 | 1 | 软删除（deleted_at）+ 需显式清理 | 2 | sqlite_where: uq_notebooks_default; 布尔 server_default=0: is_default |
| `notes` | Note | 18 | 4 | courses.course_id(CASCADE), knowledge_nodes.knowledge_node_id(CASCADE), materials.material_id(SET NULL), notebooks.notebook_id(NO ACTION) | notes→courses | 1 | 1 | CASCADE 为主 + 混合 | 1 | — |
| `page_blocks` | PageBlock | 12 | 1 | material_pages.page_id(CASCADE) | page_blocks←retrieval_chunks→courses | 2 | 1 | 随父级 CASCADE | 0 | — |
| `processing_jobs` | ProcessingJob | 18 | 1 | materials.material_id(CASCADE) | processing_jobs→materials→courses | 2 | 1 | 随父级 CASCADE | 2 | sqlite_where: uq_processing_jobs_active_material |
| `processing_steps` | ProcessingStep | 8 | 0 | — | 不可达：无 FK 路径到 courses | -1 | 0 | 根对象（需显式生命周期） | 1 | — |
| `provider_calls` | ProviderCall | 16 | 2 | courses.course_id(SET NULL), materials.material_id(SET NULL) | provider_calls→courses | 1 | 1 | 父级删除时解绑（SET NULL） | 0 | — |
| `provider_usage_reservations` | ProviderUsageReservation | 19 | 0 | — | 不可达：无 FK 路径到 courses | -1 | 0 | 状态机（staging→ready→delete_pending→deleted） | 1 | — |
| `quiz_attempts` | QuizAttempt | 7 | 2 | quiz_items.item_id(CASCADE), quizzes.quiz_id(CASCADE) | quiz_attempts→quizzes→courses | 2 | 1 | 随父级 CASCADE | 1 | — |
| `quiz_items` | QuizItem | 14 | 2 | knowledge_nodes.knowledge_node_id(SET NULL), quizzes.quiz_id(CASCADE) | quiz_items→knowledge_nodes→courses | 2 | 2 | CASCADE 为主 + 混合 | 0 | 布尔 server_default=0: dismissed; 布尔 server_default=0: favorite; 布尔 server_default=0: marked |
| `quizzes` | Quiz | 7 | 3 | conversations.conversation_id(SET NULL), courses.course_id(CASCADE), materials.material_id(SET NULL) | quizzes→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | — |
| `retrieval_chunks` | RetrievalChunk | 7 | 2 | courses.course_id(CASCADE), page_blocks.page_block_id(CASCADE) | retrieval_chunks→courses | 1 | 1 | 随父级 CASCADE | 1 | — |
| `review_artifacts` | ReviewArtifact | 9 | 2 | conversations.conversation_id(SET NULL), courses.course_id(CASCADE) | review_artifacts→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | 布尔 server_default=0: dismissed; 布尔 server_default=0: favorite |
| `source_refs` | SourceRef | 8 | 1 | page_blocks.page_block_id(CASCADE) | source_refs←knowledge_node_source_refs→knowledge_nodes→courses | 3 | 5 | 随父级 CASCADE | 0 | — |
| `user_principals` | UserPrincipal | 6 | 0 | — | 不可达：无 FK 路径到 courses | -1 | 0 | 根对象（需显式生命周期） | 0 | — |
| `web_sources` | WebSource | 13 | 4 | courses.course_id(CASCADE), knowledge_nodes.knowledge_node_id(SET NULL), materials.material_id(CASCADE), notebooks.notebook_id(CASCADE) | web_sources→courses | 1 | 1 | CASCADE 为主 + 混合 | 0 | — |
