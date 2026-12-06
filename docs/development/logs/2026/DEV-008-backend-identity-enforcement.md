# DEV-008：后端内部主体校验与默认拒绝

## 任务与基线

- 日期：2026-12-06
- 需求/背景：[ADR-0020](../../../architecture-decisions/ADR-0020-gateway-auth-boundary.md) 决定 2/3/4；
  关闭 DEV-007 记录的「直连 Backend 可绕过 Gateway」缺口。
- 验收目标：开启强制模式后，直连与伪造签名一律 401；经 Gateway 的正常请求 200；
  公开路径（健康检查/文档）不受影响；本地单机默认行为不变。
- 修改等级：L2（新增中间件与配置；不改 schema、迁移、正文契约）。
- 分支与起始 SHA：`feat/auth-database` @ `29720c1`
- ADR：ADR-0020（Proposed）

## 方案与实现

- `apps/backend/app/core/identity.py`（新增）：
  - `Principal(id, kind)`；`sign_principal` / `verify_principal`：HMAC-SHA256，
    载荷 `<principal>.<kind>.<timestamp>`，60 秒时间窗，`hmac.compare_digest` 常数时间比较，
    kind 仅允许 `user` / `anonymous`。
  - `IdentityMiddleware`：默认拒绝。`NOTEBOOK_REQUIRE_IDENTITY=true` 时，非公开路径缺少有效主体 → 401；
    公开路径 `PUBLIC_PATHS`（`/`、`/api/v1/health`、`/docs`、`/redoc`、`/openapi.json`）放行；
    `OPTIONS` 放行以免阻断 CORS 预检；主体写入 `request.state.principal` 供后续读取。
  - 环境变量在**请求期读取**，便于测试与热更新。
- `apps/backend/app/main.py`：先注册 `IdentityMiddleware`、后注册 `CORSMiddleware`
  （Starlette 中最后加入者最外层，保证预检先被 CORS 处理）。
- `apps/backend/tests/test_internal_identity.py`（新增）：14 条用例覆盖签名、篡改、过期、
  未来时间、缺头、空密钥、非法 kind、非数字时间戳、中间件强制、伪造签名、公开路径豁免、
  预检豁免、默认关闭。
- `.env.example`：新增 `GATEWAY_INTERNAL_SECRET`、`NOTEBOOK_REQUIRE_IDENTITY` 说明。
- 未改动：数据库、迁移、API schema、正文/CAS、Worker。

## 验证（真 FastAPI + 真 Gateway）

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| Ruff | `ruff check app/core/identity.py app/main.py tests/test_internal_identity.py` | All checks passed | — |
| 单元测试 | `pytest tests/test_internal_identity.py -q` | **14 passed**，exit 0 | — |
| **直连无凭据** | 真后端 `NOTEBOOK_REQUIRE_IDENTITY=true`，`GET /api/v1/courses` | **401** | 未开强制模式时仍为 200（保留开发） |
| **直连伪造签名** | 同上，带全零签名 | **401** | — |
| 公开路径 | `GET /api/v1/health` | **200** | — |
| **经 Gateway** | Gateway(8095, 单用户) → 后端(8020) `GET /api/v1/courses` | **200 `[]`** | 单用户模式是认证接入前的开发开关 |
| 伪造主体经 Gateway | 携带 `x-nb-internal-principal: attacker` | 被剥离后 200（健康检查） | — |
| 后端全量回归 | `pytest -q`（apps/backend） | **764 passed, 4 skipped**，exit 0，243.83s | 默认关闭强制模式，故单测与既有用例不受影响 |

## 结果与交接

- 已完成：内部签名校验、默认拒绝中间件、公开路径白名单、预检豁免、配置文档、
  真后端 + 真 Gateway 的端到端证据。
- 遗留问题/风险：
  1. **Better Auth 未接入**：Gateway 的单用户模式仍是开发专用；生产必须 `false` 并删除该路径。
  2. **默认关闭**：若部署忘记设 `NOTEBOOK_REQUIRE_IDENTITY=true`，会回到无认证状态。
     服务端部署清单必须包含该项；后续可改为「存在密钥即强制」。
  3. **主体未落库**：`request.state.principal` 尚未用于 owner 过滤或 `user_principals` 初始化
     （第二阶段）。
  4. 未覆盖：多实例密钥轮换、时钟漂移容差、请求取消/超时下的中间件行为。
- 下一步：`user_principals` 主体表与 `GET /api/v1/identity`、未分类私人路由的逐条分类；
  或先做 Gateway 接入 Better Auth（需 PG）。
- PR：无
- 提交状态：已提交（本地）
