import { describe, expect, it } from 'vitest';
import { buildAiReplyCacheOptions, buildAiReplyMessages, decideFollowUp, extractChatText } from './autoReply';
import type { ReplyComment, ReplyThreadContext } from '../../types/githubReply.types';

const comment = (id: number, author: string, body = 'hello'): ReplyComment => ({
  id, author, body, createdAt: `2024-01-0${id}T00:00:00Z`,
});

function context(overrides: Partial<ReplyThreadContext> = {}): ReplyThreadContext {
  return {
    number: 12,
    title: 'Add dark mode',
    isPullRequest: true,
    author: 'alice',
    labels: ['enhancement'],
    comments: 1,
    updatedAt: '2024-01-01T00:00:00Z',
    url: 'https://github.com/o/r/pull/12',
    repo: 'o/r',
    state: 'open',
    body: 'Adds dark mode support.',
    recentComments: [comment(1, 'alice', 'Please review')],
    ...overrides,
  };
}

describe('decideFollowUp', () => {
  it('replies to an unhandled thread, then dedupes the same marker', () => {
    const ctx = context();
    const first = decideFollowUp(ctx, 'maintainer-bot');
    expect(first).toMatchObject({ shouldReply: true, reason: 'new-activity', marker: 1 });
    const again = decideFollowUp(ctx, 'maintainer-bot', { lastMarker: 1, lastReplyAt: Date.now() });
    expect(again).toMatchObject({ shouldReply: false, reason: 'no-new-activity' });
  });

  it('never replies to our own latest comment, then replies when someone else comments after us', () => {
    const afterOwn = context({ recentComments: [comment(1, 'alice'), comment(2, 'maintainer-bot', 'on it')] });
    const decision = decideFollowUp(afterOwn, 'Maintainer-Bot', { lastMarker: 1, lastReplyAt: 100 });
    expect(decision).toMatchObject({ shouldReply: false, reason: 'own-comment-latest', marker: 2 });

    const followUp = context({ recentComments: [...afterOwn.recentComments, comment(3, 'alice', 'what about mobile?')] });
    expect(decideFollowUp(followUp, 'maintainer-bot', { lastMarker: 2, lastReplyAt: 100 })).toMatchObject({
      shouldReply: true, reason: 'new-activity', marker: 3,
    });
  });

  it('handles closed threads and stale empty fetches safely, and supports force', () => {
    expect(decideFollowUp(context({ state: 'closed' }), 'bot').shouldReply).toBe(false);
    expect(decideFollowUp(context({ recentComments: [] }), 'bot', { lastMarker: -1, lastReplyAt: 999 }).shouldReply).toBe(false);
    expect(decideFollowUp(context(), 'bot', { lastMarker: 1, lastReplyAt: 999 }, { force: true })).toMatchObject({
      shouldReply: true, reason: 'forced',
    });
  });
});

describe('extractChatText', () => {
  it('extracts text from OpenAI, Anthropic and Gemini response shapes', () => {
    expect(extractChatText({ choices: [{ message: { content: 'openai text' } }] })).toBe('openai text');
    expect(extractChatText({ content: [{ type: 'text', text: 'anthropic ' }, { type: 'text', text: 'reply' }] })).toBe('anthropic reply');
    expect(extractChatText({ candidates: [{ content: { parts: [{ text: 'gemini text' }] } }] })).toBe('gemini text');
    expect(extractChatText(null)).toBe('');
  });
});

describe('buildAiReplyMessages', () => {
  it('builds a stable cache route and system breakpoint instead of a per-request random key', () => {
    const first = buildAiReplyCacheOptions(context(), { language: 'zh' });
    const retry = buildAiReplyCacheOptions(context(), { language: 'zh' });
    const otherThread = buildAiReplyCacheOptions(context({ number: 99 }), { language: 'zh' });
    expect(first.conversationId).toBe(retry.conversationId);
    expect(first.conversationId).not.toBe(otherThread.conversationId);
    expect(first.conversationId.length).toBeLessThan(64);
    expect(first.messages[0]).toMatchObject({ role: 'system', cacheControl: { type: 'ephemeral' } });
    expect(first.messages[1]).not.toHaveProperty('cacheControl');
  });

  it('includes repo, thread body, comments and language instruction without secrets', () => {
    const messages = buildAiReplyMessages(context(), { language: 'zh', customInstruction: 'be brief' });
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('Simplified Chinese');
    expect(messages[1].content).toContain('o/r #12');
    expect(messages[1].content).toContain('Adds dark mode support.');
    expect(messages[1].content).toContain('Please review');
    expect(messages[1].content).toContain('be brief');
  });
});
