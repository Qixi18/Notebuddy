# NoteBuddy

NoteBuddy 是以课程为中心的学习工作区。用户可以导入资料、整理和编辑笔记，在知识树中定位内容，并基于课程资料进行检索答疑。当前仓库以本地 Web 应用为主要运行形态；Electron 包装仍需完整联调。Agent 规则见 [AGENTS.md](AGENTS.md)，三人协作流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，目录职责见 [模块职责地图](docs/module-map.md)。

## 当前架构基线 / 重大变更

**用户系统四阶段改造（2026-12-06，全部 Proposed，尚未实施）**：目标形态由“本地单用户”转为“服务端多用户”。三条待审决策：① [ADR-0018](docs/architecture-decisions/ADR-0018-desktop-origin-packaging.md) 桌面改为自定义特权协议 `app://` + electron-builder 打包，现行 `file://` 生产路径被判定为基础链路不成立；② [ADR-0019](docs/architecture-decisions/ADR-0019-postgresql-migration-baseline.md) 修订 [ADR-0012](docs/architecture-decisions/ADR-0012-postgresql-cloud-database.md) 的 `create_all()+stamp` 与双跑条款，冻结已发布 36 个 SQLite revision，新建可复审 PG baseline；③ [ADR-0020](docs/architecture-decisions/ADR-0020-gateway-auth-boundary.md) 以 Better Auth 为唯一认证权威、Gateway 为唯一公网入口、Backend 默认拒绝未分类私人路由。**当前代码仍未认证、仍为 SQLite**；盘点证据见 [第一阶段实证基线](docs/development/phase1/README.md)。技术审查通过前不得按此实施。

**学习笔记生成（2026-11-30）**　新 DeepSeek 任务按课程线索分批写讲解，逐批对照资料审读并用编辑器的 KaTeX 验收行内和独立公式。每批最多修正一次，验收合格后再合并保存。生成仍使用 Markdown 和本地批次来源。独立部署后端时，包含公式的新版任务也需要安装 Node.js 和 Web 依赖。见 [ADR-0013](docs/architecture-decisions/ADR-0013-reviewed-notebook-generation.md)（Proposed）。

**移除文件消费上限（2026-11-10）**：文件处理不再受固定 10 元额度或预估金额限制，保留历史用量和费用记录；旧耗尽/超额任务可继续重试。无数据库迁移，见 [ADR-0008](docs/architecture-decisions/ADR-0008-remove-file-spending-ceiling.md)（Proposed）。

**图片输入统一配置（2026-11-10）**：文档图片读取复用主模型地址、模型与 Key，不再要求独立视觉配置或图片预检。图片/文本共用主模型价格，文件累计预算继续生效；旧诊断接口仅为兼容保留。见 [ADR-0007](docs/architecture-decisions/ADR-0007-primary-model-image-input.md)（Proposed）。

**历史标准解析升级（2026-11-05）**：默认文档上限为 **200 MiB / 2,000 页**，已有配置优先；标准 CPU 路线改进混合扫描 OCR、双栏顺序、矢量图证据、逐页处理及长文本/表格完整性。来源仍为版本化 DocumentIR，正式正文仍经统一 revision/CAS 写入；无数据库迁移。方案见 [ADR-0005](docs/architecture-decisions/ADR-0005-standard-document-completeness.md)（Proposed），限制与验证见 [解析说明](docs/parsing.md) 和 [验收记录](docs/acceptance.md)。

当前正式可编辑 Notebook 正文以 `Notebook.document_json` 为唯一权威源，并通过 revision/CAS 保存。原始资料解析结果、目录、检索块和森林视图属于来源或派生数据，不是第二套正文。架构决策入口见 [ADR 索引](docs/architecture-decisions/README.md)；基线记录 ADR-0001 当前为 Proposed，尚未获协作者审核。任何全局架构变更必须按根目录 [AGENTS.md](AGENTS.md) 公示并同步契约、测试和跨 Agent 影响。

**当前架构公告**：正文、来源解析和派生索引的权威边界见上文及 [架构说明](docs/architecture.md)。两个固定分支及功能分支的 PR 流程见 [协作指南](CONTRIBUTING.md)。整改路线见 [ADR-0002](docs/architecture-decisions/ADR-0002-verified-notebook-assistant-and-file-budget.md)；Notebook/Material 路由职责下沉见 [ADR-0003](docs/architecture-decisions/ADR-0003-service-layer-final-extraction.md)。其余复杂会话、Forest、Knowledge、Courses 用例及历史自动回归记录见 [ADR-0004](docs/architecture-decisions/ADR-0004-remaining-business-use-cases.md)；ADR 仍为 Proposed，等待技术审查。当前主要目录职责见 [模块职责地图](docs/module-map.md)。

## 当前能力与边界

**DeepSeek 原文件直读（2026-11-24）**。Notebook 的 PDF、PPTX、DOCX 和源图片统一交给 DeepSeek 读取。上传前可检查配置。点击笔记工具栏的「查看此段来源」可核对原件。新 PDF 中能在本地文字层唯一核实的引用可直达原页，其他引用可打开整份资料。历史页级引用继续定位旧解析页。[解析说明](docs/parsing.md)

