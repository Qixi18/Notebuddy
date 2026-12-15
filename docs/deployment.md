# NoteBuddy 线上部署与运维

## 共享部署配置清单

以下表格区分 `deploy/.env.production` 的 Compose 输入和容器内实际变量；不要把本地 `.env.example` 中的注释示例直接用于公网部署。`deploy/docker-compose.yml` 是本仓库当前共享部署入口。

| 配置 | Compose 输入或注入方式 | 当前要求 |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | 必填 HTTPS 站点 origin，注入 `GATEWAY_AUTH_BASE_URL`、`GATEWAY_ALLOWED_ORIGINS`、Backend `NOTEBOOK_CORS_ORIGINS` | 必须与实际对外 TLS 地址一致；同源 Web 和认证回调使用这个基址 |
| `POSTGRES_SUPERUSER_PASSWORD` | 必填，仅数据库初始化使用 | 与业务/认证服务密码分开；不作为应用连接身份 |
| `NOTEBUDDY_BUSINESS_PASSWORD`、`NOTEBUDDY_AUTH_PASSWORD` | 必填；Compose 分别构造 Backend `DATABASE_URL` 与 Gateway `GATEWAY_AUTH_DATABASE_URL` | 两个角色和两个数据库独立；连接串由容器入口构造，模板不直接填 `DATABASE_URL` |
| `GATEWAY_INTERNAL_SECRET` | 必填，同时注入 Gateway、Backend 和 Worker | 至少 16 字符；Gateway 签发主体及 HMAC v2 请求签名，Backend 校验 |
| `GATEWAY_AUTH_SECRET` | 必填，仅注入 Gateway | 至少 32 字符，Better Auth 会话签名；不得与内部签名密钥复用 |
| `ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`、`AUTH_EMAIL_FROM` | 必填，仅注入 Gateway | `EMAIL_REQUIRED=true`；发信地址须已验证；Provider 默认 `aliyun-directmail` |
| `DEEPSEEK_API_KEY` | 可选，传给 Backend/Worker，缺省为空 | 服务可启动，但 Notebook 原文件读取及依赖它的 AI 能力不能完成 |
| `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1` | 可选，传给 Backend/Worker，缺省为空 | 个人 AI Provider 凭据加密密钥；必须为 Base64 编码的随机 32 字节。缺失时个人 API Key 保存入口关闭 |
| `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION` | 可选，传给 Backend/Worker，默认 `v1` | 与密钥变量后缀对应；轮换时先部署新版本并保留旧版本密钥 |
| `HTTP_BIND_ADDRESS`、`HTTP_PORT` | 可选，默认 `127.0.0.1:8088` | 仅发布 Web/Nginx；Gateway、Backend 和 PostgreSQL 不直接映射到主机公网 |

Compose 固定向 Backend/Worker 注入 `NOTEBOOK_DEPLOYMENT_MODE=shared`、`NOTEBOOK_REQUIRE_IDENTITY=true`、`NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true`，向 Gateway 注入 `GATEWAY_DEPLOYMENT_MODE=shared`、`EMAIL_REQUIRED=true` 和 `GATEWAY_TRUST_PROXY=true`。Backend 的 shared 启动检查强制身份开关及至少 16 字符内部密钥；`NOTEBOOK_REQUIRE_REQUEST_SIGNATURE` 是本部署显式启用的额外请求 HMAC v2 校验，不能误称为 shared 模式启动检查自动强制。Gateway shared 启动检查强制认证库、会话密钥、HTTPS 基址、显式可信 Origin 和邮件配置，并拒绝 `GATEWAY_ALLOW_MISSING_ORIGIN=true`。

`GATEWAY_AUTH_BASE_URL` 用于 Better Auth 的基础 URL 与回调，`GATEWAY_ALLOWED_ORIGINS` 用于可信请求来源；Gateway 另固定加入 `notebuddy://auth` 深链回调来源。生产 Compose 将两者设置为 `PUBLIC_ORIGIN`。修改域名时同步外层 TLS 代理、这两项及 Backend CORS，并核对客户端回调。`apps/gateway/src/identity/resolve.ts` 为代理请求绑定方法与原始编码路径签发 HMAC v2；Backend `core/identity.py` 在请求签名开关开启时验证。所有内部密钥及数据库口令只放在不提交的生产 env 文件或部署密钥服务中。

## Linux 部署

