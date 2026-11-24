# 验收记录与待验收矩阵

## Notebook 资料统一原文件直读（2026-11-24）

- 模拟 DeepSeek 的 PDF、PPTX、DOCX、PNG 回归覆盖上传与读件分轮、重试、生成 Markdown 和原件引用。历史版本测试覆盖 600 页旧文档来源、旧批次续传、原路线幂等键兼容和旧图片切换直读后的重试边界。
- 后端全量 `pytest -q -rs --tb=short` 执行结果为 **702 passed / 4 skipped / 1 failed**，失败项沿用旧的配置快照嵌套字段断言。更新断言后，配置、重试、上传和直读定向复测 **29 passed**，退出 **0**。跳过 3 条可选本地 OCR 测试和 1 条缺少课件夹具的测试。Ruff 通过。
- Web navigation **52 passed**，Vitest **89 files / 470 passed**。生产构建退出 **0**，保留 Vite 大分块提示。覆盖知识树生长、藤蔓光效、资料上传与历史页级预览。
- 本地重启后 Web 和 API 健康检查通过，当前 Worker 已加载新代码，OpenAPI 无旧切换路线和手动 OCR 端点。未进行真实付费模型或浏览器人工验证。无数据库迁移。

## 混合 AI 处理（2026-11-08）

- 实施用户已批准的“本地优先、疑难页视觉兜底”：新 llm 上传默认 hybrid 快照，旧快照维持原全视觉；紧凑受类型校验草稿本地编译，标准/LLM 统一复用已验证生成批次，正文仍单次 write_document/CAS。无新 API 路线枚举或数据库迁移，ADR-0006 保持 Proposed。
- 官方完整脚本退出 **1**：Ruff 通过、后端 **672 passed / 1 skipped / 1 warning**、导航 **52 passed**；Web **426 passed / 3 failed**（抽屉超时及编辑器未就绪），后续构建跳过。保持原门槛完整 Web 复测 **429 passed**，导航仍 **52 passed**，Web/Desktop 构建随后分别退出 **0**。不抹去首次失败，不声称前端时序根因已修复。
- 最后追加长段无损分块后，混合/草稿/生成DB/旧视觉定向 **67 passed，退出 0**；独立审查指出的隐式收费、数学漏读和取消问题复现/修复后独立定向 **35 passed**。真实 MinerU 4.0.12 合成数字 PDF 选页、Basic 扫描 OCR 均退出 **0**。真实用户文件、付费模型、浏览器人工和总 Token 节省尚未验收。
- 修改文件、命令、失败/跳过、跨模块依赖和回滚详见 [本轮交付记录](development/2026-11-08-hybrid-ai-processing.md)。

## 上传后生成失败排查（2026-11-05）

- 通过任务状态确认解析已完成，首个失败为缺少预算配置。已按官方 Flash 高峰费率和当日公开汇率补齐非密钥字段、重启 Worker，预算校验 ready=true；保留单文件 ¥10 和 25% 缓冲。用户分别授权两次真实重试，先因 `math_delimiter_invalid` 失败，公式兼容更新后的第二次因 JSON 自动修复后仍无效失败。正文 revision 仍为 1；本地账本累计 127 fen、预留 0、剩余 873 fen，不将其冒充供应商账单，此后未继续收费重跑。
- 修正批次提示隐藏具体原因的问题；补齐结构化公式完整外层定界符的确定性规范化，保留质量/来源/CAS 门禁；增加不含模型正文的 JSON 错误类别、位置及结束原因诊断。定向前端 **7 passed**，最终后端生成/公式/来源/DeepSeek 回归 **82 passed**，Ruff 与 Web 构建退出 **0**。JSON 模式原已启用，本次真实语法错误的具体根因仍未知，不能把诊断补充写成生成成功。
- Web 全量仍出现未改动历史弹窗焦点断言失败（428 passed / 1 failed，退出 1）；首次构建有沙箱 EPERM，沙箱外复测通过。当前真实任务仍失败，用户文件尚未完成生成验收；完整证据、已核对的官方接口要求及标准路线缺少批次复用的限制见 [本轮排查记录](development/2026-11-05-generation-failure-remediation.md)。

## 本地重复启动端口冲突修复（2026-11-05）

