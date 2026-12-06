# VideoAIGuard 共享缓存后端服务（自建 / 社区众包部署指南）

本服务是 VideoAIGuard 的独立后端网关，负责为浏览器扩展提供社区共享缓存与反馈同步，无外部数据库依赖（内置高性能嵌入式 LMDB 存储）。社区成员只需一台低配 VPS（1 核 512 MB 内存即可）即可快速搭建一个独立的共享节点，并在扩展设置中自由切换接入。

## 核心能力

- **广告与 AI 文案共享缓存**：按分 P 存储广告区间、AI 感评分与人工文案标注，支持首页视频卡片 30 条合批查询。
- **历史归档自动回源**：本机查不到旧记录时，自动向 `CACHE_WORKER_ORIGIN`（默认公共归档）回源读取，新写入保留在本地 LMDB。
- **AI 评论核验与复核（可选）**：收到举报后独立向 B 站核对作者 UID、昵称、账号 LV 等级与评论原文，交由配置的复核模型判定后发布共享黑名单。未配置复核模型密钥时，广告与 AI 文案缓存仍完全正常使用。
- **安装签名鉴权与多维限流**：扩展本地生成不可导出的 ECDSA P-256 密钥对并自动向 `/auth/register` 注册公钥，所有 `/api/*` 请求携带时间戳、一次性随机数与请求体 SHA-256 摘要签名，并按 IP、安装 ID、接口与全局总量限流。

---

## 方式一：Docker Compose 一键部署（推荐）

需要安装 Docker 与 Docker Compose。

### 1. 获取后端代码并配置环境变量

```bash
git clone https://github.com/ZeroTang05/VideoAIGuard-backend.git
cd VideoAIGuard-backend/server
cp .env.example .env
```

编辑 `.env` 按需修改：
- **自定义端口**：修改 `HOST_PORT`（默认 `8787`），例如改为 `HOST_PORT=9876`。
- **反代信任地址**：默认 `CACHE_TRUST_PROXY=loopback, uniquelocal`，同时覆盖宿主机直连反代和 Docker 容器网桥/内网反代，确保识别 `X-Forwarded-Proto: https` 与客户端真实 IP；也可按需设为精确跳数（如 `1`）或具体反代网段（如 `172.16.0.0/12`）。
- **AI 评论服务端复核（可选）**：填写 `MINIMAX_BASE_URL`、`MINIMAX_API_KEY`、`MINIMAX_MODEL`（不填则仅关闭评论共享复核，广告与文案缓存不受影响）。

### 2. 启动并检查健康状态

```bash
docker compose up -d
curl http://127.0.0.1:8787/
# 正常返回：{"success":true,"data":{"service":"videoadguard-cache-server","version":1}}
```

数据默认持久化在当前目录的 `./data/cache.lmdb`。

---

## 方式二：Node.js 直接部署（systemd）

需要 Node.js 22 或 24。

```bash
cd VideoAIGuard-backend/server
npm ci
npm run build
```

生产环境推荐使用 [`videoadguard-cache.service`](./videoadguard-cache.service)，将环境变量写入 `/etc/videoadguard-cache.env`（权限设为 `600`，仅管理员可读），默认监听 `127.0.0.1:8787`，数据目录为 `/var/lib/videoadguard-cache/cache.lmdb`。

---

## 配置 HTTPS 反向代理

生产模式下（`NODE_ENV=production`），除本机调试外网关要求通过 HTTPS 访问，由反向代理终结 TLS 并转发到后端端口（默认 `8787`）。

### Caddy 示例（自动申请证书）

```caddyfile
vag-api.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

### Nginx / OpenResty 示例

```nginx
location ^~ / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

> 安全提示：直接暴露在公网且前面没有 CDN 时，建议将 `X-Forwarded-For` 设为 `$remote_addr` 覆盖客户端自带的伪造头，确保按 IP 限流准确生效。后端端口仅对本机或内网反代开放。

---

