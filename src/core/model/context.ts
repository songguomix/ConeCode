/**
 * Context budget — pure.
 *
 * Default budget is 256K: enough for most work, cheaper and faster than
 * burning a 1M window on every turn. "Full context" (a Settings switch)
 * lifts the cap to whatever the model itself declares. An explicit per-model
 * limit override always wins over both.
 */

export const DEFAULT_CONTEXT_TOKENS = 256_000;

export function effectiveContextWindow(
  modelWindow: number | undefined | null,
  fullContext: boolean,
  hasOverride = false,
): number {
  const w = modelWindow && modelWindow > 0 ? modelWindow : DEFAULT_CONTEXT_TOKENS;
  return fullContext || hasOverride ? w : Math.min(w, DEFAULT_CONTEXT_TOKENS);
}
import type { ChatMessage } from '../../types';
import { estimateTokens } from '../tokens';


export function estimateChatMessageTokens(
  messages: readonly ChatMessage[],
  reasoning: 'all' | 'tools' | 'none' = 'none',
  includeAnthropicThinking = false,
): number {
  let tokens = 0;
  for (const message of messages) {
    tokens += 4; // approximate message framing
    tokens += typeof message.content === 'string'
      ? estimateTokens(message.content)
      : message.content.reduce((sum, part) => sum + (part.type === 'text' ? estimateTokens(part.text) : 1024), 0);
    if (reasoning === 'all' || (reasoning === 'tools' && message.tool_calls?.length)) {
      tokens += estimateTokens(message.reasoning_content);
    }
    for (const call of message.tool_calls || []) {
      tokens += estimateTokens(call.name) + estimateTokens(call.rawArguments ?? JSON.stringify(call.arguments ?? {}));
    }
    if (includeAnthropicThinking && message.role === 'assistant') {
      for (const block of message.thinking_blocks || []) {
        if (block.signature) tokens += estimateTokens(block.thinking);
      }
    }
  }
  return tokens;
}
