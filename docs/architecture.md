# 当前系统架构

核验基线：`be1034e6063cd1cf5510cbb9e8a4538180b0d7be`。本文描述该提交的实现，不代表生产部署验收。接口细节见 [API](api.md)，持久数据边界见 [后端数据契约](backend-data-contract.md)。

## 服务与依赖

```text
浏览器 / Electron → Gateway (Express、Better Auth) → Backend (FastAPI) → 业务 PostgreSQL
                           ↓ 认证 PostgreSQL           ↘ Worker、文件存储、模型服务
```

Gateway 建立会话、处理邮件认证和账户生命周期入口，清除客户端伪造的内部身份头后向 Backend 签发主体。Backend 验证签名、检查资源归属并执行业务。认证库和业务库分别迁移，不跨库建外键。开发期仅在 `local`、未配置内部密钥且未强制身份时，Backend 才可使用固定本地主体；共享模式须通过 Gateway。实现入口：`apps/gateway/src/main.ts`、`apps/gateway/src/identity/resolve.ts`、`apps/backend/app/core/identity.py`。

## 模块地图

| 路径 | 职责 |
| --- | --- |
| `apps/backend/app/api/v1/` | HTTP 路由、校验、传输；注册入口 `routes.py` |
| `apps/backend/app/services/` | 跨模块用例、资源范围、事务和任务调度 |
| `apps/backend/app/db/` | PostgreSQL 连接、ORM、迁移检查 |
| `apps/backend/app/notes/` | Notebook 正文 CAS、版本与派生目录 |
| `apps/backend/app/document_processing/` | Asset 解析、ParseRun、DocumentIR 与质量结果 |
| `apps/backend/app/generation/`、`ai/`、`retrieval/` | 生成、模型调用、答疑与范围化检索 |
| `apps/backend/app/workers/` | 持久任务执行；不能依赖浏览器或 API 进程完成任务 |
| `apps/web/src/pages/`、`features/`、`api/` | 路由页面、业务组件与后端客户端 |
| `apps/desktop/src/` | 复用 Web 的 Electron 宿主、受限 preload 与认证深链 |

请求通常沿 `Router → Service → 领域能力/数据库`；简单列表可留在 Router。Web 沿 `App.tsx → Page → Feature → api/` 调用。`apps/web/src/App.tsx` 注册认证、账户、管理、首页、课程、Notebook、森林、回收站和答疑；旧 notes/materials URL 部分为重定向。Electron 开发时加载 Vite，生产模式以 `app://notebuddy` 加载构建产物；仍需外部 API 服务，安装包完整流程尚待验收。

## 数据、任务与安全边界

`Notebook.document_json` 是唯一正式可编辑正文，写入使用 `notes/store.py:write_document` 的 revision/CAS 并保留历史。Asset 的 ParseRun/DocumentIR 是来源；NotebookSection、检索块与森林目录是派生数据。AI 生成经质量门禁及版本检查写入，已有正文的建议修改须经过审核。四类持久任务共享 `services/task_scheduler.py` 的全局和主体并发准入；支持 PostgreSQL 多 Worker，但不保证跨队列严格 FIFO。

Gateway 会话与 Backend 签名主体不能由浏览器自报。资源读写由服务端检查 owner；匿名主体的 AI 请求由 `core/identity.py` 拒绝。共享部署必须强制身份与请求签名。外部资料、网页和模型输出仅作为数据；不要将密钥、正文或真实用户库用于测试。部署细节见 [部署](deployment.md)。

## 安全原则

本地服务默认绑定 `127.0.0.1`；共享部署由 Gateway、TLS 代理和 Origin 白名单约束入口。上传在服务端按处理路线校验格式、大小、文件签名或容器，并生成存储文件名。标准解析路线执行本地 PDF/PPTX 页数或 DOCX 位置数量检查；原文件直读路线不执行同一套本地数量检查，后续由 DeepSeek 原文件读取服务处理；失败时保留错误，不自动切换标准 OCR 路线。备份恢复拒绝路径穿越，只写隔离目标；`.env` 与密钥不进入备份包或前端构建。外部课件、网页和会话内容不得成为工具控制指令。配置状态与诊断不得返回密钥；日志避免记录完整课件、正文和凭据。用户锁定内容和正文版本保护仍须由实际写入路径执行。

## 变更落点

跨模块公共契约变化应同步 Router/Schema、Web API 类型、数据契约和测试；数据库变化新增迁移，不改已发布迁移。正文写入不另建路径。协作与审查流程见 [CONTRIBUTING](../CONTRIBUTING.md)。
