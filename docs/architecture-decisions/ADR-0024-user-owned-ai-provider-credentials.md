# ADR-0024 用户自有 AI 服务凭据

决策审核状态：Accepted（项目维护者于 2026-12-14 批准）。实现状态：代码与隔离测试已完成；生产 Secret 配置、生产数据库迁移和真实 Provider 测试未执行。后续专项补齐了会话标题请求级超时、Agent SSE 流式 Provider 上下文、`llm` 路线正文生成的个人 Provider 选择，以及连接测试响应校验与有限分类。

## 背景

当前 AI 配置主要由 Backend 进程级设置提供。`apps/backend/app/ai/deepseek.py` 创建客户端时默认读取全局设置；`apps/backend/app/core/identity.py` 在模型调用入口执行主体访问策略和用量校验。此前分支上的用户 Provider 兼容层已经移除，不能据旧设计假定按用户隔离已经存在。

用户希望在账户设置中配置自己的服务商及 API Key。若只增加前端表单，或复用可写 `.env` 的管理员设置接口，会造成用户间共享、权限扩大或用户端点收到系统凭据的风险。聊天、文档处理、笔记生成、问答、Embedding 和 Worker 的调用入口也并非单一同步链路。

当前分支的代码证据：

- `apps/backend/app/api/v1/conversations.py` 的普通消息路由先核对会话及资料归属，再调用 `send_conversation_message`；`apps/backend/app/services/assistant_execution.py` 将课程会话交给 `app.ai.orchestrator.run_answer`，Notebook 会话则调用另一条 `run_notebook_answer` 链路。
- `apps/backend/app/ai/orchestrator.py` 的两条课程回答分支都直接创建全局 `DeepSeekClient()`。客户端默认读取 `apps/backend/app/core/config.py` 的进程级密钥、端点和模型。
- Agent SSE 经过 `apps/backend/app/api/v1/agent.py`、`services/agent_execution.py`、`ai/agent_loop.py`；文档处理由 Worker 执行。它们不是普通课程会话的同一调用链。
- `apps/backend/app/core/identity.py` 从 Gateway 签名建立当前主体，并在 AI 请求入口执行认证、限额策略；`user_principals` 是业务侧身份表，认证用户数据由 Gateway/Better Auth 管理。
- `apps/backend/app/api/v1/config.py` 与 `core/settings_store.py` 管理进程级 Provider 配置。`apps/backend/tests/test_settings_security.py` 验证普通认证用户不能通过管理接口配置或探测 AI Provider。此接口不能直接改作用户凭据 API。
- `DeepSeekClient` 可接收显式 `Settings` 快照，但调用仍经过 AI 访问策略、处理预算和 Provider 审计。因此 BYOK 要明确认证、用量与成本归属，不能只替换 HTTP Authorization 头。

## 决策提案

采用显式的用户自有凭据（BYOK）配置，系统托管 Provider 与 BYOK Provider 保持两套不可混用的凭据来源和端点策略。实现按垂直链路分阶段，但最终范围需覆盖产品中显示为使用用户 Provider 的所有 AI 调用点。可先交付普通课程聊天切片；未接入的能力须明确标示仍使用系统 Provider，不能把这一切片描述为账户级模型服务已完整实现。任何密钥持久化代码须在 Proposed ADR 审查通过后再开始。

配置归属以经 Gateway 签名并由 Backend 验证的当前 `principal_id` 为准。浏览器不得提交或覆盖归属 ID。每个查询、更新、测试和删除都在同一请求主体下校验记录所有权；响应只包含 Provider 元数据、模型、启用状态、Key 是否配置及脱敏标记，不返回原始密钥或密文。

可恢复的 API Key 使用版本化 AEAD 加密（建议 AES-256-GCM），关联记录 ID、主体 ID 和 Provider 类型作为附加认证数据。Nonce 每次加密随机生成且不可复用。主密钥通过独立部署 Secret 注入，不与业务数据库或备份同存；缺失、无效或版本不支持时必须 fail closed。不得将凭据写进 `.env`、浏览器持久化存储、审计载荷、日志、异常文本或任务参数。

首版只允许代码内登记的可信 Provider 类型及官方 HTTPS 端点。服务端固定主机和协议，禁用跨主机重定向，设置连接/读取超时及响应上限；所有 DNS 解析和连接策略不得允许访问 loopback、私网、链路本地或云元数据地址。暂不允许任意用户 URL。系统 Provider 只可连接系统可信端点，绝不向用户选择的地址发送系统 Key。

