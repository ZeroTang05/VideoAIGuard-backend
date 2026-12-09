# VideoAIGuard Cloudflare Worker 共享后端

基于 Cloudflare Workers + KV 的独立共享缓存与 AI 评论复核服务，与 `server/` 保持协议功能一致，既可作为官方/社区备用节点，也可单独部署使用。

## 接口清单

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查（探活用），返回 `{ success: true, data: { service, version } }` |
| `POST` | `/auth/register` | 兼容扩展安装注册探活 |
| `GET` | `/api/session` | 会话检查 |
| `GET` | `/api/cache/:bvid` | 查询缓存（支持 `?parts=1`） |
| `POST` | `/api/cache`、`/api/cache/part` | 保存缓存 |
| `GET` | `/api/ai-script/:bvid` | 查询 AI 文案评分与人工标注 |
| `POST` | `/api/ai-script`、`/api/ai-script/part` | 保存 AI 文案评分 |
| `POST` | `/api/ai-script-label`、`/api/ai-script-label/part` | 保存人工文案标注 |
| `GET` | `/api/ai-comment-blocklist` | 获取已发布的共享 AI 评论作者 UID 名单 |
| `POST` | `/api/ai-comment-blocklist` | 提交评论举报：核验 B 站原文后按双通道策略发布（未配置 LLM 时为 2 名独立用户标记发布；配置 LLM 后为 LLM 判定 + 2 名独立用户双通道） |
| `POST` | `/api/batch` | 批量查询首页卡片标注（单次上限 30 个 BV 号） |
| `OPTIONS` | 各路径 | 浏览器跨域预检 |

## 可选环境变量（Cloudflare Worker Secrets / Vars）

- 未配置任何 LLM 变量时，AI 评论复核自动以「2 名独立用户标记同一作者」模式运行。
- 如需开启 LLM 双通道复核，可在 Cloudflare 后台或通过 `wrangler secret put` 配置：`MINIMAX_BASE_URL`、`MINIMAX_API_KEY`、`MINIMAX_MODEL`（及可选的 `COMMENT_REVIEW_EFFORT`、`BILIBILI_REVIEW_COOKIE`）。

## 部署

在 `worker/` 执行 `npm ci` 安装依赖，确认 `wrangler.toml` 的 Worker 名称和 KV 命名空间属于当前 Cloudflare 账号，再执行 `npm run deploy`。
