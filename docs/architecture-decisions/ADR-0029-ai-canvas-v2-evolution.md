# ADR-0029: AI 画布 V2 演进与交互架构升级（里程碑 1）

- **状态**: Proposed
- **日期**: 2026-12-21
- **分支基线**: `feat/ui-ux-redesign` (`7af0662503180a71febfc7664fe3d11c766c87f0`)
- **影响范围**: `apps/web/src/features/ai-canvas/`、`apps/web/src/api/aiCanvas.ts`、`apps/backend/app/db/ai_canvas_models.py`、`apps/backend/app/api/v1/ai_canvas.py`、`apps/backend/app/services/ai_canvas.py`、`apps/backend/migrations_pg/versions/0021_ai_canvas_revision.py`

## 1. 背景与现状问题

当前 AI 画布已实现多画布本地/云端同步、资料导入与预览、祖先增量记忆流式问答、划词追问与导图/笔记总结，但在真实学习探索场景下存在以下结构性风险与体验短板：

1. **编解码分散与并发覆盖**：`storage.ts`、`remoteSync.ts` 三处手挑字段读写，新增字段易在刷新后丢失；`ai_canvases` 表缺少乐观锁 `revision` 与创建去重键 `client_create_id`，多窗口并发编辑会静默覆盖。
2. **缺少操作事务与撤销保护**：无命令历史栈，误删子树或批量操作不可撤销；异步流式回答未绑定发起时的 `(accountEpoch, canvasKey, nodeId, messageId, requestId)`，存在跨画布串写隐患；「新建深挖节点」填写初始问题时写入假回复而非真实调用模型。
3. **画布导航与视觉信息密度不足**：`AiCanvasPage.tsx` 单文件耦合过重；无自动布局/避让、无 Fit View、无框选群拖与吸附对齐、无快速查找与小地图；浮动对话窗与资料预览栏抢占右上空间，卡片常驻底部按钮导致节点增多时视觉杂乱。

## 2. 架构决策

1. **坚守现有技术栈，不引入第二画布运行时**：继续使用 React + TypeScript + 原生 DOM/SVG + FastAPI + PostgreSQL，按 `domain/`（纯函数）→ `stage/`、`nodes/`、`controls/`、`chat/`（UI 分层）→ `useCanvasStore.ts`（状态编排）拆分。
2. **统一编解码与双版本分离**：
   - `schemaVersion`（JSONB 内字段，当前增量支持 `2`，向下兼容无版本号的 `v1`）管理数据结构形状；遇到未知未来版本只读保护并禁止降级写回。
   - `revision`（数据库整数列，默认 `1`，每次更新原子自增）与可空 `client_create_id`（与 `owner_id` 联合部分唯一索引）管理远端并发写与新建去重。
   - 本地设备视口（`view`）保存在本机，不因仅平移缩放触发远端内容写入冲突。
3. **命令模式与可靠流式任务**：
   - 所有图与内容变更收敛至 `domain/commands.ts`（`MoveNodes`、`Rename`、`SetDisplay`、`Reparent`、`AddTree`、`RemoveSubtree` 等），支持每画布独立 Undo/Redo（上限 50 步或 16 MiB），连续拖动合并为单步历史。
   - 流式任务按稳定消息 ID 与 `requestId` 绑定归属，切号、停止或删节点时立即中止并丢弃迟到事件；修复深挖初始问题改为真实发起流式问答。
4. **阅读层级、画布导航与右侧统一工作抽屉**：
   - 卡片支持紧凑态 / 摘要态切换、分支折叠、悬停/选中悬浮操作条与焦点路径聚光灯；基于 `ResizeObserver` 实测矩形统一驱动连线、布局、框选与小地图。
   - 新增底部居中悬浮控制条（Canvas Dock），整合撤销/重做、缩放与 Fit View、一键整理、新建、查找与小地图开关。
   - 将节点对话与祖先记忆/上下文依据收敛至**右侧可调宽工作抽屉**（支持一键切为浮动窗，与资料预览栏智能避让）。

## 3. 兼容、迁移与回滚方案

- **数据库迁移**：新增 `0021_ai_canvas_revision.py`（接续 `0020_course_visual_identity.py`），在 `ai_canvases` 表添加 `revision INTEGER NOT NULL DEFAULT 1` 与 `client_create_id VARCHAR(128) NULL`，建立 `(owner_id, client_create_id)` 部分唯一索引（`WHERE client_create_id IS NOT NULL`）。不修改已发布的 `0018_ai_canvases.py`。
- **接口向后兼容**：`PUT /api/v1/ai-canvases/{canvas_id}` 与 `DELETE /api/v1/ai-canvases/{canvas_id}` 在过渡期允许 `expectedRevision` 可选；当客户端传入 `expectedRevision` 时执行严格原子版本比对，不匹配返回 `409 Conflict` 并附带最新远端版本信息。
- **回滚**：前端回退到兼容 UI 时不破坏 `data_json` 新增字段；数据库保留新增列，无破坏性删除。

## 4. 验证方案

- 前端单元测试：`ai-canvas-sync.test.tsx`、`ai-canvas-codec.test.ts`、`ai-canvas-graph.test.ts`、`ai-canvas-history.test.ts`、`ai-canvas-viewport.test.ts`、`ai-canvas-layout.test.ts`。
- 后端单元测试：`test_ai_canvas_revision.py`（独立 PostgreSQL 测试库，覆盖 `revision` 并发 409、`clientCreateId` 去重、归属 404）。
- 生产构建验证：`npm run build` + `tsc --noEmit` + 后端语法/测试检查。
