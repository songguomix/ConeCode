import type { ReplyLanguage, ReplyThreadContext } from '../../types/githubReply.types';
import type { ChatMessage } from '../../types';
import { cachedSystemMessage, stablePromptCacheKey } from '../providers/promptCache';

export interface HandledThread {
  /** Last comment id we handled (or -1 for PR body when there are no comments). */
  lastMarker: number;
  /** Epoch ms of our last posted reply (0 if we never replied). */
  lastReplyAt: number;
}

export interface FollowDecision {
  shouldReply: boolean;
  reason: 'forced' | 'new-activity' | 'no-new-activity' | 'own-comment-latest' | 'thread-not-open';
  marker: number;
}

export function threadMarker(context: ReplyThreadContext): number {
  const last = context.recentComments[context.recentComments.length - 1];
  return last ? last.id : -1;
}

/**
 * Pure decision for full-auto follow-up. Guarantees:
 * - never replies twice to the same thread state (`lastMarker` dedupe),
 * - never replies to a thread whose newest comment is our own (no self-loop),
 * - replies once to new threads, then only when someone else adds activity.
 */
export function decideFollowUp(
  context: ReplyThreadContext,
  selfLogin: string | undefined,
  handled?: HandledThread,
  options: { force?: boolean } = {},
): FollowDecision {
  const marker = threadMarker(context);
  if (context.state && context.state !== 'open') return { shouldReply: false, reason: 'thread-not-open', marker };
  if (options.force) return { shouldReply: true, reason: 'forced', marker };
  const last = context.recentComments[context.recentComments.length - 1];
  const isSelf = !!selfLogin && !!last && last.author.toLowerCase() === selfLogin.toLowerCase();
  if (handled && (handled.lastMarker === marker || (handled.lastReplyAt > 0 && marker === -1))) {
    return { shouldReply: false, reason: 'no-new-activity', marker };
  }
  if (isSelf) return { shouldReply: false, reason: 'own-comment-latest', marker };
  return { shouldReply: true, reason: 'new-activity', marker };
}

/** Extracts assistant text from OpenAI, Anthropic or Gemini stream results. */
export function extractChatText(result: unknown): string {
  const raw = result as any;
  const choice = raw?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
  if (Array.isArray(raw?.content)) {
    return raw.content.map((block: any) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('');
  }
  const parts = raw?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) return parts.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
  return '';
}

function clip(text: string, max: number): string {
  const clean = (text || '').replace(/\r\n/g, '\n').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function buildAiReplyMessages(
  context: ReplyThreadContext,
  options: { language?: ReplyLanguage; customInstruction?: string } = {},
): ChatMessage[] {
  const language = options.language ?? 'auto';
  const langRule = language === 'zh'
    ? 'Write the reply in Simplified Chinese.'
    : language === 'en'
      ? 'Write the reply in English.'
      : 'Write the reply in the same language as the latest comment or PR body.';
  const transcript = context.recentComments.slice(-8).map((comment, index) =>
    `Comment ${index + 1} by @${comment.author} (${comment.createdAt || 'recent'}):\n${clip(comment.body, 2500)}`,
  ).join('\n\n');
  return [
    {
      role: 'system',
      content: [
        'You are a helpful open-source maintainer replying on GitHub.',
        `Write ONE concise, specific Markdown comment for this ${context.isPullRequest ? 'pull request' : 'issue'} (${langRule}).`,
        'Directly address the latest questions, review feedback or bug details in the thread; be polite and practical.',
        'Never claim code changes were merged or tests passed unless stated in the thread. Do not invent links or versions.',
        'Never include passwords, API keys, tokens, or @everyone/@channel/@here mentions. At most 400 words.',
        'Output ONLY the comment body — no preamble, no surrounding quotes, no explanation.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `Repository: ${context.repo} #${context.number} (${context.isPullRequest ? 'pull request' : 'issue'})`,
        `Author: @${context.author}`,
        `Title: ${context.title}`,
        `Labels: ${context.labels.join(', ') || 'none'}`,
        `Description:\n${clip(context.body, 6000) || '(empty)'}`,
        `Recent comments (oldest first):\n${transcript || '(no comments yet — write the first maintainer follow-up reply)'}`,
        options.customInstruction ? `Extra maintainer instruction: ${clip(options.customInstruction, 1000)}` : '',
      ].filter(Boolean).join('\n\n'),
    },
  ];
}

/** Cache-stable request envelope for AI thread replies. */
export function buildAiReplyCacheOptions(
  context: ReplyThreadContext,
  options: { language?: ReplyLanguage; customInstruction?: string } = {},
): { conversationId: string; messages: ChatMessage[] } {
  return {
    // A fixed thread-scoped key keeps retries on the warm OpenAI/OpenRouter route.
    conversationId: stablePromptCacheKey('github-reply', context.repo, String(context.number), options.language ?? 'auto'),
    messages: buildAiReplyMessages(context, options).map((message) =>
      message.role === 'system' && typeof message.content === 'string'
        ? cachedSystemMessage(message.content)
        : message),
  };
}