## 在扩展中切换到自建节点

1. 点击浏览器工具栏的 VideoAIGuard 图标打开设置弹窗。
2. 滚动到底部的 **「共享后端」** 卡片，填写你的节点地址（支持标准 HTTPS 域名与自定义端口，如 `https://vag-api.example.com` 或 `https://vag-api.example.com:8443`；本机开发调试可填 `http://127.0.0.1:8787`）。
3. 点击 **「测试连接」**，提示「共享后端连接正常」后即自动生效，扩展会在首次请求时自动向新节点注册安装公钥。点击 **「恢复默认」** 可随时切回官方节点。

---

## 环境变量说明

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `8787` | 服务监听端口 |
| `CACHE_BIND_ADDRESS` | 系统默认 | 监听网卡地址（systemd 单元使用 `127.0.0.1`，Docker 内使用 `0.0.0.0`） |
| `HOST_BIND_ADDRESS` | `127.0.0.1` | 仅 `docker-compose.yml` 使用，宿主机绑定网卡 |
| `HOST_PORT` | `8787` | 仅 `docker-compose.yml` 使用，宿主机对外映射端口 |
| `DB_PATH` | `./data/cache.lmdb` | LMDB 数据目录（Docker 内固定为 `/data/cache.lmdb`） |
| `CACHE_TRUST_PROXY` | Docker 默认 `loopback, uniquelocal` | 可信反向代理地址、网段列表或跳数（如 `loopback, uniquelocal`、`1`、`172.16.0.0/12`） |
| `CACHE_WORKER_ORIGIN` | `https://videoadguard-api.0100320.xyz` | 历史归档回源 HTTPS 地址 |
| `MINIMAX_BASE_URL` | — | AI 评论复核的 Anthropic 兼容基础地址（如 `https://api.minimaxi.com/anthropic`） |
| `MINIMAX_API_KEY` | — | AI 评论复核 API 密钥（仅保存在服务端） |
| `MINIMAX_MODEL` | — | AI 评论复核模型名（如 `MiniMax-M3.1-Flash`） |
| `COMMENT_REVIEW_EFFORT` | 模型默认 | 可选思考强度：`low`、`medium`、`high` |
| `BILIBILI_REVIEW_COOKIE` | — | 可选：B 站评论接口需要登录时填写复核账号 Cookie |

---

## API 路由清单

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/` | 公开健康检查，返回 `{ success: true, data: { service, version } }` |
| `POST` | `/auth/register` | 自动登记扩展安装 P-256 公钥（需提供私钥签名证明） |
| `GET` | `/api/session` | 检查当前安装签名身份 |
| `GET` / `POST` | `/api/cache/:bvid`、`/api/cache/part` | 查询、保存按分 P 的广告检测缓存 |
| `GET` / `POST` | `/api/ai-script/:bvid`、`/api/ai-script/part` | 查询、保存按分 P 的 AI 文案评分 |
| `POST` | `/api/ai-script-label/part` | 保存当前分 P 的人工文案标注 |
| `GET` / `POST` | `/api/ai-comment-blocklist` | 下载共享屏蔽 UID 名单；提交 `{ aid, replyId, uid, text, rootId? }` 申请服务端核验复核 |
| `POST` | `/api/batch` | 批量查询视频标签（每次最多 30 个 BV 号） |
| `GET` / `POST` | `/api/archive/…` | 代理查询历史 Cloudflare Worker 归档 |

---

## 数据迁移工具（仅旧版升级需要）

### 导入旧版共享评论作者

```bash
node dist/migrate-comment-blocklist.js /var/lib/videoadguard-cache/cache.lmdb
```

### 从旧版 SQLite 升级到 LMDB

```bash
node dist/migrate-sqlite.js /var/lib/videoadguard-cache/cache.sqlite3 /var/lib/videoadguard-cache/cache.lmdb
chown -R --reference=/var/lib/videoadguard-cache/ /var/lib/videoadguard-cache/cache.lmdb
```
