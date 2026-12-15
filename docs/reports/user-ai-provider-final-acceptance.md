# Notebuddy 用户自定义 AI 模型服务专项最终验收报告

## 1. 项目目标与完成情况

本专项在 `fix/overall-debug-integration` 分支上完成 BYOK（用户自带 API Key）模型服务体系的收尾、修复、测试与交付。用户在账户设置中可以为 OpenAI / DeepSeek 配置模型和 API Key、测试连接、切换系统默认服务与个人默认服务、修改或删除配置，并在约定的 AI 功能中使用个人默认服务。

本次收尾在已有基线提交 `f0d6a6d9d4b1d5edbc388a32827c45614cd285fb` 之上完成，主要完成：

- 生产环境加密密钥模板与部署冒烟校验补全。
- Provider 连接测试改为解码 `Content-Encoding` 后按实际响应字节限流读取，新增 gzip、空响应、超大响应等测试。
- Provider 错误信息改为 Provider 中立或按实际 Provider 动态命名，避免 OpenAI 用户看到 DeepSeek 专属错误。
- 前端补齐 `invalid_response` 状态与“模型或请求不受支持”文案，并修正保存后测试状态重置条件。
- 补齐两个用户并发 Agent SSE 的 Provider / API Key 隔离测试。
- 补齐 Worker 任务所有者隔离、删除个人 Provider、密钥不可解密、账户失效、知识森林任务所有者等测试。
- 补齐 AES-GCM 配置错误、版本不匹配、轮换失败回滚等安全测试。
- 执行后端、前端、Gateway、PostgreSQL、浏览器与 Compose 配置验证。

真实 OpenAI / DeepSeek 付费接口未在本环境执行，详见第 6 节；不得将模拟 Provider 测试等同于真实供应商验收。

## 2. 架构与调用链

### 2.1 配置与加密链路

1. 浏览器账户设置面板通过 Gateway 调用 `/api/v1/account/ai-providers`；用户身份只来自经 Backend 验证的 Gateway principal，请求体禁止携带 `owner_id` 等额外归属字段。
2. 保存配置时，服务端校验 Provider 类型、模型名、Key 大小，并使用 AES-256-GCM 加密；Associated Data 绑定记录 ID、主体 ID 和 Provider 类型，数据库只保存 `api_key_ciphertext`、`api_key_nonce`、`key_version`。
3. 主密钥来自 `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1`（Base64 编码随机 32 字节），活动版本来自 `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION`。缺失、格式错误、版本不匹配或无法解密时保存/调用 fail closed。
4. 默认服务在同一主体内通过行锁和唯一部分索引约束保证最多一个个人默认服务；删除默认个人服务后回落到系统默认服务（若部署配置了系统服务）。
5. 密钥轮换先增加新版本密钥并切换活动版本，保留旧版本供历史密文解密；批量重加密失败整个事务回滚。

### 2.2 Provider 选择链路

- `DeepSeekClient()` 在已准入的 HTTP 请求或已绑定任务 owner 的 Worker 上下文中，按当前用户默认 Provider 解析出 Provider 类型、模型、个人 Key 和固定官方端点；没有个人默认服务时使用系统 Provider。
- `DeepSeekClient(explicit_settings)` 用于资料直读、解析和系统快照，显式设置会跳过个人 Provider 解析，避免系统快照被替换成个人 Provider。
- `model_generation_client()` 用于用户可见文本生成：有个人默认服务时优先个人服务；没有个人默认服务时保留 `llm` 路线冻结的系统快照。
- 个人 Provider 失败、Key 无效或无法解密时抛出错误并按任务失败处理，不静默回退系统 Key。
- BYOK 请求不设置 `estimated_platform_cost`，不把供应商侧费用记成系统平台费用。
- 个人 Provider 请求只允许固定官方 HTTPS 端点；禁用环境代理和重定向、校验 TLS、限制超时与响应读取大小。

