import { describe, expect, it, vi } from 'vitest';
import type { ProviderConfig, SendMessageParams } from '../../types';
import { AnthropicAdapter } from './anthropic.adapter';
import { OpenAIAdapter } from './openai.adapter';
import { OpenRouterAdapter } from './openrouter.adapter';
import { cachedSystemMessage, stablePromptCacheKey } from './promptCache';

const config: ProviderConfig = {
  id: 'p1', name: 'test', type: 'anthropic', baseUrl: 'https://api.anthropic.com',
  apiKey: 'sk-test', defaultModel: 'claude-sonnet-4', timeout: 1000, enabled: true,
  createdAt: 0, updatedAt: 0,
};

class OpenAIProbe extends OpenAIAdapter {
  wire(params: SendMessageParams) { return this.buildRequestBody(params); }
}

describe('shared prompt-cache helpers', () => {
  it('produces deterministic, distinct, bounded keys without exposing path or prompt text', () => {
    const key = stablePromptCacheKey('memory-learn', '/private/Users/alice/secret-project', 'model-1');
    expect(key).toBe(stablePromptCacheKey('memory-learn', '/private/Users/alice/secret-project', 'model-1'));
    expect(key).not.toBe(stablePromptCacheKey('memory-learn', '/private/Users/alice/other-project', 'model-1'));
    expect(key).not.toBe(stablePromptCacheKey('dream', '/private/Users/alice/secret-project', 'model-1'));
    expect(key.length).toBeLessThan(64);
    expect(key).not.toContain('alice');
    expect(key).not.toContain('secret');
  });

  it('attaches a provider-neutral ephemeral breakpoint to stable system text', () => {
    expect(cachedSystemMessage('rules')).toEqual({
      role: 'system', content: 'rules', cacheControl: { type: 'ephemeral' },
    });
  });
});

describe('explicit system-only cache breakpoints on wire', () => {
  it('Anthropic caches the system block without spending a breakpoint on a volatile user tail', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
    try {
      const adapter = new AnthropicAdapter(config);
      await adapter.sendMessage({
        model: 'claude-sonnet-4',
        messages: [cachedSystemMessage('stable extraction rules'), { role: 'user', content: 'transcript A' }],
        conversationId: stablePromptCacheKey('extract', 'rules'),
      });
      await adapter.sendMessage({
        model: 'claude-sonnet-4',
        messages: [cachedSystemMessage('stable extraction rules'), { role: 'user', content: 'transcript B' }],
      });
      const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(first.system).toEqual([
        { type: 'text', text: 'stable extraction rules', cache_control: { type: 'ephemeral' } },
      ]);
      expect(first.cache_control).toBeUndefined();
      expect(second.system).toEqual(first.system);
      expect(second.cache_control).toBeUndefined();
      expect(first.messages).not.toEqual(second.messages);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('OpenRouter Claude keeps the system breakpoint and avoids automatic whole-tail writes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
    try {
      const adapter = new OpenRouterAdapter({ ...config, type: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' });
      await adapter.sendMessage({
        model: 'anthropic/claude-sonnet-4',
        messages: [cachedSystemMessage('stable maintainer rules'), { role: 'user', content: 'issue A' }],
        conversationId: stablePromptCacheKey('github-reply', 'o/r', '1'),
      });
      const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(body.cache_control).toBeUndefined();
      expect(body.session_id).toMatch(/^cc-github-reply-/);
      expect(body.messages[0].content.at(-1).cache_control).toEqual({ type: 'ephemeral' });
      expect(body.messages[1].content.at(-1).cache_control).toBeUndefined();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('OpenAI official endpoint routes requests with the same helper key to one cache shard', () => {
    const key = stablePromptCacheKey('dream', 'analyzer rules');
    const adapter = new OpenAIProbe({ ...config, type: 'openai', baseUrl: 'https://api.openai.com/v1' });
    const first = adapter.wire({ model: 'gpt-4o', messages: [cachedSystemMessage('analyzer rules'), { role: 'user', content: 'session 1' }], conversationId: key });
    const second = adapter.wire({ model: 'gpt-4o', messages: [cachedSystemMessage('analyzer rules'), { role: 'user', content: 'session 2' }], conversationId: key });
    expect(first.prompt_cache_key).toBe(key);
    expect(second.prompt_cache_key).toBe(key);
    expect(JSON.stringify(first.messages[0])).toBe(JSON.stringify(second.messages[0]));
    // OpenAI's cleanMessages strips provider-specific breakpoint fields cleanly.
    expect(JSON.stringify(first.messages)).not.toContain('cacheControl');
  });
});
