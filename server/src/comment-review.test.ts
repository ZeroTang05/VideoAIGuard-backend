/** 验证评论核验、白名单硬保护、三分类（AI/广告号/诈骗引流）复核与双通道逻辑。 */
import { describe, expect, it } from 'vitest';
import {
  AD_SYSTEM_PROMPT,
  AI_SYSTEM_PROMPT,
  SCAM_SYSTEM_PROMPT,
  checkCommentWhitelist,
  evaluateDualChannelReview,
  extractVerifiedComment,
  fetchBilibiliFollowerCount,
  getSystemPromptForCategory,
  isLlmReviewConfigured,
  parseBilibiliLevel,
  parseCommentReport,
  parseStoredCommentCategory,
  type BilibiliReply,
  type CommentBlockCategory,
  type CommentReport,
  type CommentReviewStore,
  type VerifiedComment,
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
    recordReporter: (uid, reporterId, threshold, category: CommentBlockCategory = 'ai') => {
      let set = reporters.get(uid);
      if (!set) reporters.set(uid, set = new Set());
      set.add(reporterId);
      const published = set.size >= threshold;
      if (published && !shared.has(uid)) shared.set(uid, `quorum:${category}`);
      return { reporters: set.size, published };
    },
    readVerdict: (key) => verdicts.get(key),
    saveVerdict: (key, uid, approved, category: CommentBlockCategory = 'ai') => {
      verdicts.set(key, approved);
      if (approved) shared.set(uid, `llm:${category}`);
    },
  };
}

function makeVerified(overrides: Partial<VerifiedComment> = {}): VerifiedComment {
  return {
    text: sampleReport.text,
    nickname: '某条大肥鱼',
    sign: '',
    level: 2,
    isSeniorMember: false,
    follower: 5,
    isVideoOwner: false,
    jumpUrls: [],
    hasPictures: false,
    ...overrides,
  };
}

const sampleReport: CommentReport = {
  aid: '117681416116825',
  replyId: '321368054529',
  uid: '123456',
  text: '这段视频逻辑非常清晰，从三个维度总结一下。',
  category: 'ai',
};

