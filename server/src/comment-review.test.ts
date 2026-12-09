/** 验证评论核验、LV 等级提取、LLM 可选回退与双独立用户双通道复核逻辑。 */
import { describe, expect, it } from 'vitest';
import {
  evaluateDualChannelReview,
  extractVerifiedComment,
  isLlmReviewConfigured,
  parseBilibiliLevel,
  type BilibiliReply,
  type CommentReport,
  type CommentReviewStore,
} from './comment-review-core';
import { buildReviewPayload, parseReviewVerdict } from './comment-review-model';

function createMemoryStore(): CommentReviewStore & { shared: Map<string, string> } {
  const shared = new Map<string, string>();
  const reporters = new Map<string, Set<string>>();
  const verdicts = new Map<string, boolean>();
  return {
    shared,
    isShared: (uid) => shared.has(uid),
    publishUid: (uid, source) => { shared.set(uid, source); },
    recordReporter: (uid, reporterId, threshold) => {
      let set = reporters.get(uid);
      if (!set) reporters.set(uid, set = new Set());
      set.add(reporterId);
      const published = set.size >= threshold;
      if (published && !shared.has(uid)) shared.set(uid, 'quorum');
      return { reporters: set.size, published };
    },
    readVerdict: (key) => verdicts.get(key),
    saveVerdict: (key, uid, approved) => {
      verdicts.set(key, approved);
      if (approved) shared.set(uid, '1');
    },
  };
}

const sampleReport: CommentReport = {
  aid: '117681416116825',
  replyId: '321368054529',
  uid: '123456',
  text: '这段视频逻辑非常清晰，从三个维度总结一下。',
};

