# 第一阶段 · 路由矩阵

> 由 `scripts/qa/phase1_baseline.py` 生成，请勿手工编辑。
> 重新生成：`apps\backend\.venv-document\Scripts\python.exe scripts\qa\phase1_baseline.py`

## 统计

- HTTP 操作数：**171**（FastAPI openapi 171，差额 0）
- 路径数：**145**
- 顶层路由组：**17**（`app/api/v1/routes.py` 注册，另含根 `/`）
- handler 所属模块：**28**
- 路径内**无** `course_id`/`notebook_id` 的操作：**75**
- 路径内**没有任何资源键**的操作：**32**
- 含**可选**范围参数的操作：**11**
- SSE / 文件字节 / multipart 操作：**1** / **6** / **9**

| handler 模块 | 操作数 |
| --- | ---: |
| `agent` | 1 |
| `app/main` | 1 |
| `assistant` | 1 |
| `backup` | 5 |
| `config` | 12 |
| `conversations` | 9 |
| `courses` | 10 |
| `feedback` | 3 |
| `forest` | 8 |
| `forest_imports` | 12 |
| `generation` | 5 |
| `identity` | 1 |
| `jobs` | 1 |
| `knowledge` | 5 |
| `material_routes/assets` | 5 |
| `material_routes/documents` | 8 |
| `material_routes/materials` | 13 |
| `material_routes/processing` | 6 |
| `material_routes/uploads` | 6 |
| `notebook_routes/documents` | 6 |
| `notebook_routes/lifecycle` | 20 |
| `notebook_routes/reading_position` | 2 |
| `notebook_routes/relations` | 3 |
| `notebook_routes/resources` | 8 |
| `notebook_routes/revisions` | 6 |
| `notebook_routes/suggestions` | 5 |
| `quiz` | 8 |
| `terms` | 1 |

## 分类合计

| 建议分类 | 数量 |
| --- | ---: |
| 公开（健康/根） | 2 |
| 私人（须 owner 判定） | 153 |
| 运维/管理（须封闭） | 16 |

## 矩阵

> 「候选 owner 路径」由表 FK 图自动推导，仅表示**可达性**，不代表现有代码已按此校验；
> 「建议分类」是待裁决值，不是验收结论。

