# NoteBuddy 工程知识校准最终报告

日期：2026-12-12（Asia/Shanghai）

分支：`docs/engineering-knowledge-calibration`

开始核验时 HEAD：`be1034e6063cd1cf5510cbb9e8a4538180b0d7be`；`git fetch origin --prune` 后本地与 `origin/docs/engineering-knowledge-calibration` 差异为 `0 0`，工作区起初干净。

本轮只修改 Markdown；未提交、推送或合并。

## 1. 核验范围与依据

**已验证（静态）**：根目录 `README.md`、`AGENTS.md`、`CONTRIBUTING.md`、PR 模板，`docs/` 现存 Markdown，以及 `apps/gateway/README.md`、`apps/desktop/README.md`、其他应用 README。重点对照的非文档文件：

- 共享部署：`.env.example`、`deploy/production.env.template`、`deploy/docker-compose.yml`、`deploy/database-url.sh`、两个 Dockerfile、`apps/backend/app/core/config.py`、`core/identity.py`、`app/main.py`、`apps/gateway/src/config.ts`、`src/main.ts`、`src/auth/server.ts`、`src/identity/resolve.ts`。
- 资料与生成：`apps/backend/app/document_processing/config.py`、`cloud_files.py`、`service.py`、`adapters/deepseek_files.py`、`services/uploads.py`、`services/notebook_generation_inputs.py`、`api/v1/material_routes/uploads.py`、`processing.py`、相关 Worker。
- 接口：`apps/backend/app/api/v1/routes.py` 注册的 19 个模块及 `notebook_routes/`、`material_routes/` 子路由，Gateway `src/main.ts` 显式路由；核对认证中间件和主要 Service 的状态/错误语义。
- 协作与许可证：三份 `package.json`、对应锁文件、`apps/desktop/electron-builder.yml`、已安装的 Electron 与 electron-builder 文件，以及本轮构建的 Windows 目录产物。验收映射对照仓库中的测试文件。

**待验证**：运行实例的 OpenAPI、完整数据库/API 集成、真实浏览器、真实文件、真实模型、真实邮件、共享部署、NSIS 安装包及生产环境。静态 Router 枚举不能替代这些验收。

## 2. 发现的问题与已修复内容

| 状态 | 问题 | 本轮文档处理 |
| --- | --- | --- |
| 已修复 | `operations.md` 与 `deployment.md` 重复列出 shared 环境配置，未说明 Compose 输入与容器变量的区别 | `deployment.md` 加共享部署配置清单；`operations.md` 改为引用部署说明，保留本地、迁移、备份及恢复操作 |
| 已修复 | 文档把 shared 模式的生产 HMAC v2 要求与 Backend 启动强制条件混为一谈的风险 | 明确 Compose 固定开启 `NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true`；源码的 shared 启动检查只强制 `NOTEBOOK_REQUIRE_IDENTITY=true` 和至少 16 字符的 `GATEWAY_INTERNAL_SECRET` |
| 已修复 | 原文件读取契约未说清策略标识、官方模型前置条件、失败与重试 | `backend-data-contract.md` 补齐 `SOURCE_ROUTE='llm'`、`DIRECT_FILE_POLICY='deepseek-original-file-v1'`、官方 `deepseek-flash`/Base URL/API Key、100 MiB 最小上限、幂等、重复内容、批次、失败状态和无 OCR 自动回退；`architecture.md` 同步修正 |
| 已修复 | `api.md` 缺少多个核心任务及结果接口，缺少权限与写入副作用边界 | 重建 Gateway 与 Backend 导航，列出全部已注册 Router、核心方法/路径、任务查询/重试/取消、资源权限及常见错误；纠正上传批次 `/complete` 的完整路径 |
| 已修复 | `CONTRIBUTING.md` 仍假定固定三人团队，并暗示所有分支 push 都触发 CI | 改为按参与者组织；注明 `.github/workflows/ci.yml` 只按其配置的 PR 目标/push 分支触发，单独 push `docs/*` 不会触发 |
| 已修复 | 验收矩阵部分测试只写文件名，路径不够明确 | `acceptance.md` 改为完整仓库相对路径 |
| 已修复 | PostgreSQL 迁移 README 的裸 `uv run` 与官方项目环境不一致，并把测试库名误写成固定名称 | `apps/backend/migrations_pg/README.md` 使用项目虚拟环境命令，说明业务测试库只要求 `_test` 后缀 |
| 已修复 | 第三方许可证说明可能把锁文件元数据当成完整分发证明 | `CONTRIBUTING.md` 与 Desktop README 记录本轮目录产物实际情况和正式分发前的核验要求 |

本轮修改：`docs/deployment.md`、`docs/operations.md`、`docs/backend-data-contract.md`、`docs/architecture.md`、`docs/api.md`、`docs/acceptance.md`、`CONTRIBUTING.md`、`apps/desktop/README.md`、`apps/backend/migrations_pg/README.md`、本报告。未更改业务代码、数据库模型/迁移、依赖文件、环境变量值或测试逻辑。未恢复此前删除的冗余文档。

## 3. 部署配置与文件处理核验结果

