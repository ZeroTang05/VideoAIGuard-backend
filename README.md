# VideoAIGuard-backend

[VideoAdGuard](https://github.com/ZeroTang05/VideoAdGuard) 的独立共享缓存与 AI 评论复核后端仓库，用于社区自建或众包托管共享节点。

## 仓库结构

| 目录 | 说明 |
| :--- | :--- |
| [`server/`](./server/README.md) | **自建共享网关（主服务，推荐社区部署）**。基于 Node.js + Express 5 + LMDB，提供 ECDSA P-256 安装签名鉴权、按分 P 的广告区间与 AI 文案共享缓存、AI 评论 B 站原文核验与模型复核，以及历史归档回源。 |
| [`worker/`](./worker/README.md) | **Cloudflare Worker 历史归档**。基于 Cloudflare Workers + KV，为旧版扩展保留兼容接口，并作为历史缓存只读归档源。 |

## 快速部署一个共享节点（Docker Compose）

一台 1 核 512 MB 内存的 VPS 即可运行（内置 LMDB，无外部数据库依赖）：

```bash
git clone https://github.com/ZeroTang05/VideoAIGuard-backend.git
cd VideoAIGuard-backend/server
cp .env.example .env
# 按需编辑 .env：自定义 HOST_PORT、反代信任地址 CACHE_TRUST_PROXY，以及可选的 MiniMax 评论复核密钥
docker compose up -d
curl http://127.0.0.1:8787/
```

配置 HTTPS 反向代理后，在 [VideoAdGuard](https://github.com/ZeroTang05/VideoAdGuard) 浏览器扩展设置底部的 **「共享后端」** 中填入你的节点地址（支持自定义域名与端口，例如 `https://vag-api.example.com` 或 `https://vag-api.example.com:8443`）并点击 **「测试连接」** 即可切换接入。

完整部署说明（Docker Compose、Node.js + systemd、Caddy / Nginx 反向代理、环境变量与 API 协议）请查看 [`server/README.md`](./server/README.md)。

## 许可证

本项目采用 [GPL-2.0](./LICENSE) 许可证开源。