### 2.3 Agent SSE 链路

Agent SSE 使用 `admitted_ai_stream()` 在每个流式生成切片中恢复当前 principal、AI 准入状态和 Provider owner；流式生成器不跨 yield 持有 ContextVar token，从而避免不同请求之间的上下文污染和重复配额计算。并发测试覆盖用户 A（OpenAI）和用户 B（DeepSeek）同时发起 Agent SSE 请求，确认 URL、模型和 Authorization 均不交叉。

### 2.4 Worker 链路

- Notebook Generation、Material、Forest、Asset 等任务通过 `maintain_task_lease` / `background_ai_access` 绑定任务 `owner_id`，并在执行前重新校验任务租约、主体状态与任务所有权。
- 生成正文、知识森林关系等文本生成阶段按任务 owner 读取当前允许使用的个人 Provider；资料源解析阶段继续使用系统 Provider 快照。
- 任务快照和持久化 payload 不包含明文 API Key 或密文。

### 2.5 AI 调用覆盖矩阵

| AI 功能 | 当前 Provider | 目标 Provider | 是否完成 | 对应测试 |
|---|---|---|---|---|
| 课程文本对话 | 个人默认（已准入请求）；无个人默认时系统 | 个人默认/系统 | 已完成 | Provider 选择测试、后端全量测试 |
| Notebook 答疑 | 个人默认（已准入请求） | 个人默认 | 已完成 | Notebook QA 现有测试、Provider 选择测试 |
| Agent 智能对话与工具 | 个人默认（SSE 切片级上下文） | 个人默认 | 已完成 | `test_user_ai_provider_agent_sse.py`、现有 Agent 测试 |
| 会话标题 | 个人默认，请求级超时 | 个人默认 | 已完成 | `test_user_ai_provider_runtime.py` |
| Notebook 选区修订 | 个人默认 | 个人默认 | 已完成 | 后端全量测试、Provider 选择测试 |
| 测验生成 | 个人默认 | 个人默认 | 已完成 | 后端全量测试、Provider 选择测试 |
| 测验答案评判 | 个人默认 | 个人默认 | 已完成 | 后端全量测试、Provider 选择测试 |
| Notebook 正文生成 | 正文阶段个人默认（含 `llm` 路线）；源解析系统快照 | 个人默认/系统源处理 | 已完成 | `test_user_ai_provider_runtime.py`、`test_user_ai_provider_worker.py` |
| 知识森林关系生成 | Worker 任务 owner 个人默认；无个人默认时系统快照 | 个人默认/系统源处理 | 已完成 | `test_user_ai_provider_worker.py`、现有森林测试 |
| Embedding | 系统 `EMBEDDING_*` 配置 | 系统配置 | 保持系统，已完成 | 后端全量测试 |
| 文件解析/直读/OCR | 系统 Provider 快照/本地引擎 | 系统配置 | 保持系统，已完成 | 显式快照测试、后端全量测试 |
| 培养方案导入 | 系统 Provider 快照 | 系统配置 | 保持系统，已完成 | 后端全量测试 |

## 3. 修改文件清单

本次收尾提交 `e574220f96549298ce1461635878ce475878f296` 修改：

