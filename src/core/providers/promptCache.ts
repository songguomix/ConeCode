import type { ChatMessage } from '../../types';

/**
 * Deterministic, bounded routing key for provider prompt caches (OpenAI
 * `prompt_cache_key`, OpenRouter `session_id`). Identity material is hashed so
 * paths, prompts and project names never travel as readable key metadata.
 * A hash collision is safe: providers still verify the actual prompt prefix.
 */
export function stablePromptCacheKey(namespace: string, ...parts: string[]): string {
  const input = parts.join('\u0000');
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `cc-${namespace}-${(hash >>> 0).toString(36)}`;
}

/** Stable instruction block with an explicit cache breakpoint for capable adapters. */
export function cachedSystemMessage(content: string): ChatMessage {
  return { role: 'system', content, cacheControl: { type: 'ephemeral' } };
}
