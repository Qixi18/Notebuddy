# 架构决策记录

本目录记录跨模块架构决定。只有经协作者明确审查的条目才可标为 `Accepted`；`Proposed` 是讨论中的基线，不是已批准的新计划。全局变化同步更新 README 架构公告、数据/API 契约、受影响测试和 PR 中的“全局架构变更（需跨 Agent 同步）”说明。

以下实施和自动验证文字按各 ADR 标注的历史提交、日期理解；代码可能已落地，但技术审查与真实材料、模型、浏览器验收仍是不同事项。当前提交的验证状态见 [验收记录](../acceptance.md)。ADR-0001 至 ADR-0004 均未在本次文档治理中改变决策状态，也没有仅因后续实现而标为 Superseded。

> **编号复用说明（2026-12-06 整理）**：本目录历史上出现过两次编号复用——`ADR-0010` 与
> `ADR-0012` 各有两个不同主题的文件。全部文件按「编号 + 标题」共存，**不重命名**，以免打断
> 既有链接与提交说明。新 ADR 从 `ADR-0018` 起使用未占用编号。
>
> 本节替代了 `fb577b8` 中遗留的未解决 Git 冲突标记（`<<<<<<<` / `=======` / `>>>>>>>`）；
> 冲突双方原有条目全部保留，未删除任何决策记录。

## 当前记录

- [ADR-0001：Notebook 正文权威源与资料处理边界](ADR-0001-notebook-document-source-of-truth.md) — Proposed，尚未审核。
- [ADR-0002：Notebook 核心架构整改路线](ADR-0002-verified-notebook-assistant-and-file-budget.md) — Proposed，A1/A2、B1/B2、C1/C2、S1–S8 有实现记录；自动回归已完成，真实材料/模型/浏览器及迁移恢复验收仍未完成。协作者审核前不能视为 Accepted。
- [ADR-0003：后端路由业务职责下沉](ADR-0003-service-layer-final-extraction.md) — Proposed，Notebook/Material 等 Service 下沉与对应自动验证已完成，等待技术把关者审查。
- [ADR-0004：剩余复杂路由用例的应用服务边界](ADR-0004-remaining-business-use-cases.md) — Proposed，`f52ced9` 基线上的会话/森林/知识/课程用例分层与自动验收已完成；真实资料、模型及浏览器人工验收仍有明确缺口，等待技术审查。
- [ADR-0005：标准资料处理的完整性与规模升级](ADR-0005-standard-document-completeness.md) — Proposed，标准路线页迭代、版面/OCR/矢量证据与无损分块方案；保持现有依赖方向和正文写入边界，无 schema 迁移。待技术审查，实际验证见验收记录。
- [ADR-0006：本地优先的 AI 增强资料处理](ADR-0006-hybrid-ai-document-processing.md) — Proposed，用户已批准实现方向；混合读页、紧凑教学草稿及统一批次缓存，正文/来源/预算边界保持，技术审查与真实材料验收分别记录。
- [ADR-0007：图片输入复用主模型配置](ADR-0007-primary-model-image-input.md) — Proposed，按用户要求移除独立视觉模型与强制预检；图片和文本共用主模型及价格，保留文件预算和旧接口兼容。
- [ADR-0008：移除每文件消费上限](ADR-0008-remove-file-spending-ceiling.md) — Proposed，按用户要求删除固定额度与超额拦截，保留用量审计和历史记录，无数据库迁移。
- [ADR-0009：简化资料读取与学习笔记生成](ADR-0009-simplify-document-ai-flow.md) — Proposed，按用户要求移除模型 JSON、公式评分和计价元数据门槛，保留资料/正文基本边界。
- [ADR-0010：恢复答疑过程可见性与 Notebook 编辑建议工具](ADR-0010-restore-agent-streaming-and-notebook-edit-suggestions.md) — Proposed，原编号 ADR-0005；因编号冲突调整为 ADR-0010，决策内容与状态不变。修订 ADR-0002 S2（P0-QA-02）“过程不可见”部分并保留其核验留档契约；等待技术把关者与原作者复核。
- [ADR-0010　DeepSeek 批量读取 PDF](ADR-0010-deepseek-pdf-batch-reading.md) — 历史试点，已由 ADR-0011 的原文件直读方案替代。
- [ADR-0011　DeepSeek 原文件直读](ADR-0011-deepseek-original-file-reading.md) — Proposed，Notebook 资料统一使用 Files API 直读。历史页级引用与原件继续可用。
- [ADR-0012　从本地 SQLite 迁移到 PostgreSQL，支撑云端多用户部署](ADR-0012-postgresql-cloud-database.md) — Proposed，按云端部署目标引入 `DATABASE_URL`、PG baseline 与备份后端抽象；租户与文件存储另立 ADR。**其“`create_all()` + `stamp head`”与“本地 SQLite 双跑”两条已被 [ADR-0019](ADR-0019-postgresql-migration-baseline.md) 修订。**
- [ADR-0012　Notebook 选区修订](ADR-0012-notebook-selection-revision.md) — Proposed，编辑器将单个内容块内的修改交给待审建议，复用现有来源范围、正文 revision/CAS 及历史。
- [ADR-0013　学习笔记的教学审读与公式渲染验收](ADR-0013-reviewed-notebook-generation.md) — Proposed，新 DeepSeek 任务对照资料审读正文，并用编辑器的 KaTeX 验收公式。
- [ADR-0014　笔记叶子预览保留完整公式](ADR-0014-leaf-preview-math.md) — Proposed，调整小节摘要的公式截取和显示。
- [ADR-0015　课程笔记本容量](ADR-0015-course-notebook-capacity.md) — Proposed，每门课最多接收 3 本有效笔记。
- [ADR-0016　小节藤蔓生成与定位](ADR-0016-notebook-vines.md) — Proposed，恢复正文提交后关联分析，并完善小节端点与预览。
- [ADR-0017　藤蔓叶片的显示上限与模型重要度](ADR-0017-vine-importance.md) — Proposed，限制画布叶片并保留完整关联，模型评估教学重要度。