| 文件 | 修改内容 |
|---|---|
| `apps/backend/app/ai/deepseek.py` | Provider 中立/动态错误文案；HTTP 认证、限流、模型不存在、请求参数不支持语义分类；超时与网络错误说明；流式错误补齐 code / Retry-After；异常不包含 Key 或 Authorization。 |
| `apps/backend/app/generation/composer.py` | 生成器未配置错误改为 Provider 中立表达。 |
| `apps/backend/app/services/user_account_settings.py` | 连接测试响应读取从 `iter_raw` 改为 `iter_bytes`，按解压后字节数执行 16 KiB 限制，保留禁用代理、禁用重定向、TLS 校验和独立限频。 |
| `deploy/production.env.template` | 增加个人凭据加密密钥与活动版本配置，明确 Base64 32 字节、Backend/Worker 一致、生产 Secret 注入、禁止提交真实密钥、轮换保留旧版本。 |
| `deploy/smoke-test.sh` | 冒烟环境注入合成加密密钥，并比较 Backend 与 Worker 读取的密钥版本和密钥指纹。 |
| `docs/deployment.md` | 补充个人凭据加密密钥生成方式、Secret 注入和版本匹配说明。 |
| `apps/web/src/features/auth/UserAIProvidersPanel.tsx` | 新增 `invalid_response` 状态与“响应格式无效”；统一“模型或请求不受支持”文案；仅在实际修改模型或替换 Key 时重置测试状态。 |
| `apps/backend/tests/test_deepseek_stream.py` | 适配 Provider 中立未配置错误文案。 |
| `apps/backend/tests/test_user_account_api.py` | 增加 gzip 正常响应、gzip 解压后超大响应、空响应和连接测试分类覆盖。 |
| `apps/backend/tests/test_user_account_settings_crypto.py` | 增加密钥缺失、非法 Base64、长度错误、版本不匹配和轮换失败回滚测试。 |
| `apps/backend/tests/test_user_ai_provider_runtime.py` | 增加两个 Provider 切换、删除默认/非默认恢复、OpenAI 401 不回退系统 Key 等场景测试。 |
| `apps/backend/tests/test_user_ai_provider_worker.py` | 增加其他用户 Provider 隔离、删除 Provider 后系统默认、密钥不可解密 fail closed、冻结账户、知识森林任务 owner Provider 测试。 |
| `apps/backend/tests/test_user_ai_provider_agent_sse.py` | 新增并发 Agent SSE 双用户 Provider/Key 隔离测试。 |
| `apps/web/tests/user-ai-providers.test.tsx` | 增加 `invalid_response` 渲染、编辑模型/替换 Key 重测、测试中防重复提交、失败恢复、删除默认后系统默认恢复测试。 |

前序基线 `f0d6a6d9d4b1d5edbc388a32827c45614cd285fb` 已包含用户 Provider 配置 API、加密存储、前端账户设置面板、Provider 选择逻辑、SSE 上下文、Worker owner 接入及相关基础测试。本报告重点记录本次收尾新增与修复。

## 4. 安全审查

### 4.1 凭据安全

- 数据库只保存密文、12 字节 Nonce 和密钥版本；测试确认明文 Key 不出现在密文字段。
- API 列表只返回 `key_configured` 与脱敏标记，不返回明文或密文；参数校验错误对账户路径移除可能回显提交值的 `input` 等字段。
- Provider 日志只记录 Provider、操作、原因和状态码，记录 Authorization、请求正文或 API Key。
- Provider 审计 metadata 不包含 Key；BYOK 平台费用估算返回 `null`，不生成误导性系统费用。
- 任务快照、作业 payload、处理配置快照不包含用户 API Key；`provider_snapshot` 只保存 base URL、模型和超时。
- 前端 API Key 只存在于 React 组件内存状态；检查确认没有写入 `localStorage` / `sessionStorage`，保存后清空草稿，密码输入框不回显已保存 Key。

### 4.2 SSRF 与请求目标

- 用户 Provider 只支持 `api.openai.com` 和 `api.deepseek.com` 官方 HTTPS 端点，服务端固定路径并校验 scheme、host、port、path、query、fragment。
- 禁止用户自定义 Base URL；禁止环境代理；禁止 HTTP 重定向；启用 TLS 证书校验；设置连接/读取超时和响应大小上限。
- 连接测试使用保存的个人凭据，单独响应字节限制为 16 KiB（按解码后字节计算），不返回供应商原始错误正文。
- **已接受风险结论（B 方案）**：当前版本没有实现自定义 DNS 解析或 IP 固定，DNS 仍由 `httpx`/`httpcore` 建立连接时解析。固定官方域名、TLS 证书/主机名校验、禁止代理和重定向可以阻止连接到无法出示目标证书的地址，但不能宣称完全消除 DNS rebinding / TOCTOU。生产环境补充防护：限制容器出站网络到官方域名、使用受控 DNS 与 TLS 终止/出口策略、监控异常出站连接。若后续威胁模型要求防住本地 DNS 劫持，再扩展受验证的连接绑定实现。

