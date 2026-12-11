# NoteBuddy

NoteBuddy 是以课程为中心的学习工作区。用户可以导入资料、整理和编辑笔记，在知识树中定位内容，并基于课程资料进行检索答疑。当前仓库以本地 Web 应用为主要运行形态；Electron 包装仍需完整联调。Agent 规则见 [AGENTS.md](AGENTS.md)，三人协作流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，目录职责见 [模块职责地图](docs/module-map.md)。

## 当前架构基线 / 重大变更

**用户系统四阶段改造（2026-12-06 起，持续开发中）**：`feat/auth-database` 已加入 Gateway/Better Auth 认证骨架、Backend 签名主体校验、业务 owner 隔离、Web 账户/会话页面，以及独立 PostgreSQL 迁移线。用户系统收尾正在加固账户认领/注销 worker 租约、前端事件恢复和 ORM 归属约束；本地 Backend 直连仅在无 Gateway 密钥和身份强制时使用已登记固定主体。系统验收仍需结合当前分支测试、备份恢复和 Desktop 检查判断，不能将代码落地或单项自动测试表述为生产验收通过。架构决策索引见 [ADR 索引](docs/architecture-decisions/README.md)。

**认证邮件（2026-12-07）**：Gateway 使用阿里云 DirectMail 投递注册验证码、免密登录验证码和密码重置验证码。验证码为 6 位，默认 5 分钟有效、最多尝试 3 次，并仅以哈希保存；邮件服务配置见 [.env.example](.env.example)。本地与共享模式默认都要求真实邮件配置，缺失或投递失败时不输出验证码或重置链接到日志。真实阿里云投递尚待配置有效 RAM 凭证后验收；邮箱变更仍使用原有邮件链接流程。

**共享部署与认证**：Gateway 的 HMAC v2 绑定上游请求方法与原始编码路径，认领和注销使用相同的签名约定。认证限流规则和滚动窗口保存在独立认证库。[ADR-0023](docs/architecture-decisions/ADR-0023-shared-auth-request-boundaries.md) · [部署与备份](docs/deployment.md)

**学习笔记生成（2026-11-30）**　新 DeepSeek 任务按课程线索分批写讲解，逐批对照资料审读并用编辑器的 KaTeX 验收行内和独立公式。每批最多修正一次，验收合格后再合并保存。生成仍使用 Markdown 和本地批次来源。独立部署后端时，包含公式的新版任务也需要安装 Node.js 和 Web 依赖。见 [ADR-0013](docs/architecture-decisions/ADR-0013-reviewed-notebook-generation.md)（Proposed）。

**移除文件消费上限（2026-11-10）**：文件处理不再受固定 10 元额度或预估金额限制，保留历史用量和费用记录；旧耗尽/超额任务可继续重试。无数据库迁移，见 [ADR-0008](docs/architecture-decisions/ADR-0008-remove-file-spending-ceiling.md)（Proposed）。

**图片输入统一配置（2026-11-10）**：文档图片读取复用主模型地址、模型与 Key，不再要求独立视觉配置或图片预检。图片/文本共用主模型价格，文件累计预算继续生效；旧诊断接口仅为兼容保留。见 [ADR-0007](docs/architecture-decisions/ADR-0007-primary-model-image-input.md)（Proposed）。

**历史标准解析升级（2026-11-05）**：默认文档上限为 **200 MiB / 2,000 页**，已有配置优先；标准 CPU 路线改进混合扫描 OCR、双栏顺序、矢量图证据、逐页处理及长文本/表格完整性。来源仍为版本化 DocumentIR，正式正文仍经统一 revision/CAS 写入；无数据库迁移。方案见 [ADR-0005](docs/architecture-decisions/ADR-0005-standard-document-completeness.md)（Proposed），限制与验证见 [解析说明](docs/parsing.md) 和 [验收记录](docs/acceptance.md)。

当前正式可编辑 Notebook 正文以 `Notebook.document_json` 为唯一权威源，并通过 revision/CAS 保存。原始资料解析结果、目录、检索块和森林视图属于来源或派生数据，不是第二套正文。架构决策入口见 [ADR 索引](docs/architecture-decisions/README.md)；基线记录 ADR-0001 当前为 Proposed，尚未获协作者审核。任何全局架构变更必须按根目录 [AGENTS.md](AGENTS.md) 公示并同步契约、测试和跨 Agent 影响。

**当前架构公告**：正文、来源解析和派生索引的权威边界见上文及 [架构说明](docs/architecture.md)。两个固定分支及功能分支的 PR 流程见 [协作指南](CONTRIBUTING.md)。整改路线见 [ADR-0002](docs/architecture-decisions/ADR-0002-verified-notebook-assistant-and-file-budget.md)；Notebook/Material 路由职责下沉见 [ADR-0003](docs/architecture-decisions/ADR-0003-service-layer-final-extraction.md)。其余复杂会话、Forest、Knowledge、Courses 用例及历史自动回归记录见 [ADR-0004](docs/architecture-decisions/ADR-0004-remaining-business-use-cases.md)；ADR 仍为 Proposed，等待技术审查。当前主要目录职责见 [模块职责地图](docs/module-map.md)。

