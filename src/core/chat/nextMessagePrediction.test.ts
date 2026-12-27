import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types/chat.types';
import {
  completedPredictionAnchor,
  generateNextMessagePrediction,
  predictionRunKey,
  resolvePredictionKeyAction,
  sanitizePrediction,
} from './nextMessagePrediction';

let id = 0;
function message(role: Message['role'], content: string, patch: Partial<Message> = {}): Message {
  id += 1;
  return { id: `m${id}`, conversationId: 'chat-1', role, content, createdAt: id, ...patch };
}

const request = (messages: Message[], sourceMessageId = messages[messages.length - 1]?.id) => ({
  conversationId: 'chat-1', sourceMessageId: sourceMessageId ?? 'missing', providerId: 'p1', modelId: 'model-1', requestId: 'req-1', messages,
});

describe('next-message prediction context', () => {
  it('anchors only a non-empty, completed assistant reply in the current conversation', () => {
    expect(completedPredictionAnchor([], 'chat-1')).toBeNull();
    expect(completedPredictionAnchor([message('user', 'next')], 'chat-1')).toBeNull();
    for (const patch of [{ interrupted: true }, { isSummary: true }, { isLocalNotice: true }]) {
      expect(completedPredictionAnchor([message('assistant', 'done', patch)], 'chat-1')).toBeNull();
    }
    expect(completedPredictionAnchor([message('assistant', '   ')], 'chat-1')).toBeNull();
    expect(completedPredictionAnchor([message('assistant', 'done', { conversationId: 'other' })], 'chat-1')).toBeNull();
    const reply = message('assistant', 'Implemented and verified.');
    expect(completedPredictionAnchor([message('user', 'build it'), reply], 'chat-1'))
      .toEqual({ conversationId: 'chat-1', sourceMessageId: reply.id });
  });

  it('shares conversation context and cache id with an independent abort key and no tools or images', async () => {
    const history = [
      message('user', 'discarded pre-summary context'),
      message('assistant', 'Earlier summary of the whole session', { isSummary: true }),
      message('user', 'Fix the composer', { images: ['data:image/png;base64,not-sent'] }),
      message('assistant', 'I updated the draft protection.'),
      message('user', 'Now add tests'),
      message('assistant', 'Tests are passing.'),
      message('assistant', 'Hidden local notice', { isLocalNotice: true }),
      message('user', 'Check shared context too'),
      message('assistant', 'Sharing it now.'),
      message('assistant', 'The implementation is complete.'),
    ];
    const anchor = history[history.length - 1];
    const stream = vi.fn(async (_params: any) => ({ choices: [{ finish_reason: 'stop', message: { content: '  Continue with\nregression checks.  ' } }] }));
    const result = await generateNextMessagePrediction(request(history, anchor.id), stream);
    expect(result).toEqual({ conversationId: 'chat-1', sourceMessageId: anchor.id, text: 'Continue with regression checks.' });
    expect(stream).toHaveBeenCalledTimes(1);
    const params = stream.mock.calls[0][0] as any;
    expect(params).toMatchObject({
      providerId: 'p1', modelId: 'model-1', conversationId: 'chat-1',
      runKey: predictionRunKey('chat-1', 'req-1'), emitChunks: false, maxTokens: 1024,
    });
    expect(params.runKey).not.toBe(params.conversationId);
    expect(params).not.toHaveProperty('tools');
    expect(params).not.toHaveProperty('toolChoice');
    // Shared conversation messages come first; the directive rides last so the
    // transcript context is reused instead of replaced by a foreign system prompt.
    expect(params.messages[0]).toEqual({ role: 'assistant', content: 'Earlier summary of the whole session' });
    expect(params.messages.at(-1).role).toBe('user');
    expect(params.messages.at(-1).content).toContain('Predict the single next message');
    expect(params.messages.at(-1).content).toContain('the language the user writes in');
    expect(params.messages.at(-2).cacheControl).toEqual({ type: 'ephemeral' });
    expect(params.messages.at(-1).cacheControl).toBeUndefined();
    expect(params.messages.some((item: any) => item.content === 'discarded pre-summary context')).toBe(false);
    expect(params.messages.some((item: any) => item.content === 'Check shared context too')).toBe(true);
    expect(params.messages.some((item: any) => item.content === 'Sharing it now.')).toBe(true);
    expect(JSON.stringify(params)).not.toContain('not-sent');
    expect(JSON.stringify(params)).not.toContain('Hidden local notice');
    expect(JSON.stringify(params)).not.toContain('other');
  });

  it('does not call the model for a stale source anchor', async () => {
    const stream = vi.fn();
    await expect(generateNextMessagePrediction(request([message('assistant', 'current')], 'old-message'), stream)).resolves.toBeUndefined();
    expect(stream).not.toHaveBeenCalled();
  });
});