- 用户启动失败确认为 19:51 启动的旧 NoteBuddy API/前端仍监听 8000/5173，父启动窗口已不存在；两个端口当时都返回 HTTP 200。新增 `scripts/stop-dev.ps1` 的项目路径/模块归属选择与子进程清理，并提供 `dev.ps1 -Restart` 和可双击的 `restart-notebuddy.bat`；启动失败提示区分端口占用与缺失依赖。业务/API/数据结构/迁移定义变化：无。
- `pwsh -NoProfile -File scripts/tests/stop-dev.test.ps1` 退出 **0**，验证只选择本项目 API/Worker/Vite 与子进程，排除其他 Python/Node。`start-notebuddy.bat -Check -Restart` 退出 **0**，没有停止服务或执行迁移；脚本语法与 `git diff --check` 通过。新增选择器测试在实现前按预期失败，随后通过。
- 按用户启动修复授权，通过可见终端执行本项目 `start-notebuddy.bat -Restart`；正常启动路径执行已有迁移检查，不做恢复或迁移演练。21:06 的新 API/前端替换旧 PID，API health=`ok`、Web HTTP **200**，新 Worker 存在。只做启动/首页健康验证，没有上传真实材料或发起模型请求。启动窗口保留，用户可用 Ctrl+C 停止。

## 标准处理升级验证（2026-11-05，feat/improve-standard-document-processing）

- 默认文档上限升级为 **200 MiB / 2,000 页**；新增标准路线无损分块、混合/分片扫描 OCR、按栏排序、矢量图来源、按页消费和渲染分配边界。无 API 字段/schema/迁移或必装依赖变化；方案 [ADR-0005](architecture-decisions/ADR-0005-standard-document-completeness.md) 保持 Proposed。
- 最终官方 `scripts/test.ps1 -RealOcr` **退出 1**：Ruff 通过、后端 **600 passed / 1 skipped / 2 warnings**、导航 **52 passed**；Vitest 425 通过、1 个未改动历史弹窗焦点断言失败，因此后续构建被跳过。日志 `.runtime/logs/test-20261105-204209-26416.log`。该文件单独 **7/7**、完整 Web **426/426** 复测和 Web/Desktop 构建随后均退出 **0**；前端时序失败如实保留，不称其根因已修复。
- 新增 **20 项**后端回归通过，其中 600 页完整上传/解析/生成检查保留所有页尾标记并核对全部来源行。原审计反例复测和五条本地真实 OCR/离线生成 HTTP 流程通过；独立审查提出的三个边界均补测试修复并复核。真实课件、模型/费用和浏览器未验收。
- 具体修改范围、所有关键命令/失败/跳过项、兼容与风险见 [升级交付记录](development/2026-11-05-standard-processing-upgrade.md)。

## 功能完整性审计（2026-11-05，09faff5 工作区）

- 在隔离测试数据、禁用 `.env` 和真实外部模型凭据的条件下，执行 `pwsh -NoProfile -File .\scripts\test.ps1 -RealOcr`，最终退出码 **0**：Ruff 通过，后端 **580 passed / 1 skipped / 2 warnings**，Web navigation **52 passed**、Vitest **85 files / 426 passed**，Web/Desktop 主进程构建通过。日志 `.runtime/logs/test-20261105-200105-36476.log`。跳过项为缺失的可选私人 PPTX；真实本地 RapidOCR 合成 PDF/PNG/JPG 用例已执行。
- 额外五条隔离 HTTP→解析/OCR→Worker→离线生成→正文/来源/检索流程通过，涵盖课程原生 PDF、扫描 PDF、PNG、JPG 和未分类 PNG；未调用真实付费模型。`start-notebuddy.bat -Check`、架构差异检查和 `git diff --check` 均退出 **0**。
- 新增探针复现四类标准路线内容完整性问题：扫描主体叠加少量文字时绕过 OCR、矢量图未入 DocumentIR 却报告 complete、标准生成快照裁剪长块/大表、部分双栏阅读顺序错误。**常规回归通过不代表这些反例已解决，也不能判定功能已完备。** 本轮只审计和记录，没有修改产品逻辑、API、数据结构或迁移。
- 沙箱内曾因临时目录权限和 Python 本机 socketpair 挂起而中止检查；最终保留隔离条件在沙箱外完成。真实浏览器、真实课件、真实模型/账单、用户库迁移恢复和 Electron 实际运行未验收。详细命令、失败记录、复现与优先级见 [本轮功能审计](development/2026-11-05-functional-audit.md)。

