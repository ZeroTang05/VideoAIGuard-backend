/** 使用 MiniMax 的 Anthropic 兼容接口按分类复核评论（含正文、昵称、签名、外链、等级与粉丝数）。 */
import Anthropic from '@anthropic-ai/sdk';
import {
  SYSTEM_PROMPT,
  buildReviewPayload,
  getSystemPromptForCategory,
  isLlmReviewConfigured,
  parseReviewVerdict,
  validateModelConfig,
  type CommentBlockCategory,
  type CommentReviewModelConfig,
  type VerifiedComment,
} from './comment-review-core';

export {
  SYSTEM_PROMPT,
  buildReviewPayload,
  getSystemPromptForCategory,
  isLlmReviewConfigured,
  parseReviewVerdict,
  type CommentBlockCategory,
  type CommentReviewModelConfig,
  type VerifiedComment,
};

/** 读取服务端环境变量中的评论复核模型配置。 */
export function getEnvReviewModelConfig(): CommentReviewModelConfig {
  return {
    baseUrl: process.env.MINIMAX_BASE_URL,
    apiKey: process.env.MINIMAX_API_KEY,
    model: process.env.MINIMAX_MODEL,
    effort: process.env.COMMENT_REVIEW_EFFORT,
  };
}

export async function reviewComment(
  comment: VerifiedComment,
  category: CommentBlockCategory = 'ai',
): Promise<boolean> {
  const { baseUrl, apiKey, model, effort } = validateModelConfig(getEnvReviewModelConfig());
  const client = new Anthropic({
    apiKey,
    baseURL: baseUrl,
    timeout: 20_000,
    maxRetries: 0,
  });
  const params: Record<string, unknown> = {
    model,
    max_tokens: 4096,
    system: getSystemPromptForCategory(category),
    messages: [{ role: 'user', content: buildReviewPayload(comment, category) }],
  };
  if (effort) {
    params.thinking = { type: 'adaptive' };
    params.output_config = { effort };
  }
  const response = await client.messages.create(
    params as unknown as Anthropic.MessageCreateParamsNonStreaming,
    { signal: AbortSignal.timeout(20_000) },
  );
  if (response.stop_reason !== 'end_turn') throw new Error('评论复核模型未完成判定');
  const content = response.content.filter(block => block.type === 'text').map(block => block.text).join('').trim();
  return parseReviewVerdict(content);
}