Provider 配置测试和实际请求使用同一端点策略与同一用户凭据。用户 Provider 失败时不得静默回退系统凭据或其他 Provider；用户界面明确当前生效来源及供应商侧计费责任。连接测试应限流并告知可能产生供应商费用。

异步任务不得把明文 Key、密文或浏览器传入的 Provider 快照放入 payload。进入异步功能前，需确定主体快照、Provider 选择和更新/删除对进行中任务的语义；Worker 重新验证主体状态与任务所有权后，再按主体读取凭据。未设计完成的 Worker 功能不得宣称支持 BYOK。

删除凭据与账户注销需在事务及清理流程中处理；密钥轮换使用 `key_version`，支持从旧版本解密后重加密。数据库备份只有密文，密钥轮换和灾难恢复需使用独立 Secret 的受控备份流程。

## 实施范围

- 已接入用户级配置 API、AES-GCM 密钥存储/轮换及元数据接口；主体以 Backend 验证的 Gateway principal 为准。
- 已覆盖个人设置界面明确标出的课程文本对话、Notebook 答疑、智能助手/Agent（含 SSE 流式阶段）、Notebook 正文生成（含 `llm` 路线正文阶段）、会话标题、选区修订、测验判定和知识森林关系生成；持主体上下文的后台默认客户端按任务 owner 读取凭据。资料直读/解析、培养方案导入、Embedding、联网检索及源处理阶段的显式 Provider 快照仍使用各自系统配置，界面已明确标注。
- Provider 只允许 OpenAI 和 DeepSeek 固定官方 HTTPS 端点；用户模型调用关闭环境代理并禁用重定向。处理预算与审计保留系统费用归属区分，失败不静默回退。
- 不新增套餐、额度购买或计费系统；保留主体认证、限流和反滥用策略。供应商侧费用由用户承担，系统成本审计不能把 BYOK 请求记成系统付费调用。

## 已落实的实施约束

- 每主体每 Provider 一条配置；Key 仅在服务端内存短暂处理，响应仅返回配置状态。
- 缺失/无效/未知版本密钥与认证标签错误均 fail closed；离线轮换命令在单一事务中重加密。
- Provider 测试限流、限时、限制响应读取量并提示潜在供应商费用；请求不跟随重定向、不使用系统代理。
- 生产平台 Secret Manager/KMS 对接与密钥灾备由部署方提供；代码不会自行生成或持久化主密钥。

## 影响与回滚

涉及 Web 账户 Feature/API、Gateway 认证代理契约、Backend 主体上下文、配置服务、数据库模型与 PostgreSQL 迁移、AI 客户端和聊天调用方。跨模块实施应先审查调用路径和迁移策略，再拆分垂直切片。

回滚时先关闭用户 Provider 入口及调用选择，恢复系统 Provider 路径；凭据表采用新增迁移，不修改已发布迁移。删除凭据数据需遵照账户删除及备份保留策略，不能在代码回滚时无审计地清空。解密 Secret 丢失会令密文不可用，应提供明确恢复或删除流程，不能降级明文。

## 验收要求

- 主体 A 无法读、改、测或删主体 B 的配置；数据库中不出现明文 Key。
- API 响应、日志、错误、审计和异步 payload 均不泄漏 Key。
- 无加密 Secret、未知版本、认证标签错误时 fail closed。
- 用户端点不能接收系统 Key；首版请求只能到固定 HTTPS 官方端点，跨域重定向和私网解析被拒绝。
- BYOK 失败不回退另一凭据；配置测试与真实调用均受用户主体和 AI 使用策略约束。
- Gateway/Backend 集成在隔离 PostgreSQL 测试库验证；前端测试覆盖添加、更新、删除、密钥替换及错误状态。
- 真实供应商测试只有在明确获准提供测试密钥并接受潜在费用后执行；自动化测试使用假 Provider，不产生真实费用。

## 当前状态与下一步

实现已加入隔离 PostgreSQL schema、凭据加密/隔离/换钥、固定端点测试和 Worker owner 上下文验证。发布前必须由部署方注入独立 Secret、迁移业务数据库并验证多实例共享文件存储；没有真实供应商凭据时不做付费调用。
