# VideoAIGuard-server

[VideoAIGuard](https://github.com/ZeroTang05/VideoAdGuard) 的独立共享缓存与 AI 评论复核后端仓库，用于社区自建或众包托管共享节点。

## 仓库结构

| 目录 | 说明 |
| :--- | :--- |
| [`server/`](./server/README.md) | **自建共享网关（主服务，推荐社区部署）**。基于 Node.js + Express 5 + LMDB，提供 ECDSA P-256 安装签名鉴权、按分 P 的共享缓存与 AI 评论 B 站原文核验及双通道复核，完全独立运行。 |
| [`worker/`](./worker/README.md) | **Cloudflare Worker 独立后端**。基于 Cloudflare Workers + KV，与 `server/` 保持协议与功能一致（含健康检查、共享缓存、AI 评论双通道复核），可独立部署或作为备用节点。 |

## AI 评论双通道复核机制

`server/` 与 `worker/` 共用同一套核验与发布逻辑（先向 B 站核对评论原文与作者归属）：
- **未配置 LLM API Key（零门槛模式）**：自动回退为「2 名独立用户标记同一作者」即发布至共享黑名单。
- **已配置 LLM API Key（双通道模式）**：同时启用「LLM 复核」与「2 名独立用户标记」双通道，任一通道满足即发布。

## 快速部署一个共享节点（Docker Compose）

一台 1 核 512 MB 内存的 VPS 即可运行（内置 LMDB，无外部数据库依赖）：

```bash
git clone https://github.com/ZeroTang05/VideoAIGuard-server.git
cd VideoAIGuard-server/server
cp .env.example .env
# 按需编辑 .env：自定义 HOST_PORT、反代信任地址 CACHE_TRUST_PROXY，以及可选的 MiniMax 评论复核密钥
docker compose up -d
curl http://127.0.0.1:8787/health
```

配置 HTTPS 反向代理后，在 [VideoAIGuard](https://github.com/ZeroTang05/VideoAdGuard) 浏览器扩展设置底部的 **「共享后端」** 中将你的节点添加为主用或备用（支持自定义域名与端口，例如 `https://vag-api.example.com` 或 `https://vag-api.example.com:8443`）即可接入。

完整部署说明请查看 [`server/README.md`](./server/README.md) 与 [`worker/README.md`](./worker/README.md)。

## 许可证

本项目采用 [GPL-2.0](./LICENSE) 许可证开源。
