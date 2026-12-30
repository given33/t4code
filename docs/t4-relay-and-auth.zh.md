# 在 VPS 上自建 T4 Relay

这套配置适合用 Docker Compose 部署 PostgreSQL 和 T4 Relay，用自己的 Google 账号登录，再从手机连接电脑。VPS 只运行容器，源码可以在另一台电脑上构建。

如果手机和电脑已经能通过局域网或 Tailscale 互访，可以直接配对。只想用 Google 账号找到设备，也可以看 [Google 设备目录](./t4-relay-and-auth.md#google-devices)。

## 1. 准备域名和 Google 登录

先确定 Relay 对外使用的 HTTPS 地址。下文用 `https://relay.example.com` 举例，请换成你的域名。

在 Google Cloud 里创建 [Web 应用类型的 OAuth 客户端](https://developers.google.com/identity/protocols/oauth2/web-server)，把下面的地址加入「已获授权的重定向 URI」。域名、路径和末尾斜杠必须与 Relay 发起登录时使用的地址完全一致。

```text
https://relay.example.com/v1/t4/auth/google/callback
```

这一步只需要一个 Web 客户端。Google 回调 Relay 后，Relay 会把你送回桌面端或手机端。客户端密钥只填在服务器上。若 Google 应用还在测试阶段，记得把要登录的账号加入测试用户。

## 2. 准备镜像和配置

VPS 需要 Docker 和支持 `--wait`、`start_interval` 的 Compose 插件。把 [compose.yaml](../infra/relay/t4/compose.yaml) 和 [.env.example](../infra/relay/t4/.env.example) 放进同一个私有目录。以后都在这个目录操作，换目录可能导致 Compose 使用另一组数据卷。

```bash
umask 077
cp -n .env.example .env
openssl rand -hex 32
```

把最后一行生成的随机值填进 `.env`。密码会拼进数据库连接地址，建议直接用生成的十六进制字符串。

| 配置项                                                       | 填什么                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`                                          | 刚生成的密码。已有数据库继续用原密码                               |
| `RELAY_PUBLIC_ORIGIN`                                        | `https://relay.example.com`，不带路径                              |
| `T4_AUTH_GOOGLE_CLIENT_ID` 和 `T4_AUTH_GOOGLE_CLIENT_SECRET` | 上一步同一个 Web 客户端的 ID 和密钥                                |
| `T4_AUTH_ALLOWED_EMAILS`                                     | 允许登录的 Google 邮箱，多个用英文逗号隔开。模板默认关闭公开注册   |
| `T4_RELAY_IMAGE`                                             | 已发布的 `ghcr.io/imetn/t4code-relay` 标签或摘要，或下文的本地镜像 |

不要把 `.env`、完整的 Compose 配置输出、登录回调链接或隧道令牌贴到公开讨论区。

### 已经拿到预打包的镜像

如果目录中有 `t4code-relay.tar.gz`，执行 `docker load -i t4code-relay.tar.gz`。确认 `.env` 中有 `T4_RELAY_IMAGE=t4code-relay:local`，直接前往第 3 步。

### 自行构建镜像

在装有 [Vite+](https://viteplus.dev/guide/) 和 Docker 的构建机上，进入项目根目录。这里以 x86 VPS 为例，ARM 服务器请改用 `linux/arm64`。跨架构构建需要 Docker 支持相应目标平台。

```bash
vp install --frozen-lockfile --filter=t3code-relay... --filter=@t3tools/scripts...
vp run build:t4-relay
docker buildx build --platform linux/amd64 --load -t t4code-relay:local -f infra/relay/t4/Dockerfile .
docker save t4code-relay:local | gzip > t4code-relay.tar.gz
```

把压缩包传到 VPS，执行 `docker load -i t4code-relay.tar.gz`，在 `.env` 里设置 `T4_RELAY_IMAGE=t4code-relay:local`。VPS 仍需拉取 PostgreSQL 镜像。开启下文的隧道入口时，还会拉取 `cloudflared`。

## 3. 配置访问入口和托管隧道

**先让手机能访问 Relay。** 如果已有 Nginx 或 Caddy，把公网域名反代到宿主机的 `http://127.0.0.1:8787` 即可。PostgreSQL 只在容器网络内开放。

也可以用 Cloudflare Tunnel 作为入口。在 Cloudflare 创建一条远程管理的隧道，为它添加公开主机名 `relay.example.com`，服务地址填 `http://relay:8787`。这里的 `relay` 是 Compose 服务名，填 `localhost` 会指向入口容器自己。把下面两项写进 `.env`，确认这个域名不会先跳到另一层网页登录页。

```dotenv
COMPOSE_PROFILES=tunnel
RELAY_INGRESS_TOKEN=替换为这条入口隧道的令牌
```

**再决定手机如何连接电脑。** 如果想在 T4 Connect 打开「发布此环境」，让 Relay 为电脑分配访问地址，按 [Cloudflare 指南](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/) 创建专用 API Token。只给目标账号的 Cloudflare Tunnel 写入权限和目标区域的 DNS 写入权限。入口隧道令牌无法代替这个 API Token。

```dotenv
CLOUDFLARE_API_TOKEN=替换为专用的API令牌
CLOUDFLARE_ACCOUNT_ID=替换为账号ID
RELAY_TUNNEL_ZONE_NAME=example.com
# RELAY_TUNNEL_ZONE_ID=对应区域ID
# RELAY_TUNNEL_NAMESPACE=t4
```

区域名填 Cloudflare 管理的 DNS 区域。默认按名称[查询区域](https://developers.cloudflare.com/api/resources/zones/methods/list/)，也可以直接给出区域 ID。同一区域内有多台 Relay 时，请为每台设置不同的 `RELAY_TUNNEL_NAMESPACE`。

如果只想同步活动，跳过这组配置，关闭「发布此环境」，保留「发布智能体活动」。要打开远程会话，仍需另行配对并能通过局域网、Tailscale 或 HTTPS 连到电脑。

## 4. 启动并从手机验收

```bash
docker compose config --quiet
docker compose up -d --wait
curl -fsS http://127.0.0.1:8787/health
curl -fsS https://relay.example.com/.well-known/t4-relay-auth
```

本机健康检查应返回 `ok: true`。公网发现接口应返回 `"mode":"relay-google"`，`issuer` 应与公网地址一致。只通过这两项还不能证明登录和远程访问可用。

1. 在桌面端打开「设置 → 连接 → 自建 Relay 服务」，填入并保存「Relay 地址」，选择用 Google 登录。
2. 在这台电脑的「共享与访问」里开启 T4 Connect，按需要打开「发布此环境」。保持电脑在线。
3. 手机上打开「设置 → T4 账户 → Relay 服务器地址」，保存同一个 Relay 地址，用同一个 Google 账号登录。若开启了新设备审批，在已连接的设备上批准。
4. 手机切到蜂窝网络，在环境列表选择这台电脑并打开一个会话。若还开着 Tailscale，这一步可能走直连。要单独验证托管隧道，请在没有直连路径的网络下检查。

无桌面的服务器可以用 CLI。启动服务时也要保留 `T3CODE_RELAY_URL`。

```bash
export T3CODE_RELAY_URL=https://relay.example.com
t3 connect login --headless
t3 connect link
# 启动或重启这台机器的 T4 服务
t3 connect status
```

`link` 默认申请托管隧道，只同步活动时改用 `t3 connect link --publish-only`。`t3 connect publish` 和 `t3 connect publish --disable` 分别开启和关闭活动同步。要解除环境关联，请用 `t3 connect unlink`。

独立部署版只在电脑在线时转发 Webhook，离线时不排队。发布活动不会触发手机远程推送或实时活动更新。升级后可在 `/health` 的 `capabilities` 中查看支持情况，旧客户端可能仍显示相关开关。

只想发现同一 Google 账号下的设备，可以在两端打开「设置 → 环境 → Google 设备」登录，无需配置 Relay。发现设备后，两端仍需有可互通的网络地址。

## 5. 遇到问题时

- **手机无法保存 Relay 地址**。确认 `/.well-known/t4-relay-auth` 返回 JSON，登录方式为 `relay-google`，`issuer` 与公网地址一致。若返回 404、HTML 页面或 502，先检查代理路由和 Relay 日志。手机自定义地址只支持已开启 Google 登录的 Relay。

- **初始化卡在 `host_request_approver`**。升级镜像后用原来的数据卷再执行 `docker compose up -d --wait`，服务会从未完成的迁移继续。不要删库或手改迁移记录。
- **登录回调只看到 502**。在本机查看 `docker compose logs --tail 100 relay`，找 `Google sign-in failed`。先在容器内执行下方命令，检查能否从容器访问 Google。即使返回 404 或 405，也说明收到了 HTTP 响应。若超时或域名解析失败，检查容器 DNS、防火墙和出站 HTTPS。若用 `T4_AUTH_GOOGLE_TOKEN_URL`，请检查实际转发地址，只使用自己信任的 HTTPS 服务。
- **Google 拒绝换取令牌**。核对 Web 客户端 ID 和密钥是否配套，回调地址是否完全一致。更新配置后运行 `docker compose up -d --wait`，重新发起登录，别刷新旧回调页。
- **`managed_endpoint_not_configured`**。检查第 3 步的托管隧道变量，尤其是只配了入口隧道的情况。修改 `.env` 后用 `docker compose up -d --wait` 重建服务。
- **登录成功却看不到电脑**。先核对两端的 Relay 地址和账号，再检查电脑是否实际发布、是否在线、是否仍在等待审批。不同邮箱合并到同一账号的配置见 [账号映射](./t4-relay-and-auth.md#unifying-multiple-emails-or-migrating-from-clerk-t4_auth_identity_map)。

```bash
docker compose exec -T relay node -e 'fetch("https://oauth2.googleapis.com/token", {signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status))'
```

## 6. 升级与备份

升级前备份 PostgreSQL、`.env` 和 Relay 的 `state` 卷。保留 `relay-keys.json`，它关系到现有设备的登录和信任。使用仓库镜像时，选好新版本再执行 `docker compose pull relay`。使用本地镜像时先导入新包。最后执行 `docker compose up -d --wait`。不要在正式环境执行 `docker compose down -v`，它会删除数据卷。

首次升级会清掉旧的连接令牌缓存，下次需要时再从 Cloudflare 获取。清缓存不会撤销 Cloudflare 上的令牌。如果旧数据库或备份可能外泄，请按 [Cloudflare 的令牌轮换说明](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/) 轮换受影响隧道的令牌，更新连接器并断开未授权连接。轮换后如需让旧缓存失效，先停止 Relay，只移走状态目录中的 `connector-token.key`，再启动 Relay 并重新连接相关电脑。请保留 `relay-keys.json`。