准备 Docker Engine、支持 `up --wait` 的 Docker Compose v2、可签发证书的 HTTPS 域名，以及已验证发信地址的阿里云 DirectMail。安排维护窗口再部署到已有实例。Compose 使用 PostgreSQL 16，业务库和认证库由两个独立的非超级用户拥有。每个角色只允许连接和迁移自己的库。PostgreSQL 管理员密码只交给数据库容器。

```bash
umask 077
cp -n deploy/production.env.template deploy/.env.production
# 编辑 deploy/.env.production，填写部署参数和独立生成的密钥
docker compose -p notebuddy --env-file deploy/.env.production -f deploy/docker-compose.yml config --quiet
docker compose -p notebuddy --env-file deploy/.env.production -f deploy/docker-compose.yml up -d --build --wait
```

`PUBLIC_ORIGIN` 填写完整 HTTPS origin，例如 `https://notes.example.com`。为两个数据库服务角色、PostgreSQL 管理员和两个 Gateway 用途分别生成随机密钥，可分别执行 `openssl rand -hex 32`。个人 AI Provider 凭据加密密钥使用独立 Secret：必须是 32 个随机字节的 Base64 编码（不是 hex），可执行 `python -c "import base64,os;print(base64.b64encode(os.urandom(32)).decode())"` 生成，并确保 `deploy/production.env.template` 中的 `NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1` 与 `NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION` 由平台 Secret 注入 Backend 和 Worker。真实密钥不得提交到 Git。数据库密码直接填写原值，容器构建连接串时会做 URI 转义。为避免 Compose 插值，包含 `$` 的密码请使用单引号。发信配置用于 shared 模式的注册和验证流程。

`backend-migrate` 和 `gateway-migrate` 分别升级业务库与认证库。迁移成功后，Backend、Worker 和 Gateway 在各自启动时核对 schema。Backend 和 Worker 均显式使用 `NOTEBOOK_DEPLOYMENT_MODE=shared`、`NOTEBOOK_REQUIRE_IDENTITY=true` 及 `NOTEBOOK_REQUIRE_REQUEST_SIGNATURE=true`。Gateway 使用 `GATEWAY_DEPLOYMENT_MODE=shared`，向 Backend 签发与方法及路径绑定的 HMAC。容器镜像按 `uv.lock` 及两个 `package-lock.json` 安装依赖。Web 从站点根路径加载资源，Worker 使用 Web 锁文件中相同版本的 KaTeX 验收生成公式。Backend 镜像里的 `pg_dump` 和 `pg_restore` 与 Compose 数据库服务器同为 PostgreSQL 16。

数据库初始化脚本只在新的 `pg_data` 卷运行。采用旧 Compose 的单角色卷时，先备份业务库、认证库和资源卷，再在独立实例中恢复两份 PostgreSQL dump 和资源，核对各表归属与应用连接，最后安排切换。不要重建原卷来触发初始化。对后续版本升级，先完成备份，停止旧 Web、Gateway、Worker 和 Backend，再运行新版本的启动命令。保持原 PostgreSQL 在维护窗口内运行。升级失败后按经过演练的恢复流程处置。

## HTTPS 和代理

默认只将 Nginx 发布到主机 `127.0.0.1:8088`。PostgreSQL、Gateway 与 Backend 使用容器网络。公网流量经 TLS 终止代理转发到这个本地端口。外层代理位于其他主机时，将 `HTTP_BIND_ADDRESS` 设置为专用私网接口，并通过防火墙限制来源为该代理。

同机部署可在已有 HTTPS 虚拟主机中使用以下配置。

```nginx
client_max_body_size 210m;
location / {
    proxy_pass http://127.0.0.1:8088;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 300s;
}
```

容器 Nginx 保留原始请求 URI、关闭 API 双向缓冲，并以解析后的客户端地址覆盖 `X-Forwarded-For`。默认使用连接对端地址，适用于本地冒烟测试。**公网开放前必须配置并验证逐访客限流。** 否则同一 TLS 代理后的全部用户会共用一个注册与登录限流桶。

部署时自行创建不纳入 Git 的 `deploy/trusted-proxy.conf`，写入实际 TLS 代理的单一地址或专用 CIDR。这里的地址是容器看到的连接对端，可能是 Docker 网桥地址。内层端口应只有 TLS 代理能访问。

```nginx
set_real_ip_from 192.0.2.4/32;
real_ip_header X-Forwarded-For;
```

把地址替换为经核实的代理地址。在 Compose 覆盖文件中把该配置挂载到 Web 容器。

```yaml
services:
  web:
    volumes:
      - ./trusted-proxy.conf:/etc/nginx/conf.d/trusted-proxy.conf:ro
```

