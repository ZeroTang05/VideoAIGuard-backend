/** 验证 Cloudflare Worker 健康检查、三分类共享屏蔽名单读取与 KV 双用户复核存储。 */
import { describe, expect, it } from 'vitest';
import worker, {
  createKvCommentStore,
  listKvSharedAiCommentEntries,
  listKvSharedAiCommentUids,
  type Env,
} from './index';

function createMemoryKv(): KVNamespace {
  const map = new Map<string, { value: string; metadata?: unknown }>();
  return {
    get: async (key: string) => map.get(key)?.value ?? null,
    put: async (key: string, value: string, options?: { metadata?: unknown }) => {
      map.set(key, { value, metadata: options?.metadata });
    },
    delete: async (key: string) => { map.delete(key); },
    list: async ({ prefix = '' }: { prefix?: string } = {}) => ({
      keys: [...map.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([name, item]) => ({ name, metadata: item.metadata })),
      list_complete: true,
      cacheStatus: null,
    }),
  } as unknown as KVNamespace;
}

describe('Cloudflare Worker 功能同步与三分类评论复核', () => {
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

  it('KV 双用户计数达到 2 名独立用户自动发布，并由 GET /api/ai-comment-blocklist 返回 uids 与分类 entries', async () => {
    const kv = createMemoryKv();
    const store = createKvCommentStore(kv);
    const uid = '3546999999999999';

    expect(await store.recordReporter(uid, 'user-1', 2, 'scam')).toEqual({ reporters: 1, published: false });
    expect(await store.recordReporter(uid, 'user-1', 2, 'scam')).toEqual({ reporters: 1, published: false });
    expect(await store.isShared(uid)).toBe(false);

    expect(await store.recordReporter(uid, 'user-2', 2, 'scam')).toEqual({ reporters: 2, published: true });
    expect(await store.isShared(uid)).toBe(true);
    expect(await listKvSharedAiCommentUids(kv)).toEqual([uid]);
    expect(await listKvSharedAiCommentEntries(kv)).toEqual([{ uid, category: 'scam' }]);

    const env: Env = { VIDEO_AD_GUARD_KV: kv };
    const listRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist'), env);
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({
      success: true,
      data: { uids: [uid], entries: [{ uid, category: 'scam' }] },
    });

    // 已在共享名单中的作者直接返回 shared: true
    const alreadyRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aid: '100', replyId: '200', uid, text: '测试评论', category: 'ad' }),
    }), env);
    expect(alreadyRes.status).toBe(200);
    expect(await alreadyRes.json()).toMatchObject({
      success: true,
      data: { shared: true, reason: 'already_shared', category: 'ad' },
    });
  });

  it('POST /api/ai-comment-blocklist 拒绝残缺字段和非法分类', async () => {
    const env: Env = { VIDEO_AD_GUARD_KV: createMemoryKv() };
    const missingRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: '123' }),
    }), env);
    expect(missingRes.status).toBe(400);

    const badCategoryRes = await worker.fetch(new Request('https://cf.example.com/api/ai-comment-blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aid: '100', replyId: '200', uid: '300', text: '测试', category: 'unknown' }),
    }), env);
    expect(badCategoryRes.status).toBe(400);
  });
});