**已验证**：生产模板必填 `PUBLIC_ORIGIN`、三个数据库/角色口令用途、两个 Gateway 密钥、DirectMail 凭据及发信地址；`DEEPSEEK_API_KEY` 可空但相关 AI 处理不可用。Compose 通过 `deploy/database-url.sh` 构造独立的 `DATABASE_URL` 和 `GATEWAY_AUTH_DATABASE_URL`，分别供 Backend 与 Gateway 使用。Gateway shared 模式要求认证库、会话密钥、HTTPS `GATEWAY_AUTH_BASE_URL`、显式可信 `GATEWAY_ALLOWED_ORIGINS` 与邮件配置；Better Auth 使用该 base URL 和可信 Origin，Gateway 另加入 `notebuddy://auth`。Gateway 签发绑定方法和原始编码路径的 HMAC v2，Backend 开启请求签名开关后校验。

**已验证**：新文档上传固定保存 `llm` 路线和原文件读取策略快照；若当前官方 DeepSeek `deepseek-flash` 连接或密钥缺失，解析报 `deepseek_file_provider_required`，不会自动转标准 OCR。PDF、PPTX、DOCX 在接收时校验签名或容器、大小及非空；有效上限取通用、LLM 和 DeepSeek Files 100 MiB 的最小值。上传重试使用幂等键和远端上传意图/回执检查点；同 Notebook 重复内容默认 409，显式允许后可作为新讲次。关闭批次、解析状态更新及生成输入指纹共同控制后续生成。

## 4. API 与代码一致性

**已验证（静态）**：从 Backend Router 装饰器提取 188 个方法/路径组合；`routes.py` 注册 19 个业务模块及 `user_admin.internal_router`。对 `api.md` 中显式列出的 61 个 Backend 方法/路径组合逐项比对，未发现不存在的组合。Gateway 显式账户认领、注销、会话管理及 `/api/*` 代理入口已对照 `src/main.ts`。文档区分了资源主体、`@ai_endpoint`、管理员和内部调用；记录 GET 读取可能产生派生缓存，POST 可能仅入队。实际 Schema 和逐端点错误码仍以源码/OpenAPI 为准。

**未解决的实现疑点**：Backend `enforce_identity_configuration()` 在 shared 模式不强制 `NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true`，而生产 Compose 显式设置为 true。当前标准部署具备 v2 校验；自建 shared 部署若漏配，启动检查本身不会阻止。是否把该开关提升为 shared 启动硬性条件，需另立代码任务和兼容审查；本专项未改实现。

## 5. 许可证及未解决事项

**已验证**：本轮 `npm run dist:dir` 退出码 0。Windows `win-unpacked` 目录存在 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`；`web-dist` 含字体等资源，目录内未见独立的 Web 运行依赖/字体归属清单。三份 npm 锁文件保存依赖 `license` 元数据，不能证明最终发行包已满足所有随包通知要求。

**待验证/未解决**：NSIS 安装包未构建或安装；需要逐项核对 Web 字体、KaTeX 等资源和 JS 依赖的随包通知义务，并检查正式安装包内容。此项是发行合规工作，不在本次允许的构建配置修改范围内。真实部署、邮件与 AI 处理也未执行。

**工作区说明**：Desktop 打包生成了未跟踪的 `apps/desktop/release/`。我尝试仅删除这次生成的目录时，自动审批策略拒绝了递归删除命令（返回 `blocked by policy`），因此保留产物并如实报告；未用其他方式绕过。审查 Git Diff 时该目录会在状态中单列，不能纳入文档提交。

## 6. 自动化与全局一致性检查

**已验证**：

- `git fetch origin --prune`：成功；开始时本地与目标远端 `0 0`。
- 静态文档检查：17 份 Markdown、49 个本地链接/锚点、104 个显式代码路径引用、41 个环境变量名称、61 组文档中的 Backend 方法/路径、13 个测试文件路径，最终均无失配。按说明预期由开发者创建的 `deploy/.env.production`、`deploy/trusted-proxy.conf` 和草稿目录不作为失效引用。初次检查发现本报告 3 处行尾空格，已修复后复查。
- `docs/acceptance.md` 测试映射所列文件逐一核对存在；已删除文件在活动文档和代码中无残留引用（本报告仅记录删除名称）；ADR-0023 保留 Proposed 审核状态。
- `npm run dist:dir`：成功，只证明目录打包及上述许可证文件存在，不代表 NSIS 安装或完整版权验收。
- `git diff --check`：交付前执行，退出码 0；未跟踪的本报告另由静态脚本检查行尾空格。

**未执行**：`scripts/test.ps1 -Check`、完整测试、CI、生产部署、浏览器、真实模型和邮件检查。`test.ps1 -Check` 即使执行也仅检查测试依赖，不等于测试通过。

## 7. 专项验收与 PR 判断

工程文档与当前源码的**静态校准目标已达到可审查状态**：关键部署变量、固定上传路线、核心 Router、测试路径和文档链接已完成交叉核验；未修改业务实现。仍有上文的 shared 启动硬性条件疑点、发行许可证清单及动态验收边界。它们已单列，不宣称生产验收通过。

**可以在用户审查本报告与 Git Diff 后，为文档专项准备 PR**，目标分支仍遵循 `CONTRIBUTING.md` 的共享集成流程。提交 PR 前应排除未跟踪的打包目录，并由维护者决定许可证缺口是否单列发行任务。本轮按要求保持所有 Markdown 修改未提交、未推送、未合并。