### 4.3 Worker 与 Agent 权限

- 任务执行前校验 `lease_token`、`attempt_count`、主体版本、账户状态和资源归属；账户冻结或任务取消后不继续调用模型。
- Worker 使用任务 owner，而非客户端传入的身份或 payload 字段；测试覆盖跨用户 Provider 隔离、删除 Provider、密钥无法解密和账户冻结。
- Agent SSE 每个生成切片重新绑定已准入主体与 owner；并发测试证明不同用户的 Provider 与 Key 不交叉。

### 4.4 密钥轮换

- 支持多版本环境变量读取，活动版本切换后仍可解密历史版本密文。
- 提供 `python -m app.services.rotate_user_credentials` 批量重加密，单事务提交；任一旧密文无法解密会回滚全部变更。
- 文档明确保留旧版本直到迁移完成，数据库备份不能替代密钥的独立受控灾备。

## 5. 自动化测试

### 5.1 后端（隔离 PostgreSQL）

测试使用独立临时 PostgreSQL 集群，数据库为 `notebuddy_business_test` 和 `notebuddy_auth_test`，不连接真实业务库。测试结束后已停止并删除临时集群。

```powershell
python -m ruff check app tests
# All checks passed!

# 使用隔离测试库环境变量后运行
python -m pytest -q --tb=short
# 1024 passed, 15 skipped, 1 warning in 551.69s

# 最终收尾后再次运行 Provider/账户/预算相关专项测试
python -m pytest tests/test_user_account_api.py tests/test_user_account_settings_crypto.py \
  tests/test_user_ai_provider_runtime.py tests/test_user_ai_provider_worker.py \
  tests/test_user_ai_provider_concurrency.py tests/test_user_ai_provider_agent_sse.py \
  tests/test_deepseek_stream.py tests/test_llm_provider_retries.py \
  tests/test_processing_budget.py tests/test_file_budget_end_to_end.py \
  tests/test_usage_accounting_advisory.py -q --tb=short
# 117 passed, 1 warning

# 新增知识森林 Worker 专项测试单独确认
python -m pytest tests/test_user_ai_provider_worker.py -q --tb=short
# 6 passed
```

### 5.2 前端

```powershell
npm run build
# tsc -b && vite build 成功（存在既有大 chunk 提示）

node .\node_modules\typescript\bin\tsc -b --pretty false
# exit code 0

npm exec vitest run tests/user-ai-providers.test.tsx tests/account-page.test.tsx
# 51 passed

npm test
# 639 passed, 8 failed，失败为既有基线测试：
# tests/assistant-notebook-scope.test.tsx（4 failed）
# tests/agent-dock.test.tsx（4 failed）
```

上述 8 个前端失败已在提交基线 `d9ef4a7` 的临时 worktree 中复现相同失败（同一批测试文件、同样的 8 个失败），确认不是本次 Provider 改动引入；本次未修改这些既有测试。项目当前没有 ESLint 配置或 lint 脚本，因此没有可执行的 ESLint 命令；执行了 TypeScript 类型检查、构建和 Vitest。

### 5.3 Gateway

```powershell
cd apps/gateway
npm test
# build 成功，node --test 33 tests passed, 0 failed
```

### 5.4 PostgreSQL 集成测试

