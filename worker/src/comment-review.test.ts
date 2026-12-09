/** 验证 Cloudflare Worker 健康检查、共享评论名单读取与 KV 双用户复核存储。 */
import { describe, expect, it } from 'vitest';
import worker, { createKvCommentStore, listKvSharedAiCommentUids, type Env } from './index';

function createMemoryKv(): KVNamespace {
  const map = new Map<string, string>();
  return {
    get: async (key: string) => map.get(key) ?? null,
    put: async (key: string, value: string) => { map.set(key, value); },
    delete: async (key: string) => { map.delete(key); },
    list: async ({ prefix = '' }: { prefix?: string } = {}) => ({
      keys: [...map.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })),
      list_complete: true,
      cacheStatus: null,
    }),
  } as unknown as KVNamespace;
}

describe('Cloudflare Worker 功能同步与评论复核', () => {
  it('GET /health 与 / 健康检查及 /api/session 返回标准结构', async () => {
    const env: Env = { VIDEO_AD_GUARD_KV: createMemoryKv() };
    const health = await worker.fetch(new Request('https://cf.example.com/health'), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      success: true,
      data: { service: 'videoadguard-cache-server', version: 1 },
    });

    const root = await worker.fetch(new Request('https://cf.example.com/'), env);
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({
      success: true,
      data: { service: 'videoadguard-cache-server', version: 1 },
    });

    const session = await worker.fetch(new Request('https://cf.example.com/api/session'), env);
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({ success: true });
  });

  it('KV 双用户计数达到 2 名独立用户自动发布，并由 GET /api/ai-comment-blocklist 返回', async () => {
    const kv = createMemoryKv();
    const store = createKvCommentStore(kv);
    const uid = '3546999999999999';

    expect(await store.recordReporter(uid, 'user-1', 2)).toEqual({ reporters: 1, published: false });
    expect(await store.recordReporter(uid, 'user-1', 2)).toEqual({ reporters: 1, published: false });
    expect(await store.isShared(uid)).toBe(false);

    expect(await store.recordReporter(uid, 'user-2', 2)).toEqual({ reporters: 2, published: true });
    expect(await store.isShared(uid)).toBe(true);
    expect(await listKvSharedAiCommentUids(kv)).toEqual([uid]);

    const env: Env = { VIDEO_AD_GUARD_KV: kv };
    const listRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist'), env);
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({ success: true, data: { uids: [uid] } });

    // 已在共享名单中的作者直接返回 shared: true
    const alreadyRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aid: '100', replyId: '200', uid, text: '测试评论' }),
    }), env);
    expect(alreadyRes.status).toBe(200);
    expect(await alreadyRes.json()).toMatchObject({ success: true, data: { shared: true, reason: 'already_shared' } });
  });

  it('POST /api/ai-comment-blocklist 拒绝残缺字段', async () => {
    const env: Env = { VIDEO_AD_GUARD_KV: createMemoryKv() };
    const res = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: '123' }),
    }), env);
    expect(res.status).toBe(400);
  });
});