describe('prediction output validation', () => {
  const context = [message('user', 'Fix the bug'), message('assistant', 'The bug is fixed.')];
  it.each([
    ['', undefined], ['   ', undefined], ['...', undefined], ['none', undefined],
    ['Fix the bug', undefined], ['THE BUG IS FIXED.', undefined],
    ['x'.repeat(281), undefined], [42, undefined], [null, undefined], [{ text: 'object' }, undefined],
  ])('rejects invalid, duplicate, or meaningless output %#', (raw, expected) => {
    expect(sanitizePrediction(raw, context)).toBe(expected);
  });

  it('accepts short plain text and normalizes whitespace', () => {
    expect(sanitizePrediction('  Run the\nfull test suite. ', context)).toBe('Run the full test suite.');
    expect(sanitizePrediction('x'.repeat(280), context)).toHaveLength(280);
  });

  it.each([
    [{ choices: [{ finish_reason: 'length', message: { content: 'Truncated' } }] }],
    [{ choices: [{ finish_reason: 'stop', message: { content: 'Use tools', tool_calls: [{ name: 'exec' }] } }] }],
    [{ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Truncated' }] }],
    [{ content: [{ type: 'tool_use', name: 'exec' }] }],
    [{ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Truncated' }] } }] }],
    [{ candidates: [{ content: { parts: [{ functionCall: { name: 'exec' } }] } }] }],
  ])('returns empty for tool calls or truncated provider output %#', async (response) => {
    const stream = vi.fn(async () => response);
    await expect(generateNextMessagePrediction(request(context), stream)).resolves.toBeUndefined();
  });

  it('supports the existing OpenAI, Anthropic, and Gemini response envelopes without leaking thought blocks', async () => {
    const responses = [
      { choices: [{ finish_reason: 'stop', message: { content: 'Run tests.' } }] },
      { choices: [{ finish_reason: 'stop', message: { content: [{ type: 'text', text: 'Run tests.' }] } }] },
      { content: [{ type: 'text', text: 'Run tests.' }] },
      { content: 'Run tests.' },
      { candidates: [{ content: { parts: [{ thought: true, text: 'Let me think about this…' }, { text: 'Run tests.' }] } }] },
    ];
    for (const response of responses) {
      const result = await generateNextMessagePrediction(request(context), vi.fn(async () => response));
      expect(result?.text).toBe('Run tests.');
    }
  });

  it('does not retry provider failures', async () => {
    const stream = vi.fn(async () => { throw new Error('fixture provider failure'); });
    await expect(generateNextMessagePrediction(request(context), stream)).rejects.toThrow('fixture provider failure');
    expect(stream).toHaveBeenCalledTimes(1);
  });
});

describe('resolvePredictionKeyAction', () => {
  it('accepts ready ghost text with plain Tab on an empty draft and dismisses on Escape', () => {
    expect(resolvePredictionKeyAction('Tab', { draftLength: 0, status: 'ready' })).toBe('accept');
    expect(resolvePredictionKeyAction('Escape', { draftLength: 0, status: 'ready' })).toBe('dismiss');
  });

  it('never steals Shift+Tab, a non-empty draft, or keys while not ready', () => {
    expect(resolvePredictionKeyAction('Tab', { draftLength: 0, shiftKey: true, status: 'ready' })).toBeNull();
    expect(resolvePredictionKeyAction('Tab', { draftLength: 2, status: 'ready' })).toBeNull();
    expect(resolvePredictionKeyAction('Enter', { draftLength: 0, status: 'ready' })).toBeNull();
    expect(resolvePredictionKeyAction('Tab', { draftLength: 0, status: 'loading' })).toBeNull();
  });
});
