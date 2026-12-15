# 本地运行与备份操作

## Shared 多用户部署检查

共享部署的必填变量、Compose 注入值、TLS/Origin 与双库初始化以[部署说明](deployment.md#共享部署配置清单)为准。本页只记录本地运行、迁移、备份和恢复操作；共享环境的 Backend/Worker 启动时检查业务库 schema head，不自动升级。

PostgreSQL Worker 可按部署平台横向运行多个相同版本进程；四类用户任务使用 PostgreSQL 行锁 `SKIP LOCKED`，并在同一 `UserSystemPolicy` 行锁下共享全局并发上限和每主体并发上限。策略默认全局 8 个、每主体 2 个；显式开启管理员功能后可在 `/admin/user-system` 调整。达到主体上限时，认领器会跳过该主体并尝试同队列的其他主体；当前没有跨队列严格 FIFO/优先级保证。策略修改只限制后续认领，不会中断已运行任务。升级 Worker 前先停止旧版本进程并确认 schema 已升级；旧版本不会执行新准入检查。部署需监控队列积压、任务中断恢复和不同 Worker 版本；全局/主体上限是容量护栏，不是生产容量基准。

账户认领和注销遇到可恢复的活动任务冲突时自动重试；遇到资源清单冲突、主体生命周期变化等不能安全继续的情况时进入 `blocked`，停止自动重试，保留数据和冻结状态。`0014_blocked_account_state` 迁移会把历史 `manual_review` 记录转换为 `blocked`。该状态不会自动解冻或删除数据，需在修复冲突后通过明确的恢复流程处理；默认关闭的管理员页面不参与自动处理。

生产发布前在隔离环境依次做 schema upgrade、API/Worker/Gateway health、跨账户读写拒绝、会话失效、认领/注销可恢复性、备份与恢复。单个 `/healthz` 仅证明 Gateway 进程响应，不能证明认证数据库、Backend、队列或 Worker 健康。部署端需分别监控数据库连接池、任务积压与租约、失败重试、邮件与认证异常、每日用量和生命周期 Saga；当前仓库未配置生产监控后端或告警目的地。

### PostgreSQL 迁移与回滚

Backend schema 使用独立迁移命令：

```powershell
$env:DATABASE_URL = 'postgresql+psycopg://<user>:<password>@<host>/<business_db>'
python -m app.db.pg_migrate upgrade head
python -m app.db.pg_check
```

（也兼容简写 `python -m app.db.pg_migrate head`。）

Gateway Auth schema 通过 Gateway 发布流程运行其迁移入口（`npm --prefix apps/gateway run db:migrate`）；两端迁移器在写入任何 DDL 或版本表前均会核验目标库用途，拒绝把业务 Alembic 写入认证库或把认证迁移写入业务库。默认 `alembic.ini` 也指向 PostgreSQL 迁移线。旧 `apps/backend/migrations/` SQLite revisions 仅保留历史记录，执行入口已关闭。任何 schema 变更先备份认证库、业务库与文件，再在隔离副本验证迁移和恢复。发布窗口中先阻止旧版本写入，升级 schema，再滚动 Gateway/Backend/Worker，并观测健康和任务队列。失败时停止写流量并恢复经过演练的数据库与文件备份，按兼容窗口回滚应用版本；不通过 `stamp`、手工删除版本表或自动反向迁移来伪造恢复。

当前运行路径不读取或导入历史 SQLite 文件；是否存在待迁移的外部旧数据需按实际环境单独核实。Backend 与 Gateway 都必须配置 PostgreSQL DSN。业务库、认证库及自动化测试库必须彼此分开。

个人 AI Provider 凭据只有在 Backend 与 Worker 同时注入独立的 `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1` 后才启用。值须为 Base64 编码的随机 32 字节密钥，可用 `python -c "import base64,os;print(base64.b64encode(os.urandom(32)).decode())"` 生成；`NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION` 默认 `v1`。生产使用平台 Secret/密钥管理器注入，不写入仓库或镜像。本地 `.env` 会被 Backend 与 Worker 通过同样的 `dotenv` 加载；Docker Compose 通过公共 Backend 配置锚点把这两个变量同时注入 Backend 和 Worker。未配置有效活动密钥时，读取个人配置仍可工作，但保存或替换个人 API Key 会被拒绝。轮换时先部署新版本密钥并将其设为活动版本，同时保留所有记录仍引用的旧版本密钥；完成数据库备份后，在 Backend 环境运行 `python -m app.services.rotate_user_credentials`，确认输出后再移除未引用的旧密钥。若任一旧凭据无法解密，事务整体回滚。数据库备份只有密文，不能替代密钥的受控灾备；密钥须由部署方在独立 Secret 存储中受控备份。普通完整备份会把头像私有文件与数据库一并打包；按课程导出的数据不含账户资料和头像。多实例 Backend/Worker 共享同一 `NOTEBOOK_DATA_DIR` 挂载。

个人 Provider 的普通请求和连接测试都只能连接代码登记的官方 HTTPS 主机（`api.openai.com`、`api.deepseek.com`），禁用环境代理、跨域重定向，并限制超时、响应读取大小及 TLS 主机证书校验；连接测试只返回有限状态分类，不返回供应商原始响应正文，不计入每日 AI 配额，按账户/服务商 30 秒独立限频。当前没有实现自定义 DNS 解析或 IP 固定：DNS 仍由 `httpx`/`httpcore` 在建立连接时解析，TLS 证书与主机名校验可阻止连接到无法出示目标主机证书的地址，但这不等同于完整消除 DNS rebinding/TOCTOU；若威胁模型要求防住受信 DNS/本地解析器劫持，需要另行扩展网络层并补充测试。

本地数据库、原文件、派生目录及浏览器视图状态的归属见 [后端调用与业务数据存储契约](backend-data-contract.md)。

## 启动

已有本项目服务占用端口时，可在仓库根目录运行 `pwsh -NoProfile -File .\scripts\dev.ps1 -Restart`。重启前只结束由本仓库路径和 API/Worker/Vite 启动命令确认归属的进程及其子进程；其他程序占用的端口继续报错，不会被按端口强行清理。`-Check` 始终只检查依赖，即使同时传入 `-Restart` 也不停止服务。根目录批处理启动器已移除。

Windows 使用 PowerShell 7，先自行创建独立的 PostgreSQL 业务库和认证库，在被 Git 忽略的 `.env` 中填写两个 DSN、两个 Gateway 密钥和邮件配置。从仓库根目录执行 `pwsh -NoProfile -File .\scripts\dev.ps1 -Check` 检查依赖，再用 `pwsh -NoProfile -File .\scripts\dev.ps1` 启动。启动脚本不会创建数据库或角色；它会分别迁移已配置的业务库和认证库，再启动 API、Worker、Gateway 和 Vite。默认服务端口为 Backend `18000`、Gateway `8080` 和 Vite `5173`。环境准备和完整命令见 [README](../README.md)。

自动化测试须在 `.env` 中另外配置两个独立的 `*_test` 数据库；`dev.ps1` 不会创建或迁移测试库。课程备份隔离测试需使用专用测试管理连接 `NOTEBOOK_TEST_PG_ADMIN_URL`（切勿指向正式/开发库）。备份工具通过系统 `PATH` 或 `NOTEBOOK_PG_BIN` 查找 `pg_dump` 和 `pg_restore`。

配置诊断页和 `GET /api/v1/config/provider-calls` 会显示脱敏的外部服务调用记录，包括状态、耗时和用量。费用估算默认关闭；设 `NOTEBOOK_ENABLE_COST_ESTIMATES=true` 并配置有效的模型价格与汇率后才会计算和展示金额。记录不保存请求正文、密钥或完整课件。

## 备份

检查点可用：`pwsh -NoProfile -File .\scripts\backup.ps1`。完整包使用：

```powershell
pwsh -NoProfile -File .\scripts\backup.ps1 -Package
```

检查点与完整包使用 PostgreSQL custom-format dump、原文件/Asset 文件和 SHA-256 清单，不包含 `.env`、密钥和缓存凭据。完整包可覆盖整个业务库；传入 `course_id` 时需配置仅用于备份的 `NOTEBUDDY_PG_ADMIN_URL`，工具在临时 PostgreSQL 库中过滤出该课程后删除临时库。**认证库需要配对单独备份**（`pg_dump -Fc -f <auth-backup.dump> "$env:GATEWAY_AUTH_DATABASE_URL"`），与业务包配对保存并在隔离测试库同步演练恢复与双库主体对账。可从仓库根目录用 `& .\apps\backend\.venv-document\Scripts\python.exe -m app.services.backup preview <包路径>` 检查包。

## 恢复

恢复只写入空目录，避免未经确认替换当前数据：

```powershell
pwsh -NoProfile -File .\scripts\restore.ps1 -Package -Checkpoint <包路径> -Destination <空目录>
```

恢复前会校验路径、包版本、文件数量、哈希、PostgreSQL dump TOC 与数据块完整性。恢复命令只将 dump 和文件解包到空的隔离目录，不会修改活动 PostgreSQL 数据库；数据库恢复需由运维人员明确选择目标 PG 数据库，再执行 `pg_restore --clean --if-exists --no-owner --no-privileges -d <target_db> <dump_file>`。恢复后需分别核验业务库、认证库及文件。

首页的“备份检查与恢复”面板可以选择 `.notebuddy.zip`，先展示课程、资料、文件数量、哈希错误和同名文件冲突，再确认解包到隔离目录。该入口不会替换当前 PostgreSQL 数据库。

## 培养方案导入与恢复

森林的“导入培养方案”支持 PDF、DOCX 或粘贴文本，默认跟随设置中的处理路线，可对本次覆盖。标准路线本地解析，可用模型时分批提取；未配置模型时明确显示本地规则。全程 AI 使用已有页渲染与模型读页服务，扫描 PDF 可直接读页，DOCX 需要本机 Word/LibreOffice 或已配置 Gotenberg；缺少模型配置在入队前拒绝。

任务按冻结路线继续，成功步骤保留；失败后修正模型服务再点“重试解析”。原文件或粘贴来源被改动时必须重新导入。预览可编辑课程代码/学分/学时/必选修，排除行可恢复，显示已知学分合计，与最近20次记录中的已确认方案对比；未包含的旧课程保留。一次最多300门课程，过长资料按学期拆分；不是毕业资格或学分规则判定引擎。

确认后可先查看撤销影响。撤销前在 backups 目录创建 `pre-curriculum-revert-*` 检查点；只回收仍为空的新课程，并恢复未被后续改动的旧属性。有任何版本、内容或使用冲突则整批拒绝，不自动删除后续数据。备份失败时不改课程；旧记录没有快照则无撤销入口。验证时使用合成资料与隔离库，不在正式资料上演练撤销。

## GitHub 分支保护（需仓库管理员执行）

本地文档与 `.githooks/pre-commit` 不构成服务端保护。仓库现有 `.github/workflows/ci.yml`，包含 `CI / quality`、`backend-postgresql` 与 `gateway-postgresql` jobs；需先等待 GitHub Actions 实际运行成功，并确认 GitHub 显示的状态检查名称，再由管理员对 `main` 和 `fix/overall-debug-integration` 配置 Ruleset/branch protection。建议要求 PR review 和所有实际必需检查、禁止 force push 与分支删除，并按团队决定限制直接 push；应检查可绕过保护的主体并尽量收窄。当前未核实或更改远端设置，也未确认这些 checks 已在 GitHub 成功。提交签名、线性历史是可选项；启用线性历史前需调整本手册普通 merge 冲突整合协议，避免策略相互矛盾。

## PostgreSQL 0015 回退至 0014 的专门限制

`0015_partial_unique_indexes` 允许同一资料保留多次解析、任务和已解除的绑定记录。回退到 `0014_blocked_account_state` 会将五个部分唯一索引恢复为全表唯一索引；历史重复行可能使回退失败。安排维护窗口，停止 Backend API 与 Worker，备份业务库、认证库和原文件，在**隔离业务库副本**先完成恢复与回退演练。从 `apps/backend` 目录执行：

```powershell
& .\.venv-document\Scripts\python.exe -m app.db.pg_migrate downgrade 0014_blocked_account_state
```

命令读取 `DATABASE_URL`，要求当前版本为 0015 并锁定相关表。它在同一事务中预检解析记录的 Asset、Notebook/Asset 资源绑定及角色和所有者、Asset 处理任务、Material 处理任务，再执行 Alembic 回退。冲突时报告索引及重复键组数并保留 0015 和现有数据；不要手工删除记录或绕过预检。应继续运行 0015，或在隔离目标恢复已验证的 0015 升级前备份、评估恢复点后的数据差异，再安排切换。目标应用启动前分别核对业务库和认证库版本。常规迁移、检查点及恢复流程见本页对应章节。
