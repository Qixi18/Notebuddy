# 当前验证与验收指南

本页定义如何验证当前代码，不保存历次开发的通过数字。历史结果在对应 Git 提交及 PR 中查阅。自动化通过、浏览器检查、真实资料、真实模型、邮件投递和部署验收须分别报告。

## 环境与命令

先阅读 [README](../README.md) 准备依赖。测试必须使用隔离的业务及认证 PostgreSQL 测试库、临时数据目录；不得把开发库或用户库用作迁移/恢复测试。`pwsh -NoProfile -File .\scripts\dev.ps1 -Check` 仅检查依赖。完整自动检查入口：

```powershell
pwsh -NoProfile -File .\scripts\test.ps1
```

`scripts/test.ps1 -Check` 仅核对测试依赖，不运行测试或构建；与 `scripts/dev.ps1 -Check` 的启动依赖检查范围不同。无 `-Ci` 的完整脚本运行 Backend Ruff/pytest、Web 行为测试与生产构建、Gateway 构建与行为/集成测试、Desktop 主进程构建与 Cookie 策略测试。`-Ci` 是精简检查，Gateway 集成测试由 CI 的独立 job 承担；运行前核对脚本选项与测试库连接。Gateway 测试数据库必须名为 `notebuddy_auth_test`，Backend 测试库须以 `_test` 结尾，且不得与开发库或真实用户库共用。真实 OCR 需显式选择 `-RealOcr`，付费模型和真实邮件另行授权。每次记录提交 SHA、命令、退出码、通过/失败/跳过数及数据来源。

## 验收矩阵

| 领域 | 应验证的结果 | 额外人工/集成检查 |
| --- | --- | --- |
| 数据库 | 双库迁移、schema head、错误库拒绝、备份恢复 | 隔离副本中的回滚演练 |
| 身份 | 注册、OTP、会话失效、跨账户拒绝、认领/注销状态 | 真实收件箱、共享部署异常恢复 |
| Notebook | 创建、编辑、CAS 冲突、版本恢复、锁定内容 | 浏览器连续编辑与并发保存 |
| 资料 | 格式/大小校验、Asset/ParseRun/IR、重试 | 真实 PDF/图片、表格、公式、来源页 |
| 生成和 Agent | 质量门禁、证据范围、确认修改、失败恢复 | 真实模型内容质量与费用 |
| Worker | 四类任务准入、主体限制、租约、取消 | 多进程与中断恢复 |
| Web | 认证、课程、Notebook、森林、答疑、窄屏导航 | 真实浏览器交互与视觉布局 |
| Desktop | 主进程构建、Cookie 与深链 | 实际窗口、安装包、登录和 API 连通 |
| 运维 | 启停、日志、迁移、备份与恢复 | 干净目录及隔离部署演练 |

健康端点、HTTP 200、构建成功或合成夹具只证明对应范围；不代表完整用户旅程或真实模型质量。本次文档治理不触碰真实用户数据库、不调用付费模型或真实邮件。

## 契约与现有测试入口

| 契约 | 对应自动化测试文件 |
| --- | --- |
| 正文读写、版本与冲突 | `apps/backend/tests/test_notebook_document_v2.py`、`apps/web/tests/notebook-workspace-save-conflict.test.tsx` |
| Notebook 生命周期与并发创建 | `apps/backend/tests/test_notebook_lifecycle.py` |
| 资料上传与解析 | `apps/backend/tests/test_asset_upload_service.py` |
| PostgreSQL 迁移与归属 | `apps/backend/tests/test_pg_migrations.py`、`apps/backend/tests/test_resource_ownership.py` |
| 主体生命周期和用户管理 | `apps/backend/tests/test_principal_lifecycle.py`、`apps/backend/tests/test_user_admin_permissions.py` |
| Worker 并发 | `apps/backend/tests/test_worker_fairness.py` |
| Gateway 认证与 Outbox | `apps/gateway/tests/email-otp.integration.test.mjs`、`apps/gateway/tests/claim-outbox.test.mjs` |
| Web 认证与 Desktop Cookie | `apps/web/tests/auth-gate.test.tsx`、`apps/desktop/tests/auth-cookie-policy.test.mjs` |

文件存在只说明有自动化入口；必须以本次实际执行结果记录通过、失败或跳过。CI、真实浏览器、真实资料、付费模型、真实邮件投递、Desktop 安装包和生产部署分别记录。
