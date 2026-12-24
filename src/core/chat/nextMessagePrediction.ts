import type { ChatStreamParams } from '../../types/ipc.types';
import type { Message } from '../../types/chat.types';

export const MAX_PREDICTION_LENGTH = 280;
// Speed budget: the ghost text must land while the user is still deciding what
// to type, so prefill stays small (few, short recent messages) and generation
// is capped near one line of output.
const MAX_CONTEXT_MESSAGES = 4;
const MAX_CONTEXT_CHARS = 6_000;
const MAX_PREDICTION_TOKENS = 90;

// One tight directive block: every clause either shortens the response or
// removes work (no tools, no reasoning, instant exit word).
const PREDICTION_SYSTEM_PROMPT = [
  'Autocomplete the user\u2019s next chat message. Optimize for instant output.',
  'Reply with exactly one short message the user is most likely to type next:',
  'a single line, at most 50 characters, in the language the user writes in, in the user\u2019s voice.',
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
  const eligible = messages.slice(0, anchorIndex + 1)
    .filter((message) => message.conversationId === anchor.conversationId)
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && !message.isLocalNotice)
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

function responseText(result: any): string | undefined {
  const choice = result?.choices?.[0];
  if (choice) {
    if (choice.message?.tool_calls?.length || ['length', 'content_filter'].includes(choice.finish_reason)) return undefined;
    return choice.message?.content;
  }
  if (Array.isArray(result?.content)) {
    if (result.content.some((block: any) => block?.type !== 'text') || result.stop_reason === 'max_tokens') return undefined;
    return result.content.map((block: any) => block?.text).join('');
  }
  const candidate = result?.candidates?.[0];
  if (candidate) {
    if (candidate.finishReason === 'MAX_TOKENS') return undefined;
    const parts = candidate.content?.parts;
    if (!Array.isArray(parts) || parts.some((part: any) => part?.functionCall)) return undefined;
    return parts.map((part: any) => part?.text).join('');
  }
  return undefined;
}

/**
 * Independent text-only use of the existing provider stream. The unique run key
 * keeps cancellation away from the visible chat run, while emitChunks:false
 * keeps prediction tokens out of the transcript. No retry or agent loop lives here.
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
    conversationId: predictionRunKey(args.conversationId, args.requestId),
    emitChunks: false,
    maxTokens: MAX_PREDICTION_TOKENS,
    messages: [
      { role: 'system', content: PREDICTION_SYSTEM_PROMPT },
      ...context.map((message) => ({ role: message.role, content: message.content })),
    ],
  });
  const text = sanitizePrediction(responseText(result), context);
  return text ? { ...anchor, text } : undefined;
}
