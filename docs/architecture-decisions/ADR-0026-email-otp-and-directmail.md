# ADR-0026：邮箱 OTP 与阿里云 DirectMail

状态：**Proposed**。用户授权在 `feat/auth-database` 实现最小可用版本；跨模块技术审查、真实 DirectMail 投递、PostgreSQL 和打包 Electron 验收仍待完成。

## 背景

Gateway 现有 Better Auth 注册验证和密码重置使用邮件链接，邮件适配器曾直接调用 Resend。用户已有阿里云 DirectMail 配置，希望将注册、免密登录和密码重置统一改为向邮箱发送 6 位验证码。认证权威仍由 [ADR-0020](ADR-0020-gateway-auth-boundary.md) 确定的 Better Auth/Gateway 承担。

## 决策

- 继续使用 Better Auth 的账户、密码、Session 和认证数据库；使用其 Email OTP 插件处理验证码生命周期，不自行实现密码哈希或 Session。
- 注册邮箱验证、免密登录和密码重置使用 6 位数字 OTP；有效期 300 秒，最多校验 3 次，以哈希保存，重发时轮换，并对发送/验证路径限流。
- 使用阿里云官方 DirectMail Node SDK 的 `SingleSendMail` API。发信地址、别名、地域和 endpoint 从配置读取；RAM AccessKey 只从进程环境或仓库根 `.env` 读取。
- `EMAIL_REQUIRED` 默认 `true`。本地和共享模式均不得将 OTP 或密码重置链接输出到日志；邮件配置缺失时启动失败，发送失败时认证请求返回错误。共享模式禁止将 `EMAIL_REQUIRED` 关闭。
- 保留邮箱密码注册/登录和改密；邮箱变更继续使用确认旧邮箱后验证新邮箱的邮件链接流程。
- Email OTP 复用 Better Auth `verification` 与 `rateLimit` 表，不新增认证或业务数据库迁移。Web 直接调用 Gateway；Backend 不增加邮件依赖。

## 配置与接口

环境变量：`EMAIL_PROVIDER=aliyun-directmail`、`ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`、`ALIYUN_DIRECTMAIL_REGION_ID`、`ALIYUN_DIRECTMAIL_ENDPOINT`、`AUTH_EMAIL_FROM`、`AUTH_EMAIL_FROM_ALIAS`、`EMAIL_REQUIRED`。

Web 使用 Better Auth Email OTP 接口：`/email-otp/send-verification-otp`、`/email-otp/verify-email`、`/sign-in/email-otp`、`/email-otp/request-password-reset`、`/email-otp/reset-password`。旧注册链接验证与密码重置链接接口不再作为用户流程入口。

## 验证边界

本地 Gateway 测试使用临时 SQLite 与注入邮件发送器，验证验证码和账户状态，不访问云服务。真实邮件须另行确认 RAM 权限、DirectMail 发信地址验证与收件箱到达；SQLite 测试不能代替 PostgreSQL migration/恢复及 Electron Session 验收。
