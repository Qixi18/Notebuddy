# ADR-0023：匿名账户认领与业务数据转移

状态：**Accepted**（2026-12-06，维护者确认按提案继续实施）。依赖 [ADR-0019](ADR-0019-postgresql-migration-baseline.md)
的认证/业务 PostgreSQL 迁移线、[ADR-0020](ADR-0020-gateway-auth-boundary.md)
的 Better Auth 会话权威、[ADR-0021](ADR-0021-ownership-isolation.md) 的 owner 解析规则，
以及 [ADR-0022](ADR-0022-worker-task-identity-and-fencing.md) 的主体版本和 Worker 栅栏。

## 背景与当前证据

- Better Auth anonymous 插件已配置 `disableDeleteAnonymousUser: true`；邮箱密码注册及验证、
  会话、密码重置均由 Better Auth 管理。现有 Gateway 没有账户认领 API 或认领授权存储。
- Backend 有 `user_principals`，`courses.owner_id` 和 `notebooks.owner_id` 是业务归属根；
  Material、Conversation、Asset、森林等资源通过课程、Notebook、链接或关系推导 owner。
- `current_owner_id()`、`notebook_owner_id()`、`material_owner_id()`、
  `conversation_owner_id()` 和 `asset_owner_ids()` 是现存归属解析入口。转移若遗漏任何
  根、子记录、链接、文件或异步任务，会造成源/目标看到不完整数据或跨用户暴露。
- Gateway 认证数据库和 Backend 业务数据库是分离边界，跨库没有共同原子事务。
  当前没有 claim/deletion/outbox/inbox 表，也没有 `UserPrincipal.status_version`。
- [用户系统执行文档 §7.3–7.4](../../../Notebuddy开发与ChatGPT的交流信息/Notebuddy_用户系统完整构建开发执行文档_v2.0.md)
  要求分别证明源匿名会话与目标正式账户、单次授权、明确预览和确认、幂等账本、冻结、
  持久事件投递、资源逐项转移和完成对账；成功创建新邮箱账号不能等同于认领完成。

## 决策

### 1. 双边证明和一次性授权

1. 源主体只能从 Gateway 当前有效匿名 Session 解析，客户端不得提交可信 `source_owner_id`。
2. Gateway 在认证 PostgreSQL 持久化一次性授权：源主体、源 Session 引用、签发/过期时间、
   状态及后续目标绑定；不存原始 Session token 或明文可重放 bearer。Session 撤销、源身份
   改变或授权过期时，授权失效。
3. 目标必须是已验证的 Better Auth 正式用户 Session。授权只能绑定一个目标；需重新证明
   源会话的操作不得用目标登录状态替代。授权不经 URL 参数、localStorage 或日志传递。
4. Gateway 在目标已验证后向 Backend 提供服务端签名的授权事实。Backend 验证签名、有效期、
   `authorization_id` 唯一性及 source/target 与当前请求主体的匹配；不信任浏览器携带的
   source ID 或授权状态。

### 2. 认证库与业务库的可靠交接

- Gateway 认证库增加 `claim_authorizations` 与 `auth_outbox`；Backend 业务库增加
  `account_claims`、`account_claim_items` 和 `auth_inbox`。两边均用唯一事件 ID/授权 ID
  约束幂等，保留投递次数、最近错误码及更新时间，不复制凭据或正文。
- 用户明确确认预览后，Gateway 在单个认证库事务里消费授权并写 outbox；未写入 outbox
  的已消费授权不可被报告为“已开始”。投递可能至少一次，Backend inbox 与 claim 创建
  必须幂等；认证状态通过可重试的完成事件/对账回传，不假设跨库事务。
- 同一 source 只允许一个非终态 claim；`idempotency_key` 与规范化 `request_hash` 唯一。
  同键同请求返回原任务，同键不同请求返回 409。不能重放授权为不同目标建立第二个任务。

### 3. Owner 转移和可恢复状态机

- 业务账本至少记录 claim ID、source/target、状态、授权 ID、幂等键、manifest 版本/摘要、
  错误码、创建/更新时间及终态时间。逐资源 item 记录类型、ID、原/目标 owner、预期引用或
  哈希、处理状态；不复制资源正文到账本。
- 状态按 `pending → frozen → transferring → reconciled → completed` 前进；可取消只允许在
  未发生不可逆变更时进行。可恢复失败进入 `failed_retryable`；无法自动证明完整性进入
  `manual_review` 并保持安全冻结。每次状态更新校验合法前态和主体生命周期版本。
- 在单个业务 PG 事务中锁定 source/target 主体并冻结 source，拒绝其新业务写入。Worker
  停止或隔离 source 的在途任务；不得在 owner/version 栅栏生效前开始转移。冻结、认领、
  注销互斥。
- 转移以版本化 manifest 列举 owner 根与关联闭包：课程、未绑定/已绑定 Notebook、
  资料、正文/修订、附件/Asset 与 NotebookAsset/cover/revision 引用、会话与证据、知识/测验/
  森林记录、上传批次/生成输入及任务。实际清单须由 ORM 外键图、owner resolver、文件
  storage key 和 worker 输入逐项生成并审查；发现共享或冲突链接时不得猜测归属。
