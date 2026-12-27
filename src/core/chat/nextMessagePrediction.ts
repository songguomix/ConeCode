import type { ChatStreamParams } from '../../types/ipc.types';
import type { Message } from '../../types/chat.types';

export const MAX_PREDICTION_LENGTH = 280;
// Share the live conversation context (after the latest compaction summary)
// instead of an amnesiac 4-message slice, bounded so prefill stays quick.
const MAX_CONTEXT_MESSAGES = 24;
const MAX_CONTEXT_CHARS = 32_000;
// Headroom for models that spend thinking tokens before emitting content; a
// tiny 90-token cap silently truncated reasoning models with finish_reason=length.
const MAX_PREDICTION_TOKENS = 1_024;

// Appended AFTER the shared conversation so the request keeps the transcript
// tail and the directive sits where generation happens.
const PREDICTION_DIRECTIVE = [
  'Predict the single next message the user is most likely to type next in the conversation above.',
  'Reply with only that message: one short line in the language the user writes in, in the user\u2019s voice.',
  'No reasoning, no explanation, no quotes, no Markdown, no tool calls.',
  'If no plausible next message exists, reply with the single word: none',
].join('\n');

export interface PredictionAnchor {
  conversationId: string;
  sourceMessageId: string;
}

export interface PredictionResult extends PredictionAnchor {
  text: string;
}

export type PredictionStream = (params: ChatStreamParams) => Promise<any>;

let requestSequence = 0;

export function nextPredictionRequestId(): string {
  requestSequence += 1;
  return `${Date.now().toString(36)}-${requestSequence.toString(36)}`;
}

export function predictionRunKey(conversationId: string, requestId: string): string {
  return `prediction:${conversationId}:${requestId}`;
}

/** Grey ghost text inside the composer: plain Tab accepts, Escape dismisses. */
export function resolvePredictionKeyAction(
  key: string,
  options: { draftLength: number; shiftKey?: boolean; status: 'idle' | 'loading' | 'ready' | 'error' },
): 'accept' | 'dismiss' | null {
  if (options.status !== 'ready') return null;
  if (key === 'Escape') return 'dismiss';
  if (key === 'Tab' && !options.shiftKey && options.draftLength === 0) return 'accept';
  return null;
}

export function completedPredictionAnchor(messages: Message[], conversationId: string | null): PredictionAnchor | null {
  if (!conversationId) return null;
  const last = messages[messages.length - 1];
  if (!last || last.conversationId !== conversationId || last.role !== 'assistant') return null;
  if (last.isLocalNotice || last.isSummary || last.interrupted || !last.content.trim()) return null;
  return { conversationId, sourceMessageId: last.id };
}

function contextForPrediction(messages: Message[], anchor: PredictionAnchor): Message[] {
  const anchorIndex = messages.findIndex((message) => message.id === anchor.sourceMessageId);
  if (anchorIndex < 0) return [];
  const scoped = messages.slice(0, anchorIndex + 1)
    .filter((message) => message.conversationId === anchor.conversationId);
  // Match what the model itself sees after compaction: the latest summary plus
  // the turns that follow it, never discarded pre-summary history.
  let summaryIndex = -1;
  for (let i = scoped.length - 1; i >= 0; i--) {
    if (scoped[i].isSummary) { summaryIndex = i; break; }
  }
  const eligible = scoped.slice(summaryIndex >= 0 ? summaryIndex : 0)
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && !message.isLocalNotice && !message.isToolResult)
    .slice(-MAX_CONTEXT_MESSAGES);
  let budget = MAX_CONTEXT_CHARS;
  const bounded: Message[] = [];
  for (let index = eligible.length - 1; index >= 0 && budget > 0; index--) {
    const message = eligible[index];
    const content = message.content.trim().slice(-budget);
    if (!content) continue;
    bounded.unshift({ ...message, content, images: undefined });
    budget -= content.length;
  }
  return bounded;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

export function sanitizePrediction(value: unknown, context: Message[]): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || text.length > MAX_PREDICTION_LENGTH || !/[\p{L}\p{N}]/u.test(text)) return undefined;
  const candidate = normalize(text);
  if (['none', 'n/a', 'no suggestion', 'null', 'undefined'].includes(candidate)) return undefined;
  if (context.some((message) => normalize(message.content) === candidate)) return undefined;
  return text;
}

function textFromContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    if (content.some((part: any) => part !== null && typeof part === 'object' && part.type && part.type !== 'text')) return undefined;
    return content.map((part: any) => typeof part === 'string' ? part : (part?.text ?? '')).join('');
  }
  return undefined;
}

function responseText(result: any): string | undefined {
  const choice = result?.choices?.[0];
  if (choice) {
    if (choice.message?.tool_calls?.length || ['length', 'content_filter'].includes(choice.finish_reason)) return undefined;
    return textFromContent(choice.message?.content);
  }
  if (Array.isArray(result?.content)) {
    if (result.content.some((block: any) => block?.type === 'tool_use') || result.stop_reason === 'max_tokens' || result.finish_reason === 'length') return undefined;
    return textFromContent(result.content.filter((block: any) => block?.type === 'text'));
  }
  if (typeof result?.content === 'string') {
    if (result.finish_reason === 'length' || result.toolCalls?.length || result.tool_calls?.length) return undefined;
    return result.content;
  }
  const candidate = result?.candidates?.[0];
  if (candidate) {
    if (candidate.finishReason === 'MAX_TOKENS' || result?.finish_reason === 'length') return undefined;
    const parts = candidate.content?.parts;
    if (!Array.isArray(parts) || parts.some((part: any) => part?.functionCall)) return undefined;
    // Gemini thinking models interleave thought summaries (thought: true) with
    // the answer; joining them leaks chain-of-thought into the composer.
    return parts.filter((part: any) => !part?.thought).map((part: any) => part?.text ?? '').join('');
  }
  return undefined;
}

/**
 * Text-only use of the existing provider stream sharing the real conversation
 * context and cache/session id. The unique runKey owns only the abort slot, so
 * cancellation never touches the visible chat run, while emitChunks:false keeps
 * prediction tokens out of the transcript. No retry or agent loop lives here.
 */
export async function generateNextMessagePrediction(
  args: PredictionAnchor & {
    providerId: string;
    modelId: string;
    requestId: string;
    messages: Message[];
  },
  stream: PredictionStream,
): Promise<PredictionResult | undefined> {
  const anchor = completedPredictionAnchor(args.messages, args.conversationId);
  if (!anchor || anchor.sourceMessageId !== args.sourceMessageId) return undefined;
  const context = contextForPrediction(args.messages, anchor);
  if (!context.length) return undefined;
  const result = await stream({
    providerId: args.providerId,
    modelId: args.modelId,
    conversationId: args.conversationId,
    runKey: predictionRunKey(args.conversationId, args.requestId),
    emitChunks: false,
    maxTokens: MAX_PREDICTION_TOKENS,
    messages: [
      ...context.map((message, index) => ({
        role: message.role,
        content: message.content,
        // Cache through the transcript, not the directive: the next prediction
        // appends turns after this point and can reuse this exact prefix.
        ...(index === context.length - 1 ? { cacheControl: { type: 'ephemeral' as const } } : {}),
      })),
      { role: 'user', content: PREDICTION_DIRECTIVE },
    ],
  });
  const text = sanitizePrediction(responseText(result), context);
  return text ? { ...anchor, text } : undefined;
}
