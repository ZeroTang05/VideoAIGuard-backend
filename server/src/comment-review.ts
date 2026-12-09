/**
 * 核对用户举报的 B 站评论，执行白名单硬保护，并按分类（AI / 广告号 / 诈骗引流）双通道发布：
 * - 白名单硬保护：视频 UP 主 / LV6 满级老号 / 粉丝数 > 100 的账号禁止标记屏蔽。
 * - 未配置 LLM 密钥：2 名独立用户举报同一作者（经 B 站原文核验）即发布。
 * - 已配置 LLM 密钥：按对应分类执行 LLM 复核与 2 名独立用户仲裁双通道，任一通过即发布。
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Request, Response } from 'express';
import { apiError } from './api-access';
import {
  isSharedAiCommentUid,
  publishSharedAiCommentUid,
  readCommentVerdict,
  recordCommentReporter,
  saveCommentVerdict,
} from './db';
import { checkRateLimit } from './rateLimit';
import {
  evaluateDualChannelReview,
  extractVerifiedComment,
  fetchVerifiedBilibiliComment,
  isLlmReviewConfigured,
  parseBilibiliLevel,
  parseCommentReport,
  sha256Hex,
  type BilibiliReply,
  type CommentReviewStore,
  type DualChannelReviewResult,
} from './comment-review-core';
import { getEnvReviewModelConfig, reviewComment } from './comment-review-model';

export { extractVerifiedComment, parseBilibiliLevel, type BilibiliReply };

const MAX_CONCURRENT = 2;
const reviewInFlight = new Map<string, Promise<DualChannelReviewResult>>();

const lmdbStore: CommentReviewStore = {
  isShared: (uid) => isSharedAiCommentUid(uid),
  publishUid: (uid, source) => publishSharedAiCommentUid(uid, source),
  recordReporter: (uid, reporterId, threshold, category) => recordCommentReporter(uid, reporterId, threshold, category),
  readVerdict: (key) => readCommentVerdict(key),
  saveVerdict: (key, uid, approved, category) => saveCommentVerdict(key, uid, approved, category),
};

export async function postCommentReview(req: Request, res: Response): Promise<void> {
  const report = parseCommentReport(req.body);
  if (!report) return apiError(res, 400, '需要有效的视频编号、评论编号、作者 UID、评论原文与合法分类');
  const reporterId = String(res.locals.installId || '');
  if (!checkRateLimit(`comment:install:${reporterId}`, { max: 3, windowMs: 60_000 })) {
    return apiError(res, 429, '举报过于频繁');
  }

  const digest = await sha256Hex(report.text);
  const verdictKey = `${report.category}:${report.aid}:${report.replyId}:${report.uid}:${digest}`;
  const inFlightKey = `${verdictKey}:${reporterId}`;

  let job = reviewInFlight.get(inFlightKey);
  if (!job) {
    if (reviewInFlight.size >= MAX_CONCURRENT) return apiError(res, 429, '复核繁忙，请稍后重试');
    const llmEnabled = isLlmReviewConfigured(getEnvReviewModelConfig());
    job = evaluateDualChannelReview({
      store: lmdbStore,
      report,
      reporterId,
      verdictKey,
      verifyComment: (item) => fetchVerifiedBilibiliComment(item, process.env.BILIBILI_REVIEW_COOKIE),
      reviewWithLlm: llmEnabled ? (comment, category) => reviewComment(comment, category) : undefined,
    }).finally(() => reviewInFlight.delete(inFlightKey));
    reviewInFlight.set(inFlightKey, job);
  }

  try {
    const result = await job;
    if (result.status === 'unverified') return apiError(res, 422, 'B 站未返回匹配的作者和评论原文');
    if (result.status === 'whitelisted') {
      res.json({
        success: true,
        data: {
          shared: false,
          reason: 'whitelisted',
          whitelistReason: result.whitelistReason,
          category: result.category,
        },
      });
      return;
    }
    res.json({
      success: true,
      data: {
        shared: result.shared,
        reason: result.reason,
        category: result.category,
        reporters: result.reporters,
        threshold: result.threshold,
      },
    });
  } catch (error) {
    const detail = error instanceof Anthropic.APIError
      ? { type: error.name, status: error.status, requestId: error.requestID }
      : { type: error instanceof Error ? error.name : 'UnknownError', message: error instanceof Error ? error.message : '' };
    console.warn('评论复核失败', detail);
    apiError(res, 502, '评论复核暂不可用');
  }
}