- 使用本地 PostgreSQL 16 二进制创建独立临时实例（端口 `55447`），创建独立 `_test` 数据库。
- 后端完整测试：**1024 passed, 15 skipped**；收尾专项：**117 passed**；Worker 专项：**6 passed**。
- Gateway PostgreSQL 认证测试：**33 passed**。
- 测试数据库和临时进程均已停止清理；没有修改真实业务数据。

### 5.5 浏览器验收

使用本机 Edge headless、临时 Vite 页面和模拟 `/api/v1/account/ai-providers` API 执行账户设置面板交互检查，20 项交互断言全部通过，并在 390×844 视口验证系统默认服务不可用状态（3 项检查通过）：

- 首次添加 OpenAI，默认勾选保存为默认；Key 不在页面回显。
- 连接测试成功后编辑模型、替换 Key，确认模型与替换 Key 发送且测试状态重置。
- 添加 DeepSeek，默认不勾选且不切换现有默认。
- 连接测试显示“响应格式无效”和“模型或请求不受支持”状态。
- 切换 DeepSeek 为默认，删除默认服务后系统默认服务恢复为当前默认。
- 删除非默认个人服务时提示当前默认服务不变。
- 系统默认服务不可用时显示不可用提示且没有切换入口。

该浏览器测试使用模拟 API 验证 Web 组件交互；未在本次收尾中启动完整本地 Gateway + Backend + Worker 全栈浏览器进程。

### 5.6 Docker Compose 配置检查

- 本地执行 `docker compose --env-file <合成 env> -f deploy/docker-compose.yml config --format json`：配置解析成功。
- 解析结果确认 Backend 与 Worker 获得相同的 `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1` 和相同的 `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION`（`v1`）。
- 本机 Docker daemon 未运行，未在本地执行容器启动型 `deploy/smoke-test.sh`；该检查由 GitHub Actions `deployment-smoke` 在推送后执行，结果见第 9 节。

## 6. 真实 API 验收

本次没有获得可使用的真实 OpenAI / DeepSeek 付费 API Key 测试授权，因此**真实供应商 API 验收未执行**，所有 Provider 测试均使用模拟 HTTP 响应，不能标记为真实供应商验收通过。

具备授权密钥后可执行以下人工验收步骤：

1. 在测试账户的账户设置中保存真实 OpenAI Key，点击“测试连接”，确认显示连接成功且页面不回显 Key。
2. 将 OpenAI 设为默认服务，发起一次课程 AI 对话、一次 Notebook 答疑和一次 Agent 对话，核对 Provider、模型、返回内容与审计记录。
3. 在 Provider 更换 Key 或模型后确认测试状态重置，并重新测试连接。
4. 保存真实 DeepSeek Key，测试连接并切换为默认，重复第 2 步。
5. 切换回系统默认服务，确认系统 Provider 正常工作；恢复个人默认服务后确认 OpenAI / DeepSeek 各自正常。
6. 验证 BYOK 请求费用归属：系统 Provider 调用有平台估算，个人 Provider 调用不写入误导性平台费用。

## 7. 部署说明

### 本地开发

在仓库根目录 `.env` 中配置：

```dotenv
NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1=<Base64 encoded 32 random bytes>
NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION=v1
```

生成示例：

```powershell
python -c "import base64,os;print(base64.b64encode(os.urandom(32)).decode())"
```

Backend 与 Worker 通过同一根目录 `.env` 加载配置；未配置有效活动密钥时，个人 API Key 保存入口关闭，不会退化为明文。

### 生产环境

- 在 `deploy/production.env.template` 对应变量中提供由平台 Secret/密钥管理器注入的生产值，禁止提交真实密钥。
- `deploy/docker-compose.yml` 的公共 Backend 配置锚点将加密密钥和活动版本同时注入 Backend、backend-migrate 与 Worker；需保证所有运行实例使用完全一致的 Key 与版本。
- 部署方应限制容器出站到官方 Provider 域名，并使用受控 DNS/TLS 出口策略作为 DNS 残留风险的补充防护。
- 轮换步骤：先部署新版本密钥环境变量并保留旧版本密钥 → 设置新的 `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION` → 在维护窗口运行 `python -m app.services.rotate_user_credentials` 并核对输出 → 确认无旧版本引用后再移除旧密钥。
- 数据库备份只含密文，密钥须独立受控备份；普通完整备份包含头像私有文件与数据库，按课程导出不含账户资料与头像。