| # | Method | Path | 组 | Handler | 资源键 | 可选范围参数 | 形态 | 建议分类 |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | GET | `/` | app/main | `apps/backend/app/main.py:62` | — | — | json | 公开（健康/根） |
| 2 | POST | `/api/v1/assets/{asset_id}/cancel-processing` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:35` | asset_id | — | json | 私人（须 owner 判定） |
| 3 | GET | `/api/v1/assets/{asset_id}/content` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:118` | asset_id | notebook_id | FileResponse | 私人（须 owner 判定） |
| 4 | GET | `/api/v1/assets/{asset_id}/document` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:64` | asset_id | notebook_id | json | 私人（须 owner 判定） |
| 5 | GET | `/api/v1/assets/{asset_id}/document/coverage` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:113` | asset_id | notebook_id,run_id | json | 私人（须 owner 判定） |
| 6 | GET | `/api/v1/assets/{asset_id}/document/figures/{image_token}` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:100` | asset_id,image_token | notebook_id,run_id | FileResponse | 私人（须 owner 判定） |
| 7 | GET | `/api/v1/assets/{asset_id}/document/pages/{page_number}/evidence` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:78` | asset_id | notebook_id,run_id | json | 私人（须 owner 判定） |
| 8 | GET | `/api/v1/assets/{asset_id}/document/pages/{page_number}/render` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:88` | asset_id | notebook_id,run_id | FileResponse | 私人（须 owner 判定） |
| 9 | GET | `/api/v1/assets/{asset_id}/document/runs/{run_id}` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:71` | asset_id,run_id | notebook_id | json | 私人（须 owner 判定） |
| 10 | GET | `/api/v1/assets/{asset_id}/parse-results` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:51` | asset_id | — | json | 私人（须 owner 判定） |
| 11 | POST | `/api/v1/assets/{asset_id}/parse-retries` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:40` | asset_id | — | json | 私人（须 owner 判定） |
| 12 | GET | `/api/v1/assets/{asset_id}/parse-runs` | material_routes/documents | `apps/backend/app/api/v1/material_routes/documents.py:57` | asset_id | notebook_id | json | 私人（须 owner 判定） |
| 13 | GET | `/api/v1/assets/{asset_id}/processing-budget` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:49` | asset_id | notebook_id | json | 私人（须 owner 判定） |
| 14 | POST | `/api/v1/backups/export` | backup | `apps/backend/app/api/v1/backup.py:23` | — | — | json | 运维/管理（须封闭） |
| 15 | POST | `/api/v1/backups/preview` | backup | `apps/backend/app/api/v1/backup.py:65` | — | — | multipart | 运维/管理（须封闭） |
| 16 | POST | `/api/v1/backups/restore` | backup | `apps/backend/app/api/v1/backup.py:77` | — | — | multipart | 运维/管理（须封闭） |
| 17 | GET | `/api/v1/backups/{record_id}` | backup | `apps/backend/app/api/v1/backup.py:108` | record_id | — | json | 运维/管理（须封闭） |
| 18 | GET | `/api/v1/config/capabilities` | config | `apps/backend/app/api/v1/config.py:87` | — | — | json | 运维/管理（须封闭） |
| 19 | POST | `/api/v1/config/check/{provider}` | config | `apps/backend/app/api/v1/config.py:111` | — | — | json | 运维/管理（须封闭） |
| 20 | GET | `/api/v1/config/diagnostics` | config | `apps/backend/app/api/v1/config.py:188` | — | — | json | 运维/管理（须封闭） |
| 21 | GET | `/api/v1/config/provider-calls` | config | `apps/backend/app/api/v1/config.py:220` | — | — | json | 运维/管理（须封闭） |
| 22 | GET | `/api/v1/config/status` | config | `apps/backend/app/api/v1/config.py:79` | — | — | json | 运维/管理（须封闭） |
| 23 | POST | `/api/v1/config/test-connectivity` | config | `apps/backend/app/api/v1/config.py:120` | — | — | json | 运维/管理（须封闭） |
| 24 | POST | `/api/v1/config/test-vision-capability` | config | `apps/backend/app/api/v1/config.py:144` | — | — | json | 运维/管理（须封闭） |
| 25 | DELETE | `/api/v1/conversations/{conversation_id}` | conversations | `apps/backend/app/api/v1/conversations.py:171` | conversation_id | — | json | 私人（须 owner 判定） |
| 26 | PATCH | `/api/v1/conversations/{conversation_id}` | conversations | `apps/backend/app/api/v1/conversations.py:162` | conversation_id | — | json | 私人（须 owner 判定） |
| 27 | POST | `/api/v1/conversations/{conversation_id}/agent-messages` | agent | `apps/backend/app/api/v1/agent.py:53` | conversation_id | — | SSE | 私人（须 owner 判定） |
| 28 | GET | `/api/v1/conversations/{conversation_id}/messages` | conversations | `apps/backend/app/api/v1/conversations.py:194` | conversation_id | — | json | 私人（须 owner 判定） |
| 29 | POST | `/api/v1/conversations/{conversation_id}/messages` | conversations | `apps/backend/app/api/v1/conversations.py:201` | conversation_id | — | json | 私人（须 owner 判定） |
| 30 | GET | `/api/v1/courses` | courses | `apps/backend/app/api/v1/courses.py:61` | — | — | json | 私人（须 owner 判定） |
| 31 | POST | `/api/v1/courses` | courses | `apps/backend/app/api/v1/courses.py:51` | — | — | json | 私人（须 owner 判定） |
| 32 | GET | `/api/v1/courses/deleted` | courses | `apps/backend/app/api/v1/courses.py:76` | — | — | json | 私人（须 owner 判定） |
| 33 | DELETE | `/api/v1/courses/{course_id}` | courses | `apps/backend/app/api/v1/courses.py:98` | course_id | — | json | 私人（须 owner 判定） |
| 34 | PATCH | `/api/v1/courses/{course_id}` | courses | `apps/backend/app/api/v1/courses.py:70` | course_id | — | json | 私人（须 owner 判定） |
| 35 | POST | `/api/v1/courses/{course_id}/assistant` | assistant | `apps/backend/app/api/v1/assistant.py:35` | course_id | — | json | 私人（须 owner 判定） |
| 36 | GET | `/api/v1/courses/{course_id}/backups` | backup | `apps/backend/app/api/v1/backup.py:116` | course_id | — | json | 运维/管理（须封闭） |
| 37 | GET | `/api/v1/courses/{course_id}/conversations` | conversations | `apps/backend/app/api/v1/conversations.py:179` | course_id | — | json | 私人（须 owner 判定） |
| 38 | POST | `/api/v1/courses/{course_id}/conversations` | conversations | `apps/backend/app/api/v1/conversations.py:136` | course_id | — | json | 私人（须 owner 判定） |
| 39 | GET | `/api/v1/courses/{course_id}/conversations/search` | conversations | `apps/backend/app/api/v1/conversations.py:185` | course_id | — | json | 私人（须 owner 判定） |
| 40 | GET | `/api/v1/courses/{course_id}/deleted-materials` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:103` | course_id | — | json | 私人（须 owner 判定） |
| 41 | GET | `/api/v1/courses/{course_id}/deletion-preview` | courses | `apps/backend/app/api/v1/courses.py:92` | course_id | — | json | 私人（须 owner 判定） |
| 42 | GET | `/api/v1/courses/{course_id}/feedback` | feedback | `apps/backend/app/api/v1/feedback.py:31` | course_id | — | json | 私人（须 owner 判定） |
| 43 | POST | `/api/v1/courses/{course_id}/feedback` | feedback | `apps/backend/app/api/v1/feedback.py:16` | course_id | — | json | 私人（须 owner 判定） |
| 44 | PATCH | `/api/v1/courses/{course_id}/feedback/{feedback_id}` | feedback | `apps/backend/app/api/v1/feedback.py:40` | course_id | — | json | 私人（须 owner 判定） |
| 45 | GET | `/api/v1/courses/{course_id}/knowledge-changes` | knowledge | `apps/backend/app/api/v1/knowledge.py:50` | course_id | — | json | 私人（须 owner 判定） |
| 46 | GET | `/api/v1/courses/{course_id}/knowledge-graph` | knowledge | `apps/backend/app/api/v1/knowledge.py:22` | course_id | — | json | 私人（须 owner 判定） |
| 47 | GET | `/api/v1/courses/{course_id}/knowledge-proposals` | knowledge | `apps/backend/app/api/v1/knowledge.py:34` | course_id | — | json | 私人（须 owner 判定） |
| 48 | GET | `/api/v1/courses/{course_id}/knowledge-structure` | knowledge | `apps/backend/app/api/v1/knowledge.py:28` | course_id | — | json | 私人（须 owner 判定） |
| 49 | GET | `/api/v1/courses/{course_id}/materials` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:91` | course_id | — | json | 私人（须 owner 判定） |
| 50 | POST | `/api/v1/courses/{course_id}/materials` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:89` | course_id | notebook_id | multipart | 私人（须 owner 判定） |
| 51 | GET | `/api/v1/courses/{course_id}/notebook` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:202` | course_id | — | json | 私人（须 owner 判定） |
| 52 | GET | `/api/v1/courses/{course_id}/notebook-edit-suggestions` | notebook_routes/suggestions | `apps/backend/app/api/v1/notebook_routes/suggestions.py:63` | course_id | — | json | 私人（须 owner 判定） |
| 53 | POST | `/api/v1/courses/{course_id}/notebook-edit-suggestions/apply-all` | notebook_routes/suggestions | `apps/backend/app/api/v1/notebook_routes/suggestions.py:82` | course_id | — | json | 私人（须 owner 判定） |
| 54 | GET | `/api/v1/courses/{course_id}/notebook-files` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:97` | course_id | — | json | 私人（须 owner 判定） |
| 55 | PATCH | `/api/v1/courses/{course_id}/notebook/order` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:207` | course_id | — | json | 私人（须 owner 判定） |
| 56 | GET | `/api/v1/courses/{course_id}/notebooks` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:130` | course_id | — | json | 私人（须 owner 判定） |
| 57 | POST | `/api/v1/courses/{course_id}/notebooks` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:139` | course_id | — | json | 私人（须 owner 判定） |
| 58 | DELETE | `/api/v1/courses/{course_id}/notebooks/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:156` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 59 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:179` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 60 | PATCH | `/api/v1/courses/{course_id}/notebooks/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:186` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 61 | POST | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/attachments` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:75` | course_id,notebook_id | — | multipart | 私人（须 owner 判定） |
| 62 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/document` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:46` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 63 | PUT | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/document` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:51` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 64 | PATCH | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/order` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:194` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 65 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/reading-position` | notebook_routes/reading_position | `apps/backend/app/api/v1/notebook_routes/reading_position.py:19` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 66 | PUT | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/reading-position` | notebook_routes/reading_position | `apps/backend/app/api/v1/notebook_routes/reading_position.py:23` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 67 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/revisions` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:61` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 68 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/revisions/{revision}` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:68` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 69 | POST | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/revisions/{revision}/restore` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:76` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 70 | GET | `/api/v1/courses/{course_id}/notebooks/{notebook_id}/sections` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:65` | course_id,notebook_id | — | json | 私人（须 owner 判定） |
| 71 | GET | `/api/v1/courses/{course_id}/overview` | courses | `apps/backend/app/api/v1/courses.py:85` | course_id | — | json | 私人（须 owner 判定） |
| 72 | DELETE | `/api/v1/courses/{course_id}/permanent` | courses | `apps/backend/app/api/v1/courses.py:110` | course_id | — | json | 私人（须 owner 判定） |
| 73 | GET | `/api/v1/courses/{course_id}/quiz-mistakes` | quiz | `apps/backend/app/api/v1/quiz.py:67` | course_id | — | json | 私人（须 owner 判定） |
| 74 | GET | `/api/v1/courses/{course_id}/quizzes` | quiz | `apps/backend/app/api/v1/quiz.py:56` | course_id | — | json | 私人（须 owner 判定） |
| 75 | POST | `/api/v1/courses/{course_id}/restore` | courses | `apps/backend/app/api/v1/courses.py:104` | course_id | — | json | 私人（须 owner 判定） |
| 76 | GET | `/api/v1/courses/{course_id}/review-artifacts` | quiz | `apps/backend/app/api/v1/quiz.py:91` | course_id | — | json | 私人（须 owner 判定） |
| 77 | POST | `/api/v1/courses/{course_id}/terms/explain` | terms | `apps/backend/app/api/v1/terms.py:14` | course_id | — | json | 私人（须 owner 判定） |
| 78 | POST | `/api/v1/courses/{course_id}/visit` | courses | `apps/backend/app/api/v1/courses.py:45` | course_id | — | json | 私人（须 owner 判定） |
| 79 | GET | `/api/v1/courses/{course_id}/web-sources` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:159` | course_id | — | json | 私人（须 owner 判定） |
| 80 | GET | `/api/v1/forest` | forest | `apps/backend/app/api/v1/forest.py:63` | — | — | json | 私人（须 owner 判定） |
| 81 | PATCH | `/api/v1/forest/courses/{course_id}` | forest | `apps/backend/app/api/v1/forest.py:77` | course_id | — | json | 私人（须 owner 判定） |
| 82 | GET | `/api/v1/forest/courses/{course_id}/latest-job` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:125` | course_id | — | json | 私人（须 owner 判定） |
| 83 | POST | `/api/v1/forest/courses/{course_id}/rank-relations` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:109` | course_id | — | json | 私人（须 owner 判定） |
| 84 | POST | `/api/v1/forest/courses/{course_id}/suggest-relations` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:103` | course_id | — | json | 私人（须 owner 判定） |
| 85 | GET | `/api/v1/forest/courses/{course_id}/tree` | forest | `apps/backend/app/api/v1/forest.py:57` | course_id | — | json | 私人（须 owner 判定） |
| 86 | GET | `/api/v1/forest/curriculum-imports` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:53` | — | — | json | 私人（须 owner 判定） |
| 87 | POST | `/api/v1/forest/curriculum-imports` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:59` | — | — | multipart | 私人（须 owner 判定） |
| 88 | GET | `/api/v1/forest/curriculum-imports/{import_id}` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:73` | import_id | — | json | 私人（须 owner 判定） |
| 89 | POST | `/api/v1/forest/curriculum-imports/{import_id}/confirm` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:85` | import_id | — | json | 私人（须 owner 判定） |
| 90 | POST | `/api/v1/forest/curriculum-imports/{import_id}/retry` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:79` | import_id | — | json | 私人（须 owner 判定） |
| 91 | POST | `/api/v1/forest/curriculum-imports/{import_id}/revert` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:97` | import_id | — | json | 私人（须 owner 判定） |
| 92 | GET | `/api/v1/forest/curriculum-imports/{import_id}/revert-preview` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:91` | import_id | — | json | 私人（须 owner 判定） |
| 93 | GET | `/api/v1/forest/jobs/{job_id}` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:119` | job_id | — | json | 私人（须 owner 判定） |
| 94 | POST | `/api/v1/forest/jobs/{job_id}/retry` | forest_imports | `apps/backend/app/api/v1/forest_imports.py:131` | job_id | — | json | 私人（须 owner 判定） |
| 95 | GET | `/api/v1/forest/relations` | forest | `apps/backend/app/api/v1/forest.py:88` | — | — | json | 私人（须 owner 判定） |
| 96 | POST | `/api/v1/forest/relations` | forest | `apps/backend/app/api/v1/forest.py:94` | — | — | json | 私人（须 owner 判定） |
| 97 | DELETE | `/api/v1/forest/relations/{relation_id}` | forest | `apps/backend/app/api/v1/forest.py:113` | relation_id | — | json | 私人（须 owner 判定） |
| 98 | POST | `/api/v1/forest/relations/{relation_id}/refresh` | forest | `apps/backend/app/api/v1/forest.py:107` | relation_id | — | json | 私人（须 owner 判定） |
| 99 | GET | `/api/v1/forest/search` | forest | `apps/backend/app/api/v1/forest.py:69` | — | — | json | 私人（须 owner 判定） |
| 100 | GET | `/api/v1/health` | config | `apps/backend/app/api/v1/config.py:37` | — | — | json | 公开（健康/根） |
| 101 | GET | `/api/v1/identity` | identity | `apps/backend/app/api/v1/identity.py:26` | — | — | json | 私人（须 owner 判定） |
| 102 | GET | `/api/v1/jobs/{job_id}` | jobs | `apps/backend/app/api/v1/jobs.py:17` | job_id | — | json | 私人（须 owner 判定） |
| 103 | POST | `/api/v1/knowledge-proposals/{proposal_id}/review` | knowledge | `apps/backend/app/api/v1/knowledge.py:41` | proposal_id | — | json | 私人（须 owner 判定） |
| 104 | DELETE | `/api/v1/materials/{material_id}` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:115` | material_id | — | json | 私人（须 owner 判定） |
| 105 | GET | `/api/v1/materials/{material_id}/coverage` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:147` | material_id | — | json | 私人（须 owner 判定） |
| 106 | GET | `/api/v1/materials/{material_id}/deletion-preview` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:109` | material_id | — | json | 私人（须 owner 判定） |
| 107 | GET | `/api/v1/materials/{material_id}/latest-job` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:153` | material_id | — | json | 私人（须 owner 判定） |
| 108 | GET | `/api/v1/materials/{material_id}/pages` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:133` | material_id | — | json | 私人（须 owner 判定） |
| 109 | GET | `/api/v1/materials/{material_id}/pages/{page_number}/evidence` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:139` | material_id | — | json | 私人（须 owner 判定） |
| 110 | POST | `/api/v1/materials/{material_id}/reparse` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:30` | material_id | — | json | 私人（须 owner 判定） |
| 111 | POST | `/api/v1/materials/{material_id}/restore` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:121` | material_id | — | json | 私人（须 owner 判定） |
| 112 | POST | `/api/v1/materials/{material_id}/retry` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:25` | material_id | — | json | 私人（须 owner 判定） |
| 113 | GET | `/api/v1/materials/{material_id}/web-sources` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:165` | material_id | — | json | 私人（须 owner 判定） |
| 114 | GET | `/api/v1/notebook-attachments/{attachment_id}` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:106` | attachment_id | — | FileResponse | 私人（须 owner 判定） |
| 115 | POST | `/api/v1/notebooks/bulk-manage` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:83` | — | — | json | 私人（须 owner 判定） |
| 116 | GET | `/api/v1/notebooks/deleted` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:163` | — | — | json | 私人（须 owner 判定） |
| 117 | GET | `/api/v1/notebooks/unbound` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:91` | — | — | json | 私人（须 owner 判定） |
| 118 | POST | `/api/v1/notebooks/unbound` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:96` | — | — | json | 私人（须 owner 判定） |
| 119 | DELETE | `/api/v1/notebooks/unbound/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:113` | notebook_id | — | json | 私人（须 owner 判定） |
| 120 | GET | `/api/v1/notebooks/unbound/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:102` | notebook_id | — | json | 私人（须 owner 判定） |
| 121 | PATCH | `/api/v1/notebooks/unbound/{notebook_id}` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:107` | notebook_id | — | json | 私人（须 owner 判定） |
| 122 | GET | `/api/v1/notebooks/unbound/{notebook_id}/document` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:33` | notebook_id | — | json | 私人（须 owner 判定） |
| 123 | PUT | `/api/v1/notebooks/unbound/{notebook_id}/document` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:38` | notebook_id | — | json | 私人（须 owner 判定） |
| 124 | GET | `/api/v1/notebooks/{notebook_id}/assets` | material_routes/assets | `apps/backend/app/api/v1/material_routes/assets.py:27` | notebook_id | — | json | 私人（须 owner 判定） |
| 125 | POST | `/api/v1/notebooks/{notebook_id}/assets` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:38` | notebook_id | — | multipart | 私人（须 owner 判定） |
| 126 | DELETE | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}` | material_routes/assets | `apps/backend/app/api/v1/material_routes/assets.py:50` | asset_id,notebook_id | — | json | 私人（须 owner 判定） |
| 127 | GET | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}/content` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:118` | asset_id,notebook_id | notebook_id | FileResponse | 私人（须 owner 判定） |
| 128 | POST | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}/inline` | material_routes/assets | `apps/backend/app/api/v1/material_routes/assets.py:44` | asset_id,notebook_id | — | json | 私人（须 owner 判定） |
| 129 | GET | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}/processing-jobs` | material_routes/processing | `apps/backend/app/api/v1/material_routes/processing.py:56` | asset_id,notebook_id | — | json | 私人（须 owner 判定） |
| 130 | POST | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}/restore` | material_routes/assets | `apps/backend/app/api/v1/material_routes/assets.py:38` | asset_id,notebook_id | — | json | 私人（须 owner 判定） |
| 131 | POST | `/api/v1/notebooks/{notebook_id}/attachments` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:91` | notebook_id | — | multipart | 私人（须 owner 判定） |
| 132 | POST | `/api/v1/notebooks/{notebook_id}/bind` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:118` | notebook_id | — | json | 私人（须 owner 判定） |
| 133 | GET | `/api/v1/notebooks/{notebook_id}/blocks/{block_id}/sources` | notebook_routes/documents | `apps/backend/app/api/v1/notebook_routes/documents.py:59` | notebook_id | — | json | 私人（须 owner 判定） |
| 134 | GET | `/api/v1/notebooks/{notebook_id}/conversations` | conversations | `apps/backend/app/api/v1/conversations.py:156` | notebook_id | — | json | 私人（须 owner 判定） |
| 135 | POST | `/api/v1/notebooks/{notebook_id}/conversations` | conversations | `apps/backend/app/api/v1/conversations.py:147` | notebook_id | — | json | 私人（须 owner 判定） |
| 136 | DELETE | `/api/v1/notebooks/{notebook_id}/cover` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:69` | notebook_id | — | json | 私人（须 owner 判定） |
| 137 | GET | `/api/v1/notebooks/{notebook_id}/cover` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:61` | notebook_id | — | FileResponse | 私人（须 owner 判定） |
| 138 | PUT | `/api/v1/notebooks/{notebook_id}/cover` | notebook_routes/resources | `apps/backend/app/api/v1/notebook_routes/resources.py:50` | notebook_id | — | multipart | 私人（须 owner 判定） |
| 139 | GET | `/api/v1/notebooks/{notebook_id}/detached-assets` | material_routes/assets | `apps/backend/app/api/v1/material_routes/assets.py:33` | notebook_id | — | json | 私人（须 owner 判定） |
| 140 | GET | `/api/v1/notebooks/{notebook_id}/edit-suggestions` | notebook_routes/suggestions | `apps/backend/app/api/v1/notebook_routes/suggestions.py:57` | notebook_id | — | json | 私人（须 owner 判定） |
| 141 | POST | `/api/v1/notebooks/{notebook_id}/edit-suggestions/selection` | notebook_routes/suggestions | `apps/backend/app/api/v1/notebook_routes/suggestions.py:40` | notebook_id | — | json | 私人（须 owner 判定） |
| 142 | POST | `/api/v1/notebooks/{notebook_id}/edit-suggestions/{suggestion_id}/review` | notebook_routes/suggestions | `apps/backend/app/api/v1/notebook_routes/suggestions.py:71` | notebook_id | — | json | 私人（须 owner 判定） |
| 143 | GET | `/api/v1/notebooks/{notebook_id}/files` | material_routes/materials | `apps/backend/app/api/v1/material_routes/materials.py:127` | notebook_id | — | json | 私人（须 owner 判定） |
| 144 | POST | `/api/v1/notebooks/{notebook_id}/files` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:118` | notebook_id | — | multipart | 私人（须 owner 判定） |
| 145 | GET | `/api/v1/notebooks/{notebook_id}/generation-jobs` | generation | `apps/backend/app/api/v1/generation.py:34` | notebook_id | — | json | 私人（须 owner 判定） |
| 146 | POST | `/api/v1/notebooks/{notebook_id}/generation-jobs` | generation | `apps/backend/app/api/v1/generation.py:20` | notebook_id | — | json | 私人（须 owner 判定） |
| 147 | GET | `/api/v1/notebooks/{notebook_id}/generation-jobs/{job_id}` | generation | `apps/backend/app/api/v1/generation.py:43` | job_id,notebook_id | — | json | 私人（须 owner 判定） |
| 148 | POST | `/api/v1/notebooks/{notebook_id}/generation-jobs/{job_id}/cancel` | generation | `apps/backend/app/api/v1/generation.py:62` | job_id,notebook_id | — | json | 私人（须 owner 判定） |
| 149 | POST | `/api/v1/notebooks/{notebook_id}/generation-jobs/{job_id}/retry` | generation | `apps/backend/app/api/v1/generation.py:55` | job_id,notebook_id | — | json | 私人（须 owner 判定） |
| 150 | POST | `/api/v1/notebooks/{notebook_id}/move` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:149` | notebook_id | — | json | 私人（须 owner 判定） |
| 151 | DELETE | `/api/v1/notebooks/{notebook_id}/permanent` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:174` | notebook_id | — | json | 私人（须 owner 判定） |
| 152 | GET | `/api/v1/notebooks/{notebook_id}/relations` | notebook_routes/relations | `apps/backend/app/api/v1/notebook_routes/relations.py:24` | notebook_id | — | json | 私人（须 owner 判定） |
| 153 | POST | `/api/v1/notebooks/{notebook_id}/relations` | notebook_routes/relations | `apps/backend/app/api/v1/notebook_routes/relations.py:28` | notebook_id | — | json | 私人（须 owner 判定） |
| 154 | DELETE | `/api/v1/notebooks/{notebook_id}/relations/{relation_id}` | notebook_routes/relations | `apps/backend/app/api/v1/notebook_routes/relations.py:37` | notebook_id,relation_id | — | json | 私人（须 owner 判定） |
| 155 | POST | `/api/v1/notebooks/{notebook_id}/restore` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:168` | notebook_id | — | json | 私人（须 owner 判定） |
| 156 | GET | `/api/v1/notebooks/{notebook_id}/revisions` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:34` | notebook_id | — | json | 私人（须 owner 判定） |
| 157 | GET | `/api/v1/notebooks/{notebook_id}/revisions/{revision}` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:41` | notebook_id | — | json | 私人（须 owner 判定） |
| 158 | POST | `/api/v1/notebooks/{notebook_id}/revisions/{revision}/restore` | notebook_routes/revisions | `apps/backend/app/api/v1/notebook_routes/revisions.py:49` | notebook_id | — | json | 私人（须 owner 判定） |
| 159 | POST | `/api/v1/notebooks/{notebook_id}/unbind` | notebook_routes/lifecycle | `apps/backend/app/api/v1/notebook_routes/lifecycle.py:125` | notebook_id | — | json | 私人（须 owner 判定） |
| 160 | GET | `/api/v1/notebooks/{notebook_id}/upload-batches` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:83` | notebook_id | — | json | 私人（须 owner 判定） |
| 161 | GET | `/api/v1/notebooks/{notebook_id}/upload-batches/{batch_id}` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:75` | notebook_id | — | json | 私人（须 owner 判定） |
| 162 | POST | `/api/v1/notebooks/{notebook_id}/upload-batches/{batch_id}/complete` | material_routes/uploads | `apps/backend/app/api/v1/material_routes/uploads.py:67` | notebook_id | — | json | 私人（须 owner 判定） |
| 163 | GET | `/api/v1/ocr/status` | config | `apps/backend/app/api/v1/config.py:105` | — | — | json | 运维/管理（须封闭） |
| 164 | PATCH | `/api/v1/quiz-items/{item_id}/flags` | quiz | `apps/backend/app/api/v1/quiz.py:79` | item_id | — | json | 私人（须 owner 判定） |
| 165 | GET | `/api/v1/quizzes/{quiz_id}` | quiz | `apps/backend/app/api/v1/quiz.py:138` | quiz_id | — | json | 私人（须 owner 判定） |
| 166 | POST | `/api/v1/quizzes/{quiz_id}/attempts` | quiz | `apps/backend/app/api/v1/quiz.py:148` | quiz_id | — | json | 私人（须 owner 判定） |
| 167 | GET | `/api/v1/review-artifacts` | quiz | `apps/backend/app/api/v1/quiz.py:105` | — | — | json | 私人（须 owner 判定） |
| 168 | PATCH | `/api/v1/review-artifacts/{artifact_id}` | quiz | `apps/backend/app/api/v1/quiz.py:128` | — | — | json | 私人（须 owner 判定） |
| 169 | GET | `/api/v1/settings` | config | `apps/backend/app/api/v1/config.py:42` | — | — | json | 运维/管理（须封闭） |
| 170 | PATCH | `/api/v1/settings` | config | `apps/backend/app/api/v1/config.py:48` | — | — | json | 运维/管理（须封闭） |
| 171 | GET | `/api/v1/web-search/status` | config | `apps/backend/app/api/v1/config.py:71` | — | — | json | 运维/管理（须封闭） |
