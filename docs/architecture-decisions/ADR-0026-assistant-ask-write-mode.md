# ADR-0026 答疑桌宠的 ask/write 权限切换

决策审核状态：Proposed。实现状态：待技术审查后按本分支 `feature/assistant-write-mode` 落地。验证状态：尚未运行，验收方案见文末。

基线：`main` 的 `cc13bc4`。

## 现状与问题

答疑桌宠已经具备"提出笔记修改建议"的完整能力：Agent 工具 `propose_notebook_edits` 生成 `NotebookEditSuggestion`（pending），用户审核后由 `notes/store.write_document` 在 CAS 保护下写入正文。审核与落库链路无需改动。

缺口在授权与入口：

- `build_tool_specs` 对 `notebook` 范围只暴露 `read_notebook`，编辑工具被排除；`propose_notebook_edits` 只在 `note/course/global` 且 `editable_notebook` 为真时进入工具集。
- `editable_notebook_id` 由 `notebook_context` 推导，只表达"单个锁定笔记"；答疑页不传该上下文，悬浮坞在笔记页又把范围锁死为 `notebook`，因此两个入口当前都触发不了编辑工具。
- 会话只有 `scope` 字段，没有权限模式字段；用户在整个会话里无法表达"只读问答"还是"允许改笔记"。
- 工具执行时 `_propose_notebook_edits` 用参数中的 `notebook_id` 与 `editable_notebook_id` 比对来挡越权，这套机制只适用于单笔记授权。

## 决策

### 1. 权限模式是会话级属性，落库

`Conversation` 新增 `permission_mode`，取值 `ask | write`，默认 `ask`。新增 PG Alembic 迁移，使用 server default 保证旧行兼容。新建对话默认 ask；切换只影响当前会话的后续提问；新对话重新回到 ask。

`AgentMessageCreate` 与 `AgentMessageCommand` 新增 `permission_mode`。与 `scope` 不同，权限模式允许在会话内切换：用户点 ask/write 后，该会话后续提问按新模式走，新对话回到默认 ask。切换经独立的会话更新端点落库；提问请求也携带当前模式作为兜底，避免切换未落库就提问导致口径漂移。后端只接受 `ask|write` 两个取值，其他值按 ask 处理。

### 2. write 的授权边界等于检索边界，由后端解析

不信任模型传入的 `notebook_id`，由后端根据会话归属解析允许集合：

- `global`：本人名下的所有 Notebook；
- `course`：`conversation.course_id` 对应课程下的 Notebook；
- `notebook`：仅 `conversation.notebook_id` 指向的那一篇。

`build_tool_specs` 增加 `write_mode` 与可编辑范围参数。`notebook` 范围在 write 模式下暴露 `propose_notebook_edits`（解除当前的只读限制），其余工具保持原样。`execute_tool` 在工具分派前做二次校验：模型传入的目标必须落在后端解析的允许集合内，否则拒绝并折算为文本回给模型。

### 3. 写入方式不变

write 模式只开放"提出待审建议"，不新增任何正文写入路径。审核端点、CAS、revision 检查、来源校验与批量采纳逻辑全部沿用现状。ask 模式下编辑工具完全不进入工具集，模型无法调用。

### 4. 前端

两个答疑入口增加 ask/write 切换控件。切换是会话级动作：已有会话切到 write 时给出明确提示；无会话时先建会话再切换。请求按会话权限模式携带参数。API 类型、schema 与文档同步。

## 依赖关系变化

- 数据流：请求体 → `AgentMessageCommand` → `agent_execution` → `build_tool_specs` / `execute_tool` → `propose_notebook_edits`。权限模式沿这条链传递。
- 基础设施：`Conversation` 表结构变化，新增单向 PG 迁移；不修改已发布迁移。
- 前端依赖：`useConversation` 的 `AgentAskOptions`、两个入口的会话状态、API 类型。
- 复用不变：审核端点 `notebook_routes/suggestions.py`、`notebook_suggestions.review_suggestion`、`notes/store.write_document`。

## 兼容与回退

- 旧会话没有 `permission_mode` 值时按 `ask` 处理，行为与当前一致；旧客户端不发送该字段时同样按 `ask`。
- 新前端配旧后端时，额外字段被忽略，退化为 ask，不产生写入。
- 回退顺序：先隐藏前端切换控件并将会话模式固定为 ask，再回滚后端工具授权，最后回退迁移。迁移回退只删除新增列，不触碰任何正文与建议数据。
- 权限失败一律 fail-closed：授权无法解析时按无权限处理，不 bypass。

## 验证

- 工具授权：`build_tool_specs` 在 ask 模式下所有范围都不含编辑工具；write 模式下 `notebook` 范围含编辑工具；`execute_tool` 对越界 `notebook_id` 返回拒绝。
- 会话语义：可在会话内切换 ask/write，切换立即落库且只影响当前会话；新对话回到 ask；非法取值按 ask。
- 授权边界：write + global 可改本人任意笔记；write + course 改他课笔记被拒；write + notebook 改其他笔记被拒。
- 写入安全：审核前正文 revision 不变；冲突返回 409；ask 模式无法产生建议记录。
- 前端：两个入口切换控件状态随会话保持；刷新后状态与落库一致。
- 运行隔离测试库覆盖上述用例；本轮不接真实付费模型、不使用真实用户资料。