## 8. 遗留问题与已接受风险

1. **真实 OpenAI / DeepSeek 验收未执行**：缺少用户明确授权的真实付费测试 Key；风险等级：验收未完成，影响：真实网络、真实模型兼容性和真实费用归属仍需上线前人工验证，后续按第 6 节执行。
2. **8 个前端既有测试失败**：`assistant-notebook-scope.test.tsx` 4 个、`agent-dock.test.tsx` 4 个，已在基线 `d9ef4a7` 复现，与本次 Provider 功能无关；风险等级：低（既有测试滞后），后续由对应 UI 专项更新测试。
3. **DNS rebinding / TOCTOU 剩余风险**：按 B 方案记录为已接受风险，固定官方 HTTPS 域名、TLS 校验、禁用代理/重定向、请求目标限制和出口网络控制为当前补偿措施；不是完全消除 DNS 层风险。
4. **连接测试结果刷新后不持久化**：按产品决定未新增 `0017` 迁移；卡片在刷新后显示“未测试”，服务器保留 `last_tested_at` 最近测试时间。风险等级：低，影响：刷新后需重新测试才能看到分类结果。
5. **完整本地全栈浏览器验收未在本机执行**：本次使用隔离 PostgreSQL 后端/Gateway/Worker 集成测试加浏览器模拟 API 验收；完整 Gateway + Backend + Worker + Web 人工全栈验收和 Docker 容器启动冒烟依赖 CI/部署环境。

## 9. Git 交付信息

- 分支：`fix/overall-debug-integration`
- 基线提交：`f0d6a6d9d4b1d5edbc388a32827c45614cd285fb`
- 功能提交：`e574220f96549298ce1461635878ce475878f296`（提交信息：`fix: complete user-owned AI provider integration`）
- 远程分支已推送：`origin/fix/overall-debug-integration`
- CI：GitHub Actions 运行 ID [`49445574940`](https://github.com/Qixi18/Notebuddy/actions/runs/49445574940)，对应提交 `e574220f96549298ce1461635878ce475878f296`，整体结论 **success**。
  - `quality`：success
  - `deployment-smoke`：success（包含 Backend/Worker 加密密钥版本与指针对比）
  - `backend-postgresql`：success
  - `gateway-postgresql`：success
- 本报告文档提交：在功能提交之后单独提交并推送，远程 HEAD 以交付回复中的最终提交 SHA 为准。

## 10. 最终结论

- 开发：**已完成**（Provider 配置、加密存储、隔离、前端交互、Provider 选择、SSE 上下文、Worker owner 接入及本次收尾修复）。
- 自动化测试：**专项测试通过**（后端完整测试、Provider 专项测试、前端专项测试、TypeScript 构建、Gateway 测试、PostgreSQL 集成测试、浏览器模拟 API 验收）；全量前端测试存在 8 个已在基线复现的既有失败，本机 Docker daemon 不可用导致容器启动冒烟转由 CI 执行，均已明确记录，不伪装为全部通过。
- 真实 API 验收：**未完成**（无授权真实付费密钥，按要求单独标记，不作为已通过）。
- 部署配置：代码、模板、Compose 注入和文档已完成；本机完成 Compose 配置解析及 Backend/Worker 密钥配置一致性检查，容器启动冒烟由 GitHub Actions 进行。
- 是否可以合并 main：**等待真实供应商授权验收和 CI 结果确认后再决定合并**；本专项目前只在指定分支交付，不合并 main。