- 一门课程可有多本笔记本；笔记按讲次、章节和小节组织，知识树叶子定位到具体笔记小节。课程、资料、笔记、会话及修改记录保存在本地 SQLite。
- 资料上传后进入持久任务队列，由独立执行器解析。解析结果保留原件来源与告警，识别失败可用原件重试。
<<<<<<< HEAD
- Notebook 上传后的初始/增量生成通过质量门禁后可写入正式正文。Agent 在具有可编辑 Notebook 的会话中可创建待审编辑建议；采纳建议仍须经审核 API，并以 revision/CAS 写入正文。Agent 不直接改写正式正文。
=======
- Notebook 上传后的初始/增量生成通过质量门禁后可写入正式正文；当前 Agent 答疑不修改正文，旧编辑建议数据与审核 API 暂保留兼容但不由 Agent 新建。
- Notebook 编辑器支持 AI 局部修订。选中一段或点选独立公式，可提出讲清楚、纠错、补例和自定义修改要求。建议提供前后对比和资料原文，确认后生成可恢复的历史版本。[选区修订](docs/architecture-decisions/ADR-0012-notebook-selection-revision.md)
>>>>>>> MWZ/comprehensive-optimization
- 课程答疑支持持久会话、资料检索、来源展示与可选的网络搜索。未配置外部模型时存在本地降级路径；降级结果不代表真实模型质量。
- 首页展示近期课程知识树，森林页浏览全部课程。培养方案先预览再确认导入。

产品和验证状态会随开发变化。功能细节见 [架构说明](docs/architecture.md)、[API](docs/api.md)；已执行的检查及尚待验收项见 [验收矩阵](docs/acceptance.md)。当前权威文档入口见 [文档导航](docs/index.md)。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/web` | React、TypeScript、Vite 前端 |
| `apps/backend` | FastAPI、SQLite、Alembic、解析与任务执行器 |
| `apps/desktop` | Electron 桌面包装 |
| `scripts` | 本地启动、检查和辅助脚本 |
| `docs` | 架构、接口、专项设计与验收记录 |
| `data` | 本地数据库、上传资料和备份；不提交到 Git |

## 本地启动

Windows 下在仓库根目录使用 PowerShell 7 执行以下命令。先运行 `pwsh -NoProfile -File .\scripts\dev.ps1 -Check` 检查依赖，再运行 `pwsh -NoProfile -File .\scripts\dev.ps1` 启动后端、Web 和后台任务执行器；访问 `http://localhost:5173`，按 `Ctrl+C` 停止。首次准备需要本机已有 `uv`、Node.js 22.22.2+（含 npm；锁定的 Web 测试依赖最低要求），或已经放好项目内的 `.runtime/bin/uv.exe` 和 `.runtime/node`。Python 会安装在项目内，不要求预先安装到系统。

端口被本项目遗留进程占用时，可运行 `pwsh -NoProfile -File .\scripts\dev.ps1 -Restart`。脚本只停止经项目路径与启动命令确认属于本仓库的 API、Worker、Vite 及其子进程。根目录批处理启动器已移除。

```powershell
pwsh -NoProfile -File .\scripts\setup.ps1
pwsh -NoProfile -File .\scripts\dev.ps1
```

`setup.ps1` 可重复执行：优先使用项目内运行时，缺少时复制本机已有的 UV/Node；使用锁文件安装后端、Web 和 Desktop 依赖。后端标准环境是 `apps/backend/.venv-document`，包含 PyMuPDF、fonttools 及 CPU RapidOCR；RapidOCR 的 ONNX 模型随包留在该环境内。PaddleOCR 与 MinerU 是可选本地组件；启用 `NOTEBOOK_OCR_ENGINE=auto` 时优先使用 PaddleOCR，未安装时回退到 RapidOCR。Python 安装使用 `--no-bin --no-registry`，不改系统 PATH、Python 注册表或已有 `.env`。首次安装需要联网下载依赖。

可用 `-UvPath <uv.exe>`、`-NodeDirectory <Node安装目录>` 指定已有运行时，`-PythonVersion 3.12` 选择 Python；已有前端依赖时可加 `-SkipWeb -SkipDesktop`。运行时、UV/npm/Electron 下载缓存及安装日志都在 `.runtime`，不提交到 Git。安装失败会返回非零退出码并给出日志路径。

启动前也可只检查依赖，不开端口、不迁移数据库：

```powershell
pwsh -NoProfile -File .\scripts\dev.ps1 -Check
```

`dev.ps1` 使用 `.venv-document` 与项目内 Node；依赖不完整时提示重新执行 setup。正式启动会先迁移数据库，再启动资料执行器、API 与 Web 服务。浏览器访问 `http://localhost:5173`；健康检查为 `http://localhost:8000/api/v1/health`。启动日志在 `data/logs/dev-日期-进程号`。保持脚本运行以处理上传任务，按 `Ctrl+C` 只结束该脚本启动的服务；端口已被使用时直接退出。

如需打开 Electron，在上述服务运行期间另开终端执行：

```powershell
$env:Path = "$PWD\.runtime\node;$env:Path"
$env:ELECTRON_CACHE = "$PWD\.runtime\cache\electron"
$env:NOTEBOOK_DESKTOP_DEV_URL = 'http://127.0.0.1:5173'
& .\.runtime\node\node.exe .\.runtime\node\node_modules\npm\bin\npm-cli.js --prefix apps/desktop run dev
```

单独启动后端服务时，在 `apps/backend` 使用 `& .\.venv-document\Scripts\python.exe -m app.workers.runner` 和 `& .\.venv-document\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000`。缺少执行器时，上传任务会停留在队列中。

## 可选配置

使用 Notebook 课件读取时，可在设置中填入 DeepSeek 官方地址、`deepseek-flash` 和 API Key。也可从根目录的 `.env.example` 配置。模型价格与汇率用于可选的费用估算。Embedding 与 Tavily 只在使用对应能力时需要配置。本地手写笔记无需模型配置。

本地单用户设置面板可写入部分密钥；共享或远程部署前应关闭此能力或启用口令，并单独完成身份、数据隔离和密钥管理设计。不要提交 `.env`、`data/` 或真实课件。配置和安全边界见 [安全说明](docs/security.md)。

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
