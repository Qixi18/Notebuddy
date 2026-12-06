# ADR-0020：Gateway 认证边界与可信主体

状态：**Proposed**。本 ADR 只裁决「谁认证、谁转发、后端信任什么」；
桌面来源见 [ADR-0018](ADR-0018-desktop-origin-packaging.md)，数据库与迁移线见
[ADR-0019](ADR-0019-postgresql-migration-baseline.md)。技术审查前不实施、不标 Accepted。

## 问题

当前系统是单用户本地形态：**没有认证，也没有任何身份列**。后端直接对外暴露
`/api/v1`，任何能建立 TCP 连接的一方都可以读写删全部数据、上传文件、消耗模型预算。
开放多用户服务前，必须先确定认证权威、可信主体传递方式，以及“默认拒绝”的落点。

## 现状证据（`feat/auth-database` @ `b562980`）

由 [第一阶段路由矩阵](../../docs/development/phase1/routes-matrix.md) 与独立 grep 核对：

- **无身份模型**：`user_id`/`owner_id`/`tenant_id`/`principal` 全库 **0** 命中；
  业务“owner”只是课程/Notebook 的包含关系（`Notebook.course_id`、`NotebookAsset.is_owner`）。
- **无认证依赖**：后端共 **160 处 `Depends(...)`，全部是 `Depends(get_db)`**，非 `get_db` 为 **0**。
  没有任何 `HTTPBearer`/`Security`/Cookie/Session 中间件。
- **`Authorization` 11 处全部是出站**：`ai/deepseek.py`、`retrieval/embedding.py`、
  `web_search/tavily.py`、`document_processing/*` 等调用外部 Provider 时携带的 Bearer。
- **CORS 阻断凭据**：`apps/backend/app/main.py:33-39` `allow_credentials=False`，
  `allow_headers` 不含 `Authorization`，`allow_origins` 仅 `localhost`/`127.0.0.1:5173`。
- **唯一类凭据不可靠**：`X-Notebook-Settings-Token` 仅保护 settings 写入，且**可选**；
  `NOTEBOOK_ALLOW_SECRET_WRITE` 默认为 `true`（`core/settings_store.py:96`），
  即默认允许匿名改写 Provider 密钥。
- **接口面分类（提议值，待裁决）**：170 个操作中 2 公开、16 运维/管理、**152 私人**；
  另有 **74** 个操作路径内不含 `course_id`/`notebook_id`。
- **绑定是脚本约定**：`127.0.0.1` 只由 `scripts/dev.ps1` 与 README 约定，代码不校验对端地址。

## 决定

1. **Better Auth 是唯一密码与 Session 权威。** 不在 FastAPI 另建密码/Session；
   用户标识按不透明字符串处理，不假设 UUID。
2. **Gateway 是唯一公网入口。** Backend 只监听内网/回环，且**只信任 Gateway 注入的内部凭据**：
   `X-NB-Internal-Principal` + 共享密钥（或 mTLS）+ 时间戳 + 主体状态；
   缺失/伪造/过期一律 401。
3. **丢弃客户端原始身份输入**：Gateway 在转发前删除客户端携带的 `Authorization`、
   `Cookie`、任何 `X-NB-*` 头，再注入服务端验证过的 principal。
4. **默认拒绝**：Backend 增加全局身份依赖；**未标注分类的私人路由一律 401**，
   公开路由必须显式登记白名单。分类以第一阶段矩阵为起点，逐条裁决。
5. **认证不可用返回 503，不降级游客。** 断库、认证服务异常、配置缺失都不得自动
   创建匿名身份，也不得退回“无身份放行”。
6. **游客必须由显式动作创建**（Better Auth 匿名身份），并与正式账户共用**同一套** owner 机制；
   游客过期与认领流程另立实现任务。
7. **运维接口单独分类**：`settings`、`config/*`、`backups/*`、`diagnostics`、`provider-calls`
   对普通用户 **403**，可由服务端配置为禁用；不得依赖前端隐藏入口。
8. **代理契约**：header allowlist；SSE 必须逐帧直通（不缓冲、不压缩）；
   multipart 透传；Gateway 统一 401/403/503 错误体，便于客户端区分“未登录”与“服务不可用”。

## 依赖与边界