## 当前能力与边界

**DeepSeek 原文件直读（2026-11-24）**。Notebook 的 PDF、PPTX、DOCX 和源图片统一交给 DeepSeek 读取。上传前可检查配置。点击笔记工具栏的「查看此段来源」可核对原件。新 PDF 中能在本地文字层唯一核实的引用可直达原页，其他引用可打开整份资料。历史页级引用继续定位旧解析页。[解析说明](docs/parsing.md)

- 一门课程可有多本笔记本；笔记按讲次、章节和小节组织，知识树叶子定位到具体笔记小节。Backend 业务数据与 Gateway 认证数据使用独立 PostgreSQL 数据库；开发者在本机配置数据库和 `.env`，启动脚本不会创建角色或数据库。
- 资料上传后进入持久任务队列，由独立执行器解析。解析结果保留原件来源与告警，识别失败可用原件重试。
- Notebook 上传后的初始/增量生成通过质量门禁后可写入正式正文。Notebook 编辑器支持基于选区的 AI 局部修订；建议须经审核 API，并以 revision/CAS 写入正文。AI 不直接改写正式正文。[选区修订](docs/architecture-decisions/ADR-0012-notebook-selection-revision.md)
- 课程答疑支持持久会话、资料检索、来源展示与可选的网络搜索。未配置外部模型时存在本地降级路径；降级结果不代表真实模型质量。
- 首页展示近期课程知识树，森林页浏览全部课程。培养方案先预览再确认导入。

产品和验证状态会随开发变化。功能细节见 [架构说明](docs/architecture.md)、[API](docs/api.md)；已执行的检查及尚待验收项见 [验收矩阵](docs/acceptance.md)。当前权威文档入口见 [文档导航](docs/index.md)。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/web` | React、TypeScript、Vite 前端 |
| `apps/backend` | FastAPI、PostgreSQL、Alembic、解析与任务执行器 |
| `apps/desktop` | Electron 桌面包装 |
| `scripts` | 本地启动、检查和辅助脚本 |
| `docs` | 架构、接口、专项设计与验收记录 |
| `data` | 本地数据库、上传资料和备份；不提交到 Git |

## 本地启动

以下命令适用于 Windows PowerShell，建议使用 PowerShell 7。在自己的电脑上克隆仓库后，进入自己的仓库根目录：

```powershell
Set-Location '你的路径\Notebuddy'
```

首次使用前，准备本机的 `uv`、Node.js 22.22.2 或更新版本（含 npm），创建并启动 PostgreSQL，分别创建业务库和认证库。参考 `.env.example` 在仓库根目录创建 `.env`，填写各自的数据库连接串、Gateway 密钥和所需邮件配置。不要复制其他开发者的密钥或数据库地址。然后运行：

```powershell
pwsh -NoProfile -File .\scripts\setup.ps1
pwsh -NoProfile -File .\scripts\dev.ps1 -Check
```

`-Check` 只检查依赖，不启动服务或执行数据库迁移。`dev.ps1` 不会创建 PostgreSQL 实例、角色或数据库；正式启动时会对 `.env` 指定的业务库和认证库执行迁移。自动化测试另需各自的专用测试库。

准备完成后，在仓库根目录执行：

```powershell
.\scripts\dev.ps1 start   # 启动完整服务
.\scripts\dev.ps1 status  # 查看进程、端口和接口状态
.\scripts\dev.ps1 stop    # 停止本次脚本记录的服务及其子进程
```

也可以在任意 PowerShell 工作目录使用绝对路径；将下面的路径替换为自己电脑上的仓库路径：

```powershell
$script = '你的路径\Notebuddy\scripts\dev.ps1'
& $script start
& $script status
& $script stop
```

`start` 会启动 Worker、Backend、Gateway 和 Web，检查接口后返回 PowerShell 提示符，服务继续在后台运行。打开 [Web 页面](http://127.0.0.1:5173)。Backend 监听 `18000`，Gateway 监听 `8080`，Web 监听 `5173`；Worker 没有独立监听端口。`status` 显示进程、端口及 HTTP 状态；停止后端口应显示 `not listening`，接口显示 `unavailable`。启动日志及进程记录位于 `data/logs/local-dev/`。

若本项目已有脚本记录的遗留服务，可执行 `.\scripts\dev.ps1 start -Restart` 先停止它们再启动。其他程序占用上述端口时，脚本会报告冲突；请先确认端口归属。

`setup.ps1` 可重复执行：优先使用项目内运行时，缺少时复制本机已有的 UV/Node；使用锁文件安装后端、Web 和 Desktop 依赖。后端标准环境是 `apps/backend/.venv-document`，包含 PyMuPDF、fonttools 及 CPU RapidOCR；RapidOCR 的 ONNX 模型随包留在该环境内。PaddleOCR 与 MinerU 是可选本地组件；启用 `NOTEBOOK_OCR_ENGINE=auto` 时优先使用 PaddleOCR，未安装时回退到 RapidOCR。Python 安装使用 `--no-bin --no-registry`，不改系统 PATH、Python 注册表或已有 `.env`。首次安装需要联网下载依赖。

可用 `-UvPath <uv.exe>`、`-NodeDirectory <Node安装目录>` 指定已有运行时，`-PythonVersion 3.12` 选择 Python；已有前端依赖时可加 `-SkipWeb -SkipDesktop`。运行时、UV/npm/Electron 下载缓存及安装日志都在 `.runtime`，不提交到 Git。安装失败会返回非零退出码并给出日志路径。

启动前也可只检查依赖，不开端口、不迁移数据库：

```powershell
pwsh -NoProfile -File .\scripts\dev.ps1 -Check
```

Backend 健康检查地址为 `http://127.0.0.1:18000/api/v1/health`，Gateway 健康检查地址为 `http://127.0.0.1:8080/healthz`。服务进程在后台运行，使用 `stop` 命令结束。