部署时先传入 `-f deploy/docker-compose.yml`，再传入覆盖文件。外层 TLS 代理须覆盖客户端传来的同名头，只提交一个真实客户端 IP。公网开放前用不同客户端验证限流桶独立，并确认公网无法绕过外层代理直连内层端口。

默认 Backend 通用文件上限为 200 MiB，容器 Nginx HTTP 请求上限为 210 MiB，为 multipart 留有余量。普通 Notebook 资料还受 DeepSeek Files 路径的 100 MiB 上限约束。可以在未配置 `DEEPSEEK_API_KEY` 的情况下启动服务，普通资料解析会返回 `deepseek_file_provider_required`。调整文件上限时，同步检查 Backend、容器 Nginx 和 TLS 终止层的实际限制。SSE 经过各层代理时须关闭响应缓冲，并检查空闲超时。

## 运行检查与故障定位

```bash
docker compose -p notebuddy --env-file deploy/.env.production -f deploy/docker-compose.yml ps -a
docker compose -p notebuddy --env-file deploy/.env.production -f deploy/docker-compose.yml logs --tail=100 postgres backend-migrate gateway-migrate backend worker gateway web
```

- 迁移任务成功后以状态码 0 退出。其他退出状态从对应任务日志排查权限、数据库目标和迁移问题。API 和 Gateway 持续不健康时，查看数据库连接错误、schema 检查及进程重启次数。
- Backend 健康检查检测本地 HTTP，Gateway `/healthz` 检测网关进程，Nginx 检查静态入口。分别监控真实 HTTPS 路由、认证与邮件送达、数据库连接池、Worker 重启和任务队列积压及租约恢复。Worker 存活无法证明任务系统正在推进。监控及告警接收端由部署环境配置。
- 在 Backend 与 Worker 日志中按 `provider_call_failed provider=deepseek` 计数并按 `operation`、`reason` 或 `status` 聚合。在 Gateway 日志中按 `provider_call_failed provider=aliyun-directmail` 统计发信失败。部署人员负责配置告警阈值、接收端及测试事件。
- `bash deploy/smoke-test.sh` 可在装有 Docker Compose v2、Bash、curl、flock 和 coreutils 的 Linux 主机运行。它使用临时项目和合成值，验证构建与迁移、嵌套路由刷新、匿名会话与签名转发、数据库角色隔离及备份恢复。请在测试主机运行，保留终端输出作为验证记录。

## 定时备份与隔离恢复

`deploy/backup.sh` 将业务库、认证库和资源卷保存为一份带 SHA-256 清单的备份。脚本会暂时停止正在运行的 Web、Gateway、Worker 与 Backend，在数据库保持运行时抓取两份 dump 和资源归档，随后重新启动先前运行的服务。备份期间避免部署、人工写库或运行其它写入任务。脚本用锁防止同时写入同一备份目录，并在写完整份备份后发布目录。

```bash
bash deploy/backup.sh deploy/.env.production notebuddy /srv/notebuddy-backups
```

部署人员可在主机 cron 配置每日低峰运行。先手动验证，用能管理 Docker 的账号执行，并确保备份目录和日志仅对该账号开放。

```cron
0 3 * * * /usr/bin/bash /srv/notebuddy/deploy/backup.sh /srv/notebuddy/deploy/.env.production notebuddy /srv/notebuddy-backups >> /srv/notebuddy-backups/backup.log 2>&1
```

备份包含用户和认证数据，应限制访问，复制到加密的异地存储，并监控备份任务退出状态、最新成功时间和磁盘容量。安排保留策略和定期恢复演练。仓库中的 cron 示例需要由部署人员安装。

恢复演练使用专门的 env 文件、新的 Compose 项目名和可信备份。恢复脚本校验两个 dump 与资源归档的哈希，启动隔离的数据库容器，并在两个独立事务中以各自服务角色还原数据库。资源归档写入新项目的资源卷。

```bash
bash deploy/restore.sh /secure/notebuddy-restore.env notebuddy-restore-drill1 \
  /srv/notebuddy-backups/<backup-directory>
```

在隔离项目核对 schema、认证主体与业务归属、原文件和派生文件。脚本只启动 PostgreSQL。若演练需要启动应用，使用原备份对应的应用版本及隔离域名，并隔离邮件与付费模型。记录核验结果，并按临时资源清理流程移除演练项目。备份失败留下的 `.partial-*` 目录与未完成的恢复项目用于排查或清理。

分支保护与其他维护事项见 [运行与备份操作](operations.md)。