- 依赖 [ADR-0019](ADR-0019-postgresql-migration-baseline.md) 的认证表迁移线与 PG 实例；
- 依赖 [ADR-0018](ADR-0018-desktop-origin-packaging.md) 的桌面来源与回调通道；
- **不改变**正文 `document_json`、revision/CAS、DocumentIR、软删除与 Worker 状态机；
  认证只决定“谁在请求”，owner 列与查询隔离按阶段三单独落地。

## 兼容与回滚

- 开发期可保留“无身份模式”，但必须由显式环境变量开启，**默认关闭**；
- Gateway 可先只做认证与透传（不启 owner 校验），再分阶段打开隔离；
- 回滚：移除 Gateway 前置、Backend 回到回环直连，仅限开发环境；
  生产环境不允许“无认证 + 公网”。

## 验证

- **失败关闭**：伪造/过期/缺失内部头 → 401；直连 Backend → 拒绝；认证库断开 → 503
  （且**不**创建游客）。
- **隔离**：A/B/G1/G2 四种主体在真实 PG 中各自建课程、未绑定 Notebook 与附件；
  列表、ID 猜测、下载、改绑、正文保存均不得跨主体。
- **代理协议**：SSE 逐帧到达（不能整段缓冲）；multipart 上传带自定义头成功；
  204/大文件 Range 语义正确。
- **CSRF/Origin**：跨源写请求被拒绝；`allow_credentials` 与 Cookie `SameSite` 组合符合桌面来源。

## 风险

- **Cookie + `app://` 来源**：桌面端的安全 Cookie/分区行为必须实测，不能按浏览器文档推断。
- **默认拒绝配置错误会导致全站 401**——需要“被拒路由”日志与可观测性。
- Gateway 若缓冲 SSE，前端 30s 空闲超时会误判为断线（现有 `agentStream` 行为）。
- 代理层若不加限流，匿名游客可放大模型费用。

## Spike 实测结论（2026-12-06，better-auth 1.7.29）

用真实 `auth.handler`（内存 SQLite）跑通后确认以下行为，**取代此前按文档的推测**。
复现：`apps/gateway/scripts/better-auth-spike.mjs`（`node scripts/better-auth-spike.mjs`）。

| 问题 | 实测结果 | 对本方案的影响 |
| --- | --- | --- |
| 匿名身份形态 | 邮箱为 `<随机>@anonymous.placeholder.invalid`（可用 `emailDomainName` 改），`user.isAnonymous = true` | 不可把匿名邮箱当作真实邮箱；限额与清理按 `isAnonymous` 判定 |
| Origin/CSRF | 未信任 Origin → `403 INVALID_ORIGIN`；**缺少 Origin → 200（放行）**；`app://notebuddy` 加入 `trustedOrigins` 后 → 200 | 必须在 Gateway 侧强制 Origin 校验，不能只依赖 Better Auth；桌面来源必须显式登记 |
| `onLinkAccount` | 匿名会话下 `sign-up/email` **触发**，参数为 `{ anonymousUser: { user }, newUser: { user } }` | 可在其中记录关联事实，但**不得**在其中搬文件（规划 §5.2） |
| 关联后匿名身份 | **默认自动删除**匿名用户，其会话随即失效（`get-session` → `null`） | 与规划“取消/稍后认领保留源”冲突；实现认领流程必须设 `disableDeleteAnonymousUser: true` 并自行管理生命周期 |
| 匿名删除开关 | 插件提供 `disableDeleteAnonymousUser`、`generateName`、`generateRandomEmail`、`emailDomainName` | 认领/注销状态机需显式选择这些参数，不能吃默认值 |
| 会话撤销 | `sign-out` → 200，随后 `get-session` 为 `null` | 退出与账号切换可依赖该语义 |

**由此追加两条决定**：

8. 匿名插件必须显式配置 `disableDeleteAnonymousUser: true`，由我们的认领/注销状态机
   决定何时删除源身份；不得依赖默认的“关联即删除”。
9. Gateway 对携带 `Origin` 的请求做白名单校验（ADR-0018 的 `app://notebuddy` 与 Web 来源），
   并对**缺失 Origin** 的浏览器式请求保持默认拒绝；服务间调用改用可信内部路径，不复用浏览器入口。



## 待裁决参数

邮件服务商与发信域名、OTP/Session 时限、游客保留期与额度、限流阈值、
内部凭据用共享密钥还是 mTLS、是否引入独立 admin 角色。