describe('评论核验与双通道复核', () => {
  it('提取 B 站评论中的昵称和 0~6 账号等级', () => {
    const reply: BilibiliReply = {
      oid_str: '117681416116825',
      rpid_str: '321368054529',
      mid_str: '123456',
      member: { mid: '123456', uname: ' 某条大肥鱼 ', level_info: { current_level: 2 } },
      content: { message: '这段视频逻辑非常清晰，从三个维度总结一下。' },
    };
    const verified = extractVerifiedComment(reply, sampleReport);
    expect(verified).toEqual({
      text: '这段视频逻辑非常清晰，从三个维度总结一下。',
      nickname: '某条大肥鱼',
      level: 2,
    });
    expect(JSON.parse(buildReviewPayload(verified!))).toEqual({
      nickname: '某条大肥鱼',
      level: 2,
      comment: '这段视频逻辑非常清晰，从三个维度总结一下。',
    });
  });

  it('作者或原文不一致时拒绝通过核验', () => {
    const reply: BilibiliReply = {
      oid_str: '100',
      rpid_str: '200',
      mid_str: '300',
      member: { mid: '300', uname: '路人', level_info: { current_level: 5 } },
      content: { message: '真实原文' },
    };
    expect(extractVerifiedComment(reply, { aid: '100', replyId: '200', uid: '300', text: '被篡改原文' })).toBeNull();
    expect(extractVerifiedComment(reply, { aid: '100', replyId: '200', uid: '999', text: '真实原文' })).toBeNull();
  });

  it('只接受 0~6 的整数作为合法账号等级', () => {
    for (const valid of [0, 1, 2, 3, 4, 5, 6]) {
      expect(parseBilibiliLevel(valid)).toBe(valid);
    }
    for (const invalid of [-1, 7, 2.5, '3', null, undefined]) {
      expect(parseBilibiliLevel(invalid)).toBeNull();
    }
  });

  it('只解析模型返回的极简 verdict 字段，并正确检测 LLM 可选配置状态', () => {
    expect(parseReviewVerdict('{"verdict":"strongly_suspected"}')).toBe(true);
    expect(parseReviewVerdict('{"verdict":"uncertain"}')).toBe(false);
    expect(() => parseReviewVerdict('{"verdict":"unknown"}')).toThrow('无效的评论复核结果');
    expect(() => parseReviewVerdict('not json')).toThrow('没有返回有效 JSON');

    expect(isLlmReviewConfigured({ baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: '', model: 'MiniMax-M3.1-Flash' })).toBe(false);
    expect(isLlmReviewConfigured({ baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'sk-test', model: 'MiniMax-M3.1-Flash' })).toBe(true);
  });

  it('未配置 LLM 时回退为 2 名独立用户标记发布，同一用户重复举报不计为 2 人', async () => {
    const store = createMemoryStore();
    const verify = async () => ({ text: sampleReport.text, nickname: '某鱼', level: 2 });

    const first = await evaluateDualChannelReview({
      store, report: sampleReport, reporterId: 'install-A', verdictKey: 'k1', verifyComment: verify,
    });
    expect(first).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', reporters: 1, threshold: 2 });
    expect(store.shared.has(sampleReport.uid)).toBe(false);

    // 同一用户再次举报仍为 1 人，不发布
    const repeat = await evaluateDualChannelReview({
      store, report: sampleReport, reporterId: 'install-A', verdictKey: 'k1', verifyComment: verify,
    });
    expect(repeat).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', reporters: 1, threshold: 2 });

    // 第二名独立用户举报达到 2 人门槛，立即发布
    const second = await evaluateDualChannelReview({
      store, report: sampleReport, reporterId: 'install-B', verdictKey: 'k1', verifyComment: verify,
    });
    expect(second).toEqual({ status: 'ok', shared: true, reason: 'quorum', reporters: 2, threshold: 2 });
    expect(store.shared.get(sampleReport.uid)).toBe('quorum');
  });

  it('已配置 LLM 时启用双通道：LLM 判定通过直接发布，LLM 不确定时由第二名独立用户兜底发布', async () => {
    const verify = async () => ({ text: sampleReport.text, nickname: '某鱼', level: 2 });

    // 通道 B：首名用户举报即由 LLM 判定通过
    const storeLlm = createMemoryStore();
    let llmCalls = 0;
    const hitLlm = await evaluateDualChannelReview({
      store: storeLlm,
      report: sampleReport,
      reporterId: 'install-A',
      verdictKey: 'k-llm',
      verifyComment: verify,
      reviewWithLlm: async () => { llmCalls += 1; return true; },
    });
    expect(hitLlm).toEqual({ status: 'ok', shared: true, reason: 'llm', reporters: 1, threshold: 2 });
    expect(llmCalls).toBe(1);
    expect(storeLlm.shared.has(sampleReport.uid)).toBe(true);

    // 已在共享名单中再次举报不再触发核验或 LLM
    const already = await evaluateDualChannelReview({
      store: storeLlm,
      report: sampleReport,
      reporterId: 'install-C',
      verdictKey: 'k-llm',
      verifyComment: async () => { throw new Error('不应重复核验'); },
      reviewWithLlm: async () => { throw new Error('不应重复调用模型'); },
    });
    expect(already).toEqual({ status: 'ok', shared: true, reason: 'already_shared' });

    // 双通道互补：LLM 首报判定 uncertain，第二名独立用户举报仍可触发通道 A 发布
    const storeDual = createMemoryStore();
    let dualLlmCalls = 0;
    const firstUncertain = await evaluateDualChannelReview({
      store: storeDual,
      report: sampleReport,
      reporterId: 'install-1',
      verdictKey: 'k-dual',
      verifyComment: verify,
      reviewWithLlm: async () => { dualLlmCalls += 1; return false; },
    });
    expect(firstUncertain).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', reporters: 1, threshold: 2 });
    expect(dualLlmCalls).toBe(1);

    const secondQuorum = await evaluateDualChannelReview({
      store: storeDual,
      report: sampleReport,
      reporterId: 'install-2',
      verdictKey: 'k-dual',
      verifyComment: verify,
      reviewWithLlm: async () => { dualLlmCalls += 1; return false; },
    });
    expect(secondQuorum).toEqual({ status: 'ok', shared: true, reason: 'quorum', reporters: 2, threshold: 2 });
    expect(dualLlmCalls).toBe(1); // 达到 2 人直接发布，无需重复消耗 LLM
  });

  it('B 站核验未通过时返回 unverified 且不计入举报人数', async () => {
    const store = createMemoryStore();
    const res = await evaluateDualChannelReview({
      store,
      report: sampleReport,
      reporterId: 'install-A',
      verdictKey: 'k-bad',
      verifyComment: async () => null,
    });
    expect(res).toEqual({ status: 'unverified' });
    expect(store.shared.size).toBe(0);
  });

  it('真实 B 站 /x/v2/reply/detail 接口返回可解析的账号 LV 等级与昵称', async () => {
    const aid = '117681416116825';
    const rootId = '321368054529';
    const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0' };
    const detail = await fetch(`https://api.bilibili.com/x/v2/reply/detail?type=1&oid=${aid}&root=${rootId}`, {
      headers,
      signal: AbortSignal.timeout(7_000),
    }).then(response => response.json()) as { code?: number; data?: { root?: BilibiliReply } };
    expect(detail.code).toBe(0);
    const root = detail.data?.root;
    expect(root).toBeDefined();

    const text = root!.content!.message!.replace(/\r\n?/g, '\n').trim();
    const uid = root!.mid_str ?? root!.member?.mid ?? String(root!.mid);
    const replyId = root!.rpid_str ?? String(root!.rpid);
    const verified = extractVerifiedComment(root, { aid, replyId, uid, text });
    expect(verified).not.toBeNull();
    expect(verified!.level).toBeTypeOf('number');
    expect(verified!.level!).toBeGreaterThanOrEqual(0);
    expect(verified!.level!).toBeLessThanOrEqual(6);
    expect(verified!.nickname.length).toBeGreaterThan(0);
  }, 15_000);
});
