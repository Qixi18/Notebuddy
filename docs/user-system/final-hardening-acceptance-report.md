# 用户系统最终收尾与验收记录

日期：2026-12-08  
分支：`feat/auth-database`  
基线：`e948376b9c6f9fc9bc84df3a68c6122e7882c622`  
状态：本轮按用户要求中止开发和测试；不得视为最终验收完成。

## 修改总览

- `.github/workflows/ci.yml`：PostgreSQL Backend Job 安装 Node.js 22.23.4 并在 pytest 前执行 Web `npm ci`，使 KaTeX 公式检查拥有 Web 依赖。
- `apps/backend/app/services/account_deletion.py`、`account_claim.py`、`workers/runner.py`：领取时返回不可变租约对象；worker 使用领取时的 token；heartbeat、状态完成和重试操作带有效期及 CAS；认领文件清理不再从数据库读取并借用新 worker 的 token。
- Backend 认领与注销测试增加过期租约接管、旧 token 拒绝和旧 worker 不得删除资源文件的覆盖。
- `apps/backend/app/db/models.py`、`forest_models.py` 与 `test_pg_migrations.py`：ORM owner/principal_version 非空、主体外键与已发布 PostgreSQL 约束对齐。未新增迁移、未修改历史迁移。
- `identity.py`、`principal_registry.py`、`ownership.py`：local 直连在无强制身份且未配置 Gateway 密钥时绑定已登记主体 `notebuddy-local-single-user`；配置签名密钥后缺失或错误签名不回退；所有持久任务必须有有效 owner/version。
- `AuthPages.tsx`：认领 eventId 按用户保留在 sessionStorage；超时暂停自动查询并提供手动查询；终态保留并展示；轮询与手动查询共享在途请求锁。Web 测试覆盖刷新恢复、超时、手动查询、用户隔离、终态与轮询停止。
- `ADR-0028-local-single-user-principal.md` 记录本地身份策略为 Proposed；架构文档同步了主体和归属边界。

## 并发安全

- 注销与认领都将 worker 获得的 lease token 原样传递到执行、心跳和终结状态 CAS。
- 心跳只续有效且未过期的租约；CAS 失败会停止后续执行。认领文件清理要求与调用方传入 token 完全一致。
- 注销仍先持久化文件清理台账，再幂等删除文件；认领继续使用逐项 AccountClaimItem 台账和最多 100 条的批次。
- 已执行的目标测试：注销/认领 worker 与 ORM 相关测试 `16 passed, 3 skipped`；认领 manifest、主体、资源归属及 DeepSeek 文件测试 `55 passed`。完整 Backend 回归被用户中止，存在失败标记，未得到最终摘要，因此不能宣称全量通过。

## 数据库与身份

- 未新增迁移；模型约束核对基于已发布 PostgreSQL 迁移。未修改 0001–0013。
- `scripts/postgres-local.ps1 -Check` 曾通过，确认本地独立业务/认证库及测试库连接；本轮结束时由 `pg_ctl` 正常停止了项目本地 PostgreSQL 实例。
- local 直连主体策略见 Proposed ADR-0028；shared、强制身份和已配置签名密钥的请求必须通过有效 Gateway 签名。测试夹具显式建立 local 主体，不以 ORM 全局事件自动填 owner。
- 备份恢复流程未执行；不得据此宣称恢复验收通过。

## 测试结果

| 类别 | 实际命令/检查 | 结果 |
|---|---|---|
| Backend 定向 | `pytest -q tests/test_account_claim_manifest.py tests/test_deepseek_files.py tests/test_internal_identity.py tests/test_course_ownership.py tests/test_notebook_ownership.py tests/test_resource_ownership.py` | 55 passed；1 warning |
| Backend 租约/ORM 定向 | `pytest tests/test_account_deletion.py tests/test_account_claim_worker.py tests/test_pg_migrations.py -q` | 16 passed，3 skipped（一次较早定向运行） |
| Backend 全量 | `pytest -q`，设置 `NOTEBOOK_RUN_PG_TESTS=1` | 用户要求中止，约运行至 48%；已有失败标记，pytest 未输出最终汇总；失败总数未知 |
| Ruff | `ruff check app tests` | 通过（定向收尾运行） |
| Web 认领页 | `npm test -- tests/account-page.test.tsx` | 9 passed |
| Web 全量 | `npm test -- --run` | 538 passed，1 failed；失败为 `notebook-history-dialog.test.tsx` 的恢复后焦点返回断言 |
| Web 构建 | `npm run build` | 通过 |
| Gateway | `npm test` | TypeScript 构建通过；25 passed |
| Desktop | `npm test` | 主进程构建通过；3 passed |
| PostgreSQL 环境 | `scripts/postgres-local.ps1 -Check` | 通过；收尾时已停止项目实例 |
| Diff | `git diff --check` | 通过 |
| GitHub Actions | 未运行；未推送代码 | 未验证 |

## 遗留与审查边界

- Backend 全量测试被中止且中止前有失败；需在恢复开发时先按失败摘要逐项定位。
- Web 全量测试有 1 项焦点返回失败，尚未判定基线状态。
- PostgreSQL 备份/恢复、完整共享账户隔离、真实 Gateway 与 Backend 联合运行、CI Job 均未完成最终验收。
- ADR-0028 仍为 Proposed，等待维护者审查。
- 当前分支有未提交修改；没有提交、推送或合并。远端和 `main` 未修改。