- 保持现有业务 ID、正文 `document_json`、revision/CAS、软删除状态、storage key 与文件字节；
  仅在 item 级断言其当前 owner 仍是 source 后转 owner/关系。不得复制正文再覆盖，不移动
  物理文件，除非后续独立决策证明必要并加入哈希验证账本。
- 每一批转换与对应 item 状态在同一业务事务提交。重试先检查已完成 item 的 owner、引用和
  哈希；符合目标则幂等继续，不一致则转 `manual_review`，不得静默回滚或重复复制。
- 所有 item 及全局对账成功后，写业务 `completed` 与完成 outbox；Gateway 收到幂等完成事件后
  撤销 source Sessions 并将源身份退休。对账失败不得让 source/target 同时对同一数据可写。

### 4. 预览、额度与账户体验

- 预览只返回按资源类型聚合的数量、容量、冲突数量、在途任务、估算处理状态和短有效期；
  不泄露原件名、正文、文件路径、邮箱或 source Session 信息。确认时要求预览 manifest
  摘要仍与当前数据一致，否则返回 409 并要求重新预览。
- 目标现存资源保留。课程/Notebook 名称冲突只建立可解释的映射/重命名，不覆盖正文或把
  目标数据迁回源。quota 的 used/reserved 历史不清零；容量不足在预览明确列出且不能删源数据。
- UI 始终显示当前主体与来源保留状态；授权、目标认证、确认和异步迁移为明确步骤。只有
  reconciliation 与源 Session 撤销均成功后才显示“认领完成”。取消或断线时，用户可回到源
  Session 或在有限有效期内恢复状态；不得让普通目标 Session 获取 source 的旧权限。

## API 约束

按执行文档建议的能力实现：匿名主体建立授权；已验证目标预览；目标确认后 202 创建任务；
源/目标查询状态、在安全点取消、幂等重试。最终 URL 与 DTO 在实现前写入 `docs/api.md`。
所有读取按 source/target owner 授权，其他主体统一 404。Gateway 专用内部接口须有独立签名
和重放防护，不通过普通 Backend 代理头暴露。

### MVP 浏览器授权承接

2026-12-07 的 MVP 实现以 Gateway 限定路径的 `HttpOnly` 授权 Cookie 承接跨登录流程；授权 ID 不进入 JSON、URL、`localStorage` 或日志。Cookie 有效期不超过授权和源 Session 的有效期。本地同源 Web 使用 `SameSite=Lax`；shared 部署和 `app://notebuddy` 使用 `Secure; SameSite=None`，写请求仍受 Gateway Origin 白名单校验。预览和确认从 Cookie 读取授权，确认被接受后清除 Cookie。打包 Electron 中 Cookie 分区、真实 PostgreSQL 和完整生产认领仍需独立验收。

## 迁移与回滚

- 不改写 SQLite 已发布迁移或 PostgreSQL `0001_pg_baseline`；通过新的 PG revision 建表及
  索引。SQLite 本地开发使用独立兼容 revision/表结构，不把 PG DDL 伪装成 SQLite 验收。
- 回滚只能在没有活跃 claim 时停止 worker、保留账本/outbox/inbox 和源数据后执行；不删除
  已有 item，不以 downgrade 或重放授权恢复数据。已部分转移的 claim 先按账本补偿或人工处理。
- 本 ADR 接受前不得创建这些持久表、开放公网端点或提供 UI 以启动正式数据认领。

## 验收

- 源/目标身份四种组合、过期/撤销/重放授权、不同目标绑定、并发确认及幂等键冲突测试。
- 认证 outbox 在提交、网络断开、重复投递、进程退出后可恢复；业务 inbox 不重复创建或转移。
- 四主体资源矩阵覆盖根、子记录、文件、检索索引、全部 Worker 输入/输出；至少一条注入失败覆盖冻结、部分 item 提交后恢复、hash/owner 冲突和 manual review。
- 完成时对照迁移前 manifest 核对对象数、ID/外键、附件哈希、正文规范化哈希、revision/CAS、软删除、关系双端、任务和额度历史；目标读写成功，源会话失效，其他主体不可见。
- SQLite 回归、真实隔离 PG 迁移/事务/并发/故障恢复、Gateway 认证集成及 Web/Electron 用户旅程分别记录；SQLite 或 Mock 不能替代 PG/真实安装包 Gate。

## 待审查问题

1. Gateway 授权凭证的浏览器/桌面跨验证生命周期如何承接，同时满足 ADR-0018 的 Electron Cookie/回调约束？
2. owner manifest 是否应显式列全全部用户域表，如何处理共享 Asset 与历史 `owner_id IS NULL`？
3. Backend 与 Gateway 的完成事件使用何种内部身份/签名密钥轮换方式？
4. 未验证或目标账号容量不足时，源匿名数据的保留期与用户恢复策略为何？
5. 在 AUTH-011 未实现前，如何确保冻结中的四类 Worker 任务达到安全点并阻止迟到提交？

维护者于 2026-12-06 确认按本提案继续实施。实现仍须解决上述待审查问题，并依赖的 ADR-0019/0020/0021/0022 决策未被接受前，不得宣称生产认领流程通过验收。