如需打开 Electron，在上述服务运行期间另开终端执行：

```powershell
$env:Path = "$PWD\.runtime\node;$env:Path"
$env:ELECTRON_CACHE = "$PWD\.runtime\cache\electron"
$env:NOTEBOOK_DESKTOP_DEV_URL = 'http://127.0.0.1:5173'
& .\.runtime\node\node.exe .\.runtime\node\node_modules\npm\bin\npm-cli.js --prefix apps/desktop run dev
```

单独启动后端服务时，在 `apps/backend` 使用 `& .\.venv-document\Scripts\python.exe -m app.workers.runner` 和 `& .\.venv-document\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 18000`。缺少执行器时，上传任务会停留在队列中。

## 可选配置

使用 Notebook 课件读取时，在根目录 `.env` 填入 DeepSeek API Key；默认关闭应用内密钥写入，设 `NOTEBOOK_ALLOW_SECRET_WRITE=true` 才允许在设置中修改密钥。默认模型为 `deepseek-flash`。费用估算、每日 AI 次数限制和管理员页面/API 也默认关闭，分别由 `NOTEBOOK_ENABLE_COST_ESTIMATES`、`NOTEBOOK_ENABLE_DAILY_AI_LIMIT`、`NOTEBOOK_ENABLE_USER_ADMIN` 显式设为 `true` 开启；用户身份及数据隔离不受这些开关影响。Embedding 与 Tavily 只在使用对应能力时需要配置。本地手写笔记无需模型配置。

应用内密钥写入默认关闭；需要时可显式开启并配置设置口令。不要提交 `.env`、`data/` 或真实课件。配置和安全边界见 [安全说明](docs/security.md)。

## 检查

```powershell
pwsh -NoProfile -File .\scripts\test.ps1
```

该命令依次运行后端 ruff、pytest、前端行为测试及生产构建、Desktop 主进程构建，任一步失败立即退出。优先使用项目内 Python/Node，日志在 `.runtime/logs/test-*.log`。`-Check` 仅检查测试依赖。

完整测试连同真实本地 OCR 模型验证：

```powershell
$env:NOTEBOOK_RUN_REAL_OCR = '1'
pwsh -NoProfile -File .\scripts\test.ps1
# 等价的一步命令：pwsh -NoProfile -File .\scripts\test.ps1 -RealOcr
```

后端测试会使用独立临时数据目录，不改用户资料。脚本自身的安装、缓存和失败退出行为可单独验证；此回归使用隔离目录与假安装命令，不联网安装、不开服务端口：

```powershell
pwsh -NoProfile -File .\scripts\tests\local-environment.test.ps1 -NodePath .\.runtime\node\node.exe -PythonPath .\apps\backend\.venv-document\Scripts\python.exe
```

也可在 `apps/backend` 用 `& .\.venv-document\Scripts\python.exe -m ruff check app tests`、`& .\.venv-document\Scripts\python.exe -m pytest` 运行单项检查。自动检查不能代替真实课件、浏览器流程、外部模型与部署验收；记录实际验证范围并对照 [验收矩阵](docs/acceptance.md)。

GitHub Pull Request 和共享/稳定分支推送另运行 [CI 工作流](.github/workflows/ci.yml)，包括静态架构边界检查。该配置不会自动开启分支保护；Required status checks 仍需仓库管理员在 GitHub Ruleset/branch protection 中按实际成功的检查名称配置。PR 信息模板见 [.github/pull_request_template.md](.github/pull_request_template.md)。

## 进一步阅读

- [文档索引](docs/index.md)、[架构说明](docs/architecture.md)、[模块职责地图](docs/module-map.md)
- [后端数据契约](docs/backend-data-contract.md)、[API](docs/api.md)、[资料解析](docs/parsing.md)
- [迁移与恢复](docs/migrations.md)、[运维说明](docs/operations.md)、[安全说明](docs/security.md)
- [架构决策](docs/architecture-decisions/README.md)、[验收矩阵](docs/acceptance.md)
- [协作指南](CONTRIBUTING.md)
