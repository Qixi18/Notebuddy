# NoteBuddy

NoteBuddy 是围绕课程与 Notebook 的学习工作区，提供资料上传、笔记生成和编辑、知识森林与课程答疑。当前以本地 Web 为主要运行形态；Electron 复用 Web，安装包完整流程仍待验收。

## 组成

- `apps/web`：React、TypeScript、Vite 页面。
- `apps/gateway`：Express、Better Auth、会话与代理。
- `apps/backend`：FastAPI、业务 PostgreSQL、资料处理及 Worker。
- `apps/desktop`：Electron 宿主及打包配置。
- `deploy`：共享部署；`scripts`：本地准备、启停和检查。

正式正文为 `Notebook.document_json`，写入受 revision/CAS 保护；DocumentIR 是来源。认证库与业务库为两个独立 PostgreSQL 数据库。详见 [架构](docs/architecture.md)、[数据契约](docs/backend-data-contract.md)、[API](docs/api.md)。

## Windows 本地启动

需要 PowerShell 7、uv、Node.js 22.22.2 或更新版本及预先创建的业务库和认证库。参考 `.env.example` 配置本机连接、密钥和邮件服务；不要提交 `.env`。最低配置入口：Backend 业务库 `DATABASE_URL`、独立认证库 `GATEWAY_AUTH_DATABASE_URL`、内部请求签名 `GATEWAY_INTERNAL_SECRET`、认证会话 `GATEWAY_AUTH_SECRET`、DirectMail 邮件配置。启用资料读取与 AI 生成等能力还需 `DEEPSEEK_API_KEY`。自动测试另用 `NOTEBOOK_TEST_DATABASE_URL` 和 `GATEWAY_AUTH_TEST_DATABASE_URL` 两个隔离测试库；具体要求及默认值以 `.env.example`、配置源码为准。脚本不创建数据库角色或数据库。

```powershell
pwsh -NoProfile -File .\scripts\setup.ps1
pwsh -NoProfile -File .\scripts\dev.ps1 -Check
.\scripts\dev.ps1 start
.\scripts\dev.ps1 status
.\scripts\dev.ps1 stop
```

`-Check` 不开端口或迁移数据库。`start` 对配置的本地数据库执行迁移并启动 Worker、Backend、Gateway 和 Web，不托管 PostgreSQL。Web 为 http://127.0.0.1:5173，Gateway 为 8080，Backend 为 18000。日志位于 `data/logs/local-dev/`；`start -Restart` 可重启脚本记录的旧服务。详情见 [本地运维](docs/operations.md)。Desktop 另按 [桌面说明](apps/desktop/README.md)启动。

## 验证与协作

```powershell
pwsh -NoProfile -File .\scripts\test.ps1
```

测试需独立 PostgreSQL 测试库；真实 OCR 用 `-RealOcr`。自动检查不代表真实资料、模型、邮件、浏览器或安装包验收。参见 [验收指南](docs/acceptance.md)、[部署](docs/deployment.md)、[架构](docs/architecture.md)、[数据契约](docs/backend-data-contract.md)、[API](docs/api.md)、[本地运维](docs/operations.md)、[Agent 规则](AGENTS.md)和[协作流程](CONTRIBUTING.md)。