### 用户系统（四阶段开发规划）

- [ADR-0018：桌面来源、打包与认证回调](ADR-0018-desktop-origin-packaging.md) — Proposed，裁决 Electron 打包版的运行来源、打包配置、深链回调与凭证通道；当前打包链路 7 项静态检查全 FAIL，见 [第一阶段证据](../development/phase1/desktop-runnability.md)。
- [ADR-0019：PostgreSQL 迁移基线与方言改写](ADR-0019-postgresql-migration-baseline.md) — Proposed，修订 ADR-0012 的 `create_all()+stamp` 与双跑条款；冻结已发布 36 个 SQLite revision，新建可复审 PG baseline。
- [ADR-0020：Gateway 认证边界与可信主体](ADR-0020-gateway-auth-boundary.md) — Proposed，Better Auth 唯一认证权威、Gateway 唯一公网入口、Backend 只信任内部主体凭据并默认拒绝未分类私人路由。
- [ADR-0021：业务归属与 owner 隔离](ADR-0021-ownership-isolation.md) — Proposed，私有根对象加 `owner_id`、查询带 owner 谓词、跨主体返回 404、未归属数据视为 legacy；课程切片已实施。
- [ADR-0022：异步任务身份上下文与提交栅栏](ADR-0022-worker-task-identity-and-fencing.md) — Proposed，持久任务绑定 owner 与主体生命周期版本，Worker 在 claim、外部调用和提交前复核；待技术把关者审查。
- [ADR-0023：匿名账户认领与业务数据转移](ADR-0023-anonymous-account-claim.md) — Accepted（2026-12-06，维护者确认按提案继续实施）；定义源/目标双边证明、认证 outbox/业务 inbox、owner manifest、冻结与逐项对账。
- [ADR-0024：SQLite 历史数据按显式主体映射导入 PostgreSQL](ADR-0024-explicit-owner-postgresql-import.md) — Proposed，迁移工具要求逐主体映射、FK 归属解析、owner 隔离文件路径、源快照 dry-run 和幂等续跑；需数据库/运维审查及隔离演练。
- [ADR-0025：跨队列 Worker 并发与主体配额](ADR-0025-worker-concurrency-policy.md) — Proposed，四类用户任务共享 PostgreSQL 策略行锁及全局/主体并发上限；公平 FIFO 与真实多 Worker 竞争仍待后续决策和隔离验收。
- [ADR-0026：邮箱 OTP 与阿里云 DirectMail](ADR-0026-email-otp-and-directmail.md) — Proposed，沿用 Better Auth 认证存储，以 6 位邮箱验证码支持注册验证、免密登录和密码重置；更改邮箱保留原邮件链接流程，真实 DirectMail 与 PostgreSQL 验收待完成。
- [ADR-0027：仅 PostgreSQL 应用运行时](ADR-0027-postgresql-only-runtime.md) — Proposed，Backend 与 Gateway 都必须配置 PostgreSQL，退役 SQLite 运行时及回退路径，改造备份和测试。
- [ADR-0028：本地单机固定业务主体](ADR-0028-local-single-user-principal.md) — Proposed，仅无 Gateway 信任配置的 local 直连模式使用已登记固定主体；签名失败、强制身份与 shared 模式均失败关闭，无数据库迁移。

## 状态含义

- **Proposed**：记录现状或待审核决策，不代表批准实施。
- **Accepted**：由审查者明确接受并记录日期。
- **Superseded**：被后续 ADR 取代，保留历史上下文。
