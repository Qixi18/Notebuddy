# NoteBuddy 线上部署与运维手册（Shared 双 PostgreSQL 模式）

本文档说明如何使用 `deploy/docker-compose.yml` 将 NoteBuddy 以 **shared（多用户共享）** 模式部署到 Linux 服务器，并配齐双库隔离、定时备份与分支保护。

## 1. 架构概览

`deploy/docker-compose.yml` 启动五个服务：
- `postgres`：PostgreSQL 16，通过 `deploy/init-databases.sh` 自动创建最小权限应用角色（`NOSUPERUSER`）以及相互隔离的两个数据库：`notebuddy_business`（业务库）与 `notebuddy_auth`（认证库）。
- `backend`：FastAPI 业务服务（启动前自动执行 `pg_migrate upgrade head` 与 `pg_check` 跨库检查），强制开启 `NOTEBOOK_REQUIRE_IDENTITY=true` 与 `NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true`（方法+路径绑定 HMAC v2）。
- `worker`：后台异步任务进程（文档解析、AI 笔记生成、知识森林关联、账户认领与注销清理）。
- `gateway`：Node.js 认证网关（启动前自动应用 `0001..0003` 认证迁移），使用 PostgreSQL `"rateLimit"` 表持久化限流，统一签发内部主体凭据。
- `web`：Nginx 静态站点与 `/api/` 反向代理（关闭缓冲以支持 Agent SSE 流式答疑）。

## 2. 快速部署

```bash
cp deploy/.env.production.example deploy/.env.production
# 编辑 deploy/.env.production，填写真实 HTTPS 域名、随机密钥、PostgreSQL 密码与阿里云 DirectMail 凭据
docker compose --env-file deploy/.env.production -f deploy/docker-compose.yml up -d --build
```

> **HTTPS 说明**：生产环境必须在 `web` 前配置 TLS 终止（如 Caddy / Nginx + Let's Encrypt / 云负载均衡），并将 `PUBLIC_ORIGIN` 设为 `https://...`，确保 `HttpOnly; Secure; SameSite=None` 会话 Cookie 正常工作。

## 3. 定时双库备份示例（Linux Cron）

业务库与认证库必须成对备份到独立备份目录：

```cron
0 3 * * * /usr/bin/docker compose --env-file /srv/notebuddy/deploy/.env.production -f /srv/notebuddy/deploy/docker-compose.yml exec -T postgres pg_dump -Fc -U postgres notebuddy_business > /srv/backups/biz-$(date +\%F).dump && /usr/bin/docker compose --env-file /srv/notebuddy/deploy/.env.production -f /srv/notebuddy/deploy/docker-compose.yml exec -T postgres pg_dump -Fc -U postgres notebuddy_auth > /srv/backups/auth-$(date +\%F).dump
```

恢复演练须在隔离临时库执行，详细命令见 [docs/operations.md](operations.md)。

## 4. GitHub 分支保护检查清单

上线前建议在仓库 `Settings -> Rules -> Rulesets` 中为 `main` 与 `fix/overall-debug-integration` 开启保护：
1. 禁止直接推送与强制推送（Require a pull request before merging）；
2. 勾选必需状态检查：`quality`、`backend-postgresql`、`gateway-postgresql`；
3. 要求至少 1 名协作者批准或独立交叉审查后合并。