describe('评论核验、白名单与三分类双通道复核', () => {
  it('提取 B 站评论全字段（昵称、等级、签名、外链、配图、粉丝数与 UP 主标记）', () => {
    const reply: BilibiliReply = {
      oid_str: '117681416116825',
      rpid_str: '321368054529',
      mid_str: '123456',
      member: {
        mid: '123456',
        uname: ' 某条大肥鱼 ',
        sign: ' 主页看福利短链 ',
        is_senior_member: 0,
        level_info: { current_level: 2 },
      },
      content: {
        message: '这段视频逻辑非常清晰，从三个维度总结一下。',
        jump_url: {
          'https://example.com/promo': { title: '点我看详情', pc_url: 'https://example.com/promo' },
        },
        pictures: [{ img_src: 'https://i0.hdslb.com/demo.jpg' }],
      },
    };
    const verified = extractVerifiedComment(reply, sampleReport, { upperMid: '999999', follower: 12 });
    expect(verified).toEqual({
      text: '这段视频逻辑非常清晰，从三个维度总结一下。',
      nickname: '某条大肥鱼',
      sign: '主页看福利短链',
      level: 2,
      isSeniorMember: false,
      follower: 12,
      isVideoOwner: false,
      jumpUrls: [{ title: '点我看详情', url: 'https://example.com/promo' }],
      hasPictures: true,
    });
    expect(JSON.parse(buildReviewPayload(verified!, 'scam'))).toEqual({
      category: 'scam',
      nickname: '某条大肥鱼',
      level: 2,
      follower: 12,
      sign: '主页看福利短链',
      comment: '这段视频逻辑非常清晰，从三个维度总结一下。',
      jumpUrls: [{ title: '点我看详情', url: 'https://example.com/promo' }],
      hasPictures: true,
    });
  });

  it('校验三分类参数解析、存储分类还原与专属 Prompt 分发', () => {
    expect(parseCommentReport({ aid: '100', replyId: '200', uid: '300', text: '测试' })?.category).toBe('ai');
    expect(parseCommentReport({ aid: '100', replyId: '200', uid: '300', text: '测试', category: 'ad' })?.category).toBe('ad');
    expect(parseCommentReport({ aid: '100', replyId: '200', uid: '300', text: '测试', category: 'scam' })?.category).toBe('scam');
    expect(parseCommentReport({ aid: '100', replyId: '200', uid: '300', text: '测试', category: 'invalid' as CommentBlockCategory })).toBeNull();

    expect(parseStoredCommentCategory('legacy')).toBe('ai');
    expect(parseStoredCommentCategory('1')).toBe('ai');
    expect(parseStoredCommentCategory('llm:ad')).toBe('ad');
    expect(parseStoredCommentCategory('quorum:scam')).toBe('scam');

    expect(getSystemPromptForCategory('ai')).toBe(AI_SYSTEM_PROMPT);
    expect(getSystemPromptForCategory('ad')).toBe(AD_SYSTEM_PROMPT);
    expect(getSystemPromptForCategory('scam')).toBe(SCAM_SYSTEM_PROMPT);
  });

  it('白名单硬保护：视频 UP 主、LV6 满级或粉丝数 > 100 均不可标记屏蔽', async () => {
    expect(checkCommentWhitelist({ isVideoOwner: true, level: 3, follower: 10 })).toBe('video_owner');
    expect(checkCommentWhitelist({ isVideoOwner: false, level: 6, follower: 5 })).toBe('level_6');
    expect(checkCommentWhitelist({ isVideoOwner: false, level: 4, follower: 101 })).toBe('high_followers');
    expect(checkCommentWhitelist({ isVideoOwner: false, level: 5, follower: 100 })).toBeNull();
    expect(checkCommentWhitelist({ isVideoOwner: false, level: 2, follower: 0 })).toBeNull();

    const store = createMemoryStore();
    let llmCalled = false;
    const lv6 = await evaluateDualChannelReview({
      store,
      report: { ...sampleReport, category: 'ad' },
      reporterId: 'install-A',
      verdictKey: 'k-wl-lv6',
      verifyComment: async () => makeVerified({ level: 6, follower: 2 }),
      reviewWithLlm: async () => { llmCalled = true; return true; },
    });
    expect(lv6).toEqual({ status: 'whitelisted', whitelistReason: 'level_6', category: 'ad' });
    expect(llmCalled).toBe(false);
    expect(store.shared.size).toBe(0);

    const highFans = await evaluateDualChannelReview({
      store,
      report: { ...sampleReport, category: 'scam' },
      reporterId: 'install-B',
      verdictKey: 'k-wl-fans',
      verifyComment: async () => makeVerified({ level: 4, follower: 150 }),
      reviewWithLlm: async () => { llmCalled = true; return true; },
    });
    expect(highFans).toEqual({ status: 'whitelisted', whitelistReason: 'high_followers', category: 'scam' });
    expect(llmCalled).toBe(false);
    expect(store.shared.size).toBe(0);

    const owner = await evaluateDualChannelReview({
      store,
      report: { ...sampleReport, category: 'ad' },
      reporterId: 'install-C',
      verdictKey: 'k-wl-owner',
      verifyComment: async () => makeVerified({ isVideoOwner: true, level: 3, follower: 10 }),
    });
    expect(owner).toEqual({ status: 'whitelisted', whitelistReason: 'video_owner', category: 'ad' });
    expect(store.shared.size).toBe(0);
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

  it('未配置 LLM 时回退为 2 名独立用户标记发布，并保存举报分类', async () => {
    const store = createMemoryStore();
    const adReport: CommentReport = { ...sampleReport, category: 'ad' };
    const verify = async () => makeVerified({ level: 3, follower: 10 });

    const first = await evaluateDualChannelReview({
      store, report: adReport, reporterId: 'install-A', verdictKey: 'k1', verifyComment: verify,
    });
    expect(first).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', category: 'ad', reporters: 1, threshold: 2 });
    expect(store.shared.has(adReport.uid)).toBe(false);

    // 同一用户再次举报仍为 1 人，不发布
    const repeat = await evaluateDualChannelReview({
      store, report: adReport, reporterId: 'install-A', verdictKey: 'k1', verifyComment: verify,
    });
    expect(repeat).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', category: 'ad', reporters: 1, threshold: 2 });

    // 第二名独立用户举报达到 2 人门槛，立即发布并记录 ad 分类
    const second = await evaluateDualChannelReview({
      store, report: adReport, reporterId: 'install-B', verdictKey: 'k1', verifyComment: verify,
    });
    expect(second).toEqual({ status: 'ok', shared: true, reason: 'quorum', category: 'ad', reporters: 2, threshold: 2 });
    expect(store.shared.get(adReport.uid)).toBe('quorum:ad');
  });

  it('已配置 LLM 时按对应分类调用模型，通过即发布，不确定时由第二名用户兜底', async () => {
    const scamReport: CommentReport = { ...sampleReport, category: 'scam' };
    const verify = async () => makeVerified({ level: 1, follower: 0 });

    const storeLlm = createMemoryStore();
    const seenCategories: CommentBlockCategory[] = [];
    const hitLlm = await evaluateDualChannelReview({
      store: storeLlm,
      report: scamReport,
      reporterId: 'install-A',
      verdictKey: 'k-llm',
      verifyComment: verify,
      reviewWithLlm: async (_comment, cat) => { seenCategories.push(cat); return true; },
    });
    expect(hitLlm).toEqual({ status: 'ok', shared: true, reason: 'llm', category: 'scam', reporters: 1, threshold: 2 });
    expect(seenCategories).toEqual(['scam']);
    expect(storeLlm.shared.get(scamReport.uid)).toBe('llm:scam');

    // 已在共享名单中再次举报不再触发核验或 LLM
    const already = await evaluateDualChannelReview({
      store: storeLlm,
      report: scamReport,
      reporterId: 'install-C',
      verdictKey: 'k-llm',
      verifyComment: async () => { throw new Error('不应重复核验'); },
      reviewWithLlm: async () => { throw new Error('不应重复调用模型'); },
    });
    expect(already).toEqual({ status: 'ok', shared: true, reason: 'already_shared', category: 'scam' });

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
    expect(firstUncertain).toEqual({ status: 'ok', shared: false, reason: 'quorum_pending', category: 'ai', reporters: 1, threshold: 2 });
    expect(dualLlmCalls).toBe(1);

    const secondQuorum = await evaluateDualChannelReview({
      store: storeDual,
      report: sampleReport,
      reporterId: 'install-2',
      verdictKey: 'k-dual',
      verifyComment: verify,
      reviewWithLlm: async () => { dualLlmCalls += 1; return false; },
    });
    expect(secondQuorum).toEqual({ status: 'ok', shared: true, reason: 'quorum', category: 'ai', reporters: 2, threshold: 2 });
    expect(dualLlmCalls).toBe(1);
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

  it('真实 B 站 /x/v2/reply/detail 与 /x/relation/stat 接口返回可解析的等级、昵称与粉丝数', async () => {
    const aid = '117681416116825';
    const rootId = '321368054529';
    const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0' };
    const detail = await fetch(`https://api.bilibili.com/x/v2/reply/detail?type=1&oid=${aid}&root=${rootId}`, {
      headers,
      signal: AbortSignal.timeout(7_000),
    }).then(response => response.json()) as { code?: number; data?: { root?: BilibiliReply; upper?: { mid?: number } } };
    expect(detail.code).toBe(0);
    const root = detail.data?.root;
    expect(root).toBeDefined();

    const text = root!.content!.message!.replace(/\r\n?/g, '\n').trim();
    const uid = root!.mid_str ?? root!.member?.mid ?? String(root!.mid);
    const replyId = root!.rpid_str ?? String(root!.rpid);
    const follower = await fetchBilibiliFollowerCount(uid, AbortSignal.timeout(7_000));
    expect(follower).toBeTypeOf('number');
    expect(follower!).toBeGreaterThanOrEqual(0);

    const verified = extractVerifiedComment(root, { aid, replyId, uid, text }, {
      upperMid: detail.data?.upper?.mid ? String(detail.data.upper.mid) : undefined,
      follower,
    });
    expect(verified).not.toBeNull();
    expect(verified!.level).toBeTypeOf('number');
    expect(verified!.level!).toBeGreaterThanOrEqual(0);
    expect(verified!.level!).toBeLessThanOrEqual(6);
    expect(verified!.nickname.length).toBeGreaterThan(0);
    expect(verified!.follower).toBe(follower);
  }, 15_000);
});