## CI 故障复核与本地修复（2026-11-04，未提交）

- GitHub Actions [Run 41789300953](https://github.com/Qixi18/Notebuddy/actions/runs/41789300953) 在 `fix/overall-debug-integration` 提交 `129ed4e3035a8ce5475d4a0ea5f6af3519c2e33a` 上失败：Ruff 通过、后端 pytest **577 passed / 4 skipped / 2 warnings**；Web navigation **51 passed / 1 failed**，因此 Vitest 和后续构建未执行。失败位于 `apps/web/tests/conversation-groups.test.ts` 的 `created_at` 回退时间断言。
- 原测试用本地时区的 `new Date(2026, 9, 20, 10, 0)` 构造输入，却用固定 `+08:00` 时间作为期望；GitHub runner 的 UTC 时区使断言相差 8 小时。本地仅将期望改为同一 `Date` 的 `getTime()`，未修改时间分组生产逻辑。
- 用 Node.js **22.23.4** 显式设置 `TZ=UTC` 复现修订前的 4/5 通过，修订后 Web `npm test` 两次均为 navigation **52/52**、Vitest **426/426**；`TZ=Asia/Shanghai` 下该文件 **5/5**。复核时一次完整 Web 测试曾遇助手坞懒加载等待的偶发超时，已将测试 helper 的等待上限调整为 5 秒，随后两次 UTC 完整复测通过。`git diff --check` 通过。远端 GitHub Actions 复测结果须单独追加，不能从本地结果推定。

## 本地自动验收快照（2026-11-04 13:22，未提交工作区）

- 基线提交 `db2e2dcddf9887394698b5c58f2c88ecf76f6083` 加本轮未提交的 CI/Node/测试夹具修订。Windows、Python 3.12.14、项目内 Node.js 24.20.0。根目录 `pwsh -NoProfile -File .\scripts\test.ps1` **退出码 0**，日志 `.runtime/logs/test-20261104-132257-44988.log`：Ruff 通过，pytest **577 passed / 4 skipped / 2 warnings**，Web navigation **52 passed**，Vitest **85 文件 / 426 测试通过**，Web TypeScript/Vite 与 Desktop 主进程构建通过。Vite 仍有 NotebookEditor chunk >500 KB 警告。
- 用官方 Node.js **22.23.4** 的独立本地二进制复核 Web `npm test`（navigation 52、Vitest 426）、Web `npm run build` 和 Desktop `npm run build:main`，退出码均为 0。`python scripts/check_architecture_boundaries.py --base-ref origin/main`、`git diff --check origin/main` 与工作区 `git diff --check` 均通过。
- 先前 25 项 Vitest 失败来自测试在懒加载坞/编辑器出现前断言，以及旧 `noteDirty` 夹具与现行 `documentDirty` 契约不一致；保留原有行为断言后定向 5 文件 35/35 通过，再经完整回归通过。409 冲突与离开确认得到组件测试覆盖，但仍未做真实浏览器、真实 PDF/图片、外部模型、账单或真实数据库恢复验收。本次没有 GitHub Actions 通过记录。

## 本地失败快照（2026-11-04 12:51，修订前）

- 起始代码基线：`fix/overall-debug-integration` `db2e2dcddf9887394698b5c58f2c88ecf76f6083`；本次 CI/Node/末尾空行修改在未提交工作区。执行环境：Windows、Python 3.12.14、pytest 9.1.1、项目内 Node.js 24.20.0。CI 计划使用 Node.js 22.23.4，尚未通过 GitHub Actions 验证。
- 根目录执行 `pwsh -NoProfile -File .\scripts\test.ps1`，退出码 **1**，日志 `.runtime/logs/test-20261104-125125-36548.log`：Ruff 通过；后端 pytest **577 passed、4 skipped、2 warnings**；Web navigation **52 passed、0 failed**；Vitest **80 files passed、5 failed，401 passed、25 failed**。5 个失败文件为 `agent-dock.test.tsx`（6）、`dock-interaction.test.tsx`（15）、`multi-book-dirty-navigation.test.tsx`（1）、`notebook-document.test.tsx`（2）、`notebook-workspace-save-conflict.test.tsx`（1）。警告为 pytest 插件重复导入及本机缺少 ccache；详细失败名称和分类见仓库外本轮报告。
- 官方脚本在 Vitest 后停止。随后分别执行 Web `npm run build`（TypeScript 与 Vite）及 Desktop `npm run build:main`，退出码均为 **0**；Vite 仍提示 NotebookEditor chunk 大于 500 KB。单独运行架构边界脚本（`--base-ref origin/main`）通过；后端 `test_backend_architecture_boundaries.py` **12 passed**。这些检查均为本地执行，不是 GitHub Actions 通过记录。
- `git diff --check` 与对 `origin/main` 的提交差异检查通过。历史 CI 指出的 5 个文件在当前树中仍有多余末尾空行，本轮仅删除这些空行；未改函数逻辑、断言、数据结构或 API。
- 失败集中在旧助手坞交互和 Notebook 编辑相关 UI 测试。尤其正文离开确认与 409 冲突面板未通过当前测试，尚不能据后端通过推断浏览器中的数据保护行为已验收。未运行真实浏览器、真实 PDF/图片、模型、付费 API 或真实数据库迁移/恢复。

以上 2026-11-04 快照及下方 2026-11-03、2026-10-30 快照均为历史执行记录，只适用于各自注明的代码基线。当前本轮自动验收结果以最上方 2026-11-05 审计记录为准；仍不能据此声称 GitHub Actions 或真实浏览器/资料/模型验收通过。

## 历史快照（2026-11-03）

- 代码基线为 `feat/overall-inspection` HEAD `f52ced9e4cd02772e37621dbf20d0acec789cc3c`；本轮实现和文档修改均留在未提交工作区，没有提交或推送。
- 根目录执行 `pwsh -NoProfile -File .\scripts\test.ps1`，日志为 `.runtime/logs/test-20261103-204501-35044.log`（本地忽略日志）：Ruff 通过；后端 pytest **577 passed、4 skipped、2 warnings**；Web navigation **52/52 passed**。
- Vitest 为 **80 个文件通过、5 个文件失败；404 passed、22 failed**。失败仍集中在 `agent-dock.test.tsx`、`dock-interaction.test.tsx`、`multi-book-dirty-navigation.test.tsx`、`notebook-document.test.tsx`、`notebook-workspace-save-conflict.test.tsx`。干净 `f52ced9` 基线已独立复现同一组 5 文件/22 项失败；本轮未改前端代码，不把这些已有失败归因于本轮后端分层改动。
- 官方脚本在 Vitest 失败后停止。随后分别执行 Web `npm run build` 与 Desktop `npm run build:main`，均通过；Vite 保留 NotebookEditor chunk 超过 500 KB 的既有警告。`git diff --check` 通过。
- API 路径/schema、数据库 schema/迁移和正式正文存储路径未改变。运行时引用审计确认旧 Note API Router 未注册；`api/notes.ts` 与 `useNoteEditor` 没有运行时导入方；旧解析器仍被 Forest 培养方案和 Office DocumentIR 兼容适配器使用。
- 未执行真实浏览器、真实 PDF/图片质量、OCR、外部模型/账单或真实数据库迁移/恢复验收。

## 历史快照（2026-10-30）

- 本轮代码基线：本地 `feat/debug-integration` `0777d0ef6ba6c44d2e498238d605631ee907c6b3`；Fetch 时远端为 `4759ff50c3100894af47dfca72476fe1c14e9e4a`。
- 本轮开始时工作区干净。自动回归：2026-10-30 在仓库根目录执行 `pwsh -NoProfile -File .\scripts\test.ps1`，退出码 1。首阶段 Ruff 发现 15 项错误（`tests/test_agent_skills.py`、`tests/test_quiz.py` 的 import 排序/未使用导入）；脚本在此停止，pytest、Web 测试/构建、Desktop 构建均未运行。详见 `.runtime/logs/test-20261030-231925-46976.log`（本地忽略日志）；本轮未修测试源文件。
- `git diff --check` 通过，修改文档的相对 Markdown 链接检查通过。未执行浏览器、真实材料、OCR、真实模型或真实数据库迁移/恢复。
- 历史报告中的日期、SHA、测试数量只证明当时执行结果，不表示当前 SHA 已重跑。

## 历史自动验证与当前待验收矩阵

| 范围 | 源码/自动验证 | 浏览器/真实资料 | 状态 |
|---|---|---|---|
| Notebook 正文 JSON、revision/CAS、历史快照 | 全量后端 pytest 通过，写入调用及正文所有权已核对 | 并发保存、恢复及未知节点的真实浏览器体验待补 | 自动通过；人工验收待补 |
| 上传、Asset、批次、DocumentIR/ParseRun | 全量后端 pytest 通过，解析器和 DocumentIR 路径已核对 | PDF、JPG、PNG 真实质量和扫描/OCR待评估 | 自动通过；真实材料待验 |
| 生成质量门禁、来源映射、revision 安全 | 全量后端 pytest 通过 | 真实模型、截断、复杂公式/表格/图片质量待评估 | 自动通过；真实模型待验 |
| Agent 范围与证据 | 全量后端 pytest 通过 | 多 Notebook 真实连续问答和来源人工抽查待补 | 自动通过；端到端待验 |
| Forest/Knowledge/Courses 与复杂路由分层 | 架构边界、导入/任务、提案、课程生命周期等用例通过；复杂业务已委派 Service，课程简单列表保留 Router SQL | 完整真实浏览器流程和规模性能待补 | 自动通过；人工验收待补 |
| 旧 Note/Material API、迁移/备份和解析器 | 当前注册路由、运行时调用方、正文写入口与 parser 引用已盘点；兼容迁移和数据保留规则通过代码审查 | 隔离旧库迁移/恢复及外部调用方确认待补 | 静态审计完成；真实数据流程待验 |
| 旧 Note API 客户端 | Note Router 未注册；旧 `api/notes.ts`、`useNoteEditor` 无运行时导入方；旧前端 URL 只重定向到 `/courses` | 当前主流程无需旧 Note API；历史客户端代码仍作为退役代码保留 | 路由/引用核对完成 |

## 可执行验证入口

完整自动回归（需要依赖就绪，可能耗时）：

```powershell
pwsh -NoProfile -File .\scripts\test.ps1
```

官方脚本按源码流程运行后端 Ruff、pytest、Web 测试/构建和 Desktop 主进程构建；附加真实 OCR 项需显式选择。每次记录命令、工作目录、进程退出码、各阶段通过/失败/跳过数及失败证据。不得把 lint/build 通过解释为真实材料、模型或浏览器流程通过。

数据/API 改动还需使用隔离 `NOTEBOOK_DATA_DIR` 覆盖并按相关范围运行后端/前端用例。迁移与备份仅在隔离测试库验证。资料验收须登记材料类型与范围、解析告警、来源位置、正文保护、模型费用/调用及人工抽查结果；不得把私人材料复制进报告。

## 历史证据

下列历史数字和记录留存在版本历史，不是当前 `f52ced9` 工作树的测试结果：2026-10-15 首页知识树专项曾记录其当时的 Web/后端回归及合成 DOCX HTTP 流程；2026-10-30 迁移后隔离浏览器/API交接记录过正文 revision/CAS、森林搜索和 Agent 读取等行为，但明确未运行 pytest/Vitest，也未验收真实资料/模型。相关交接文档已从当前工作树清理，可从 Git 历史追溯；历史数字不可复制为当前 PASS。

## 当前待补的真实验收

1. 真实连续课程资料（PDF 与图片），人工检查解析质量、来源和公式/表格/图像指向。
2. 用户编辑后生成/重试/并发保存保护，确认无静默覆盖、无重复内容。
3. Agent 证据范围、跨 Notebook 隔离、引用支持强度和模型失败路径。
4. 森林在真实 Notebook 下的定位、恢复与性能。
5. 干净目录安装、隔离备份预览/恢复及旧库迁移演练。

任务交付时把新增执行证据追加至顶端快照，并明确未执行项。GitHub 分支保护是否配置必须通过服务端设置核实，本文件不代表已经启用。
