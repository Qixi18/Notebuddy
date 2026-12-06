# DEV-006：Web API 基址注入与桌面端到端通路

## 任务与基线

- 日期：2026-12-06
- 需求/背景：[ADR-0018](../../../architecture-decisions/ADR-0018-desktop-origin-packaging.md) 决定 3/9；
  [ADR-0020](../../../architecture-decisions/ADR-0020-gateway-auth-boundary.md) 的过渡期（网关未落地）。
- 验收目标：桌面 `app://notebuddy` 来源下能够真实调用后端（含跨源），
  且不把主机地址写进正文数据。
- 修改等级：L2（前端请求层 + 桌面外壳 + CORS 配置；不改 schema、迁移、正文契约）。
- 分支与起始 SHA：`feat/auth-database` @ `f9027c0`
- ADR：ADR-0018 / ADR-0020（均 Proposed）

## 方案与实现

- `apps/web/src/api/apiBase.ts`（新增）：读取 `window.__NB_API_BASE__`，提供
  `apiBase()` / `withApiBase()` / `resolveRequestInput()`。空基址表示同源（浏览器默认）。
- `apps/web/src/api/http.ts`：`request()` 统一走 `resolveRequestInput()`，覆盖全部 142 处 JSON 调用。
- `apps/web/src/api/agent.ts`：SSE 的 `fetch` 也套用基址（避免漏掉流式通道）。
- 裸媒体 URL（不改持久化数据，只在渲染/链接侧补基址）：
  - `features/assistant/citations.ts`
  - `features/notebook-editor/DocumentSourcePreview.tsx`（原文件 URL、图块 `image_key`）
  - `pages/CourseLibraryPage.tsx`（封面 URL）
  - **`features/notebook-editor/extensions.ts`**：`NotebookImage.renderHTML` 在渲染时补基址。
    正文里持久化的仍是根相对 `/api/v1/...`（文档契约要求与主机无关），**未**写入绝对地址。
- `apps/desktop/src/main.ts`：`webPreferences.additionalArguments` 注入 `--nb-api-base=`；
  CSP 的 `img-src`/`frame-src` 增加 API 基址；冒烟钩子扩展为「来源 + 一次真实 health 调用」。
- `apps/desktop/src/preload.ts`：同步暴露 `window.__NB_API_BASE__`（请求可能早于异步 IPC）。
- `apps/backend/app/main.py`：CORS 来源改为 `_cors_origins()`，默认含 `app://notebuddy`，
  可用 `NOTEBOOK_CORS_ORIGINS` 覆盖；`allow_credentials` 仍为 `False`（Cookie 会话属第二阶段）。
- 数据库/迁移/schema：无。

## 验证

| 检查/验收 | 命令或环境 | 结果、退出码 | 限制/未覆盖 |
| --- | --- | --- | --- |
| 后端 lint | `ruff check app/main.py` | All checks passed | — |
| CORS 实际取值 | `_cors_origins()` | `['http://localhost:5173','http://127.0.0.1:5173','app://notebuddy']` | — |
| Web 构建 | `npm run build` | 成功，exit 0 | — |
| Web 测试 | `npm test` | **526 passed**，exit 0，21.63s | 未做人工浏览器验收 |
| 后端健康 | `uvicorn ... --port 8010` + `/api/v1/health` | `200 {"status":"ok",...}` | 临时 `NOTEBOOK_DATA_DIR` |
| **桌面端到端** | `electron .` + `NOTEBOOK_API_BASE=http://127.0.0.1:8010` + `NOTEBOOK_SMOKE_OUT` | **exit 0**；`{"origin":"app://notebuddy","title":"NoteBuddy · 课程知识笔记","health":200,"healthError":null,"packaged":false}` | **未打包**（打包仍被网络阻断） |
| 静态基线 | `phase1_baseline.py` / `--check` | 桌面检查 **0 FAIL / 7**（原 7 FAIL），无漂移 | 静态判定 |

## 结果与交接

- 已完成：请求层与 SSE 的基址注入、裸媒体 URL 渲染期解析、CSP 放行、CORS 可配置、
  真实运行时端到端证据（来源 + 跨源 API 200）。
- 遗留问题/风险：
  1. **打包产物仍缺失**：`electron-builder` 下载构建工具两次 `ETIMEDOUT`，按断路器停止；
     需确定代理/镜像/离线缓存后再产出 Gate 4 证据。
  2. CSP 只在协议响应头注入，**未做资源加载回归**；若某类资源被拦，需按实测放宽。
  3. `allow_credentials=False`：第二阶段接入 Better Auth Cookie 会话时必须调整，
     并同步 `SameSite`/`Secure` 与桌面来源。
  4. 正文内联图片依赖 `NotebookImage.renderHTML` 渲染期补基址；
     若存在其它直接读取 `document_json` 中 `src` 的路径（导出、打印），需单独核对。
- 下一步：Gateway 骨架（Express + Better Auth + 流式代理）与后端内部主体通道；
  或先补 `admin/ops` 接口封闭。
- 最终分支与 SHA：`feat/auth-database` @ 本提交
- PR：无
- 提交状态：已提交（本地）
