import type { AgentMode } from '../core/agents/modePrompts';
import type { RsiConversationState } from '../core/agents/rsiConversation';

export type BackgroundStatus = 'running' | 'waiting' | 'done' | 'stopped' | 'blocked';
export type BackgroundReason = 'question' | 'approval' | 'delegation' | 'configuration' | 'budget' | 'interrupted';

export interface BackgroundTaskRecord {
  status: BackgroundStatus;
  reason?: BackgroundReason;
  source: string;
  startedAt: number;
  finishedAt: number | null;
  unseen: boolean;
  parentConversationId?: string;
  retryAt?: number;
  retryCount?: number;
  dismissed?: boolean;
  reported?: boolean;
  planMode?: boolean;
  reviewMode?: boolean;
  /** Allows a launch interrupted before the first transcript write to recover. */
  promptId: string;
  initialPrompt?: string;
}

export interface Conversation {
  id: string;
  title: string;
  providerId: string;
  modelId: string;
  // Workspace folder this conversation works in, persisted so switching back to
  // an old conversation restores its folder even after an app restart.
  rootPath?: string | null;
  /** Folders opened beside the primary one (see core/workspace/roots.ts). */
  extraRoots?: string[];
  createdAt: number;
  updatedAt: number;
  /** Absent or null for a conversation in the main history. */
  archivedAt?: number | null;
  /** Explicitly marks a conversation created in Chat mode (dialogue only). */
  isChatMode?: boolean;
  backgroundTask?: BackgroundTaskRecord;
  /** Execution protocol and RSI data belong to this stable conversation ID. */
  agentMode?: AgentMode;
  rsi?: RsiConversationState;
  /** Per-session GPT zero-tolerance hard constraint state. */
  gptConstraintState?: import('../core/constraints/gptSessionState').ConstraintSessionStatus;
}

export interface Message {
  id: string;
  conversationId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning_content?: string;
  // Native function calling: the structured calls this assistant turn made, and
  // — on the matching tool-result turns — which call each one answers. Persisted
  // so a reloaded conversation still replays a protocol-valid history.
  toolCalls?: import('./provider.types').ToolCall[];
  /** Read-only child transcripts owned by this assistant turn. */
  subAgentRuns?: import('./subAgent.types').SubAgentRun[];
  toolCallId?: string;
  toolName?: string;
  // Anthropic extended thinking blocks, kept verbatim (signature included) so a
  // tool-calling turn can be replayed to the API exactly as it was produced.
  thinkingBlocks?: import('./provider.types').ThinkingBlock[];
  modelId?: string;
  providerId?: string;
  tokensUsed?: number;
  /** Split counts for cost math; older turns only carry the total above. */
  promptTokens?: number;
  completionTokens?: number;
  /** Prompt tokens read from the provider cache, if reported for the whole turn. */
  cacheHitTokens?: number;
  createdAt: number;
  isQuestion?: boolean;
  questionOptions?: string[];
  isToolResult?: boolean;
  // Screenshots the agent took while driving the computer, as data URLs. Held in
  // memory only — they are megabytes each, so persistMessage strips them before
  // the transcript is written to disk, and a reloaded conversation just takes a
  // fresh screenshot if it needs to look again.
  images?: string[];
  // Local UI-only notices (e.g. /help output, /diff results) that are shown in
  // the transcript but NOT sent back to the model as conversation context.
  isLocalNotice?: boolean;
  // Context compaction. The summary message REPLACES the messages it covers in
  // what is sent to the model, but nothing is deleted — the covered messages
  // stay in the transcript so the conversation still reads continuously.
  isSummary?: boolean;
  summaryKind?: 'auto' | 'manual';
  /** Id of the last message this summary covers. */
  summaryUpToId?: string;
  // Time in milliseconds the whole agent turn took (including tool runs).
  thinkingTime?: number;
  /** Model streaming time for this reply only (excludes tool execution), used for TPS. */
  generationTime?: number;
  // The turn ended by interruption (network drop) or by hitting the output
  // limit rather than finishing — the UI offers one-click continuation for it.
  interrupted?: boolean;
  /** Provider metadata from the final stream segment, never inferred from the request. */
  responseEvidence?: { model?: string; fingerprint?: string };
  /** A complete background reply, committed in the same write as its text. */
  backgroundFinal?: boolean;
  /** Records an interaction boundary before the separate task-state write. */
  backgroundWait?: BackgroundReason;
  backgroundApprovalResult?: boolean;
  backgroundApprovalRefresh?: boolean;
}

export interface ChatState {
  /** True while ANY conversation has a live agent run. */
  isStreaming: boolean;
  /** Live streaming state per conversation, keyed by conversation id. */
  streamingRuns: Record<string, {
    content: string;
    reasoningContent: string;
    status: 'thinking' | 'writing' | null;
    toolName: string | null;
  }>;
  error: string | null;
}
