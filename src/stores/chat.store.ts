import { FREE_PROVIDER_ID, FREE_WEEKLY_TOKEN_LIMIT } from '../core/providers/free.adapter';
import { reasoningReplayFor } from '../core/providers/reasoningReplay';
import { cachedSystemMessage } from '../core/providers/promptCache';
import { normalizeTokenUsage, type TokenUsage } from '../core/providers/tokenUsage';
import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type { BackgroundReason, BackgroundTaskRecord, Conversation, Message, ReasoningEffort, ChatMessage, ContentPart, ToolCall, ThinkingBlock } from '../types';
import type { GithubPushBranches } from '../types/github.types';
import { getWorkspaceVersion, useWorkspaceStore, type WorkspaceSnapshot, type ContextFile } from './workspace.store';
import { recordSubAgentRun } from './subAgents.store';
import type { SubAgentRun } from '../types/subAgent.types';
import { useUIStore } from './ui.store';
import { useSettingsStore } from './settings.store';
import { useLanguageStore } from './language.store';
import { useTodosStore, type TodoStatus } from './todos.store';
import { useMemoryStore } from './memory.store';
import { useMemoryV2Store, isMemoryV2Active, type TaskMemoryContext } from './memoryV2.store';
import { useFreeStore } from './free.store';
import type { MemoryEntry } from '../core/memory/memory';
import { isVolatileMemory } from '../core/memory/durability';
import { formatMemoryFiles } from '../core/memory/memoryFiles';
import { hashString } from '../core/memory/v2/model';
import { agentModePrompt, RSI_COST_LOCK_PROMPT, RSI_UI_DESIGN_PROMPT, type AgentMode } from '../core/agents/modePrompts';
import {
  defaultRsiState, isRsiConversation, rsiDirectionPrompt, readRsiProgress, rsiWorkspaceDir,
  type RsiConversationState, type RsiDirectionConfig, type RsiRunRef,
} from '../core/agents/rsiConversation';
import { useSkillsStore } from './skills.store';
import { useComputerStore } from './computer.store';
import { useGoalStore, type ConversationGoal } from './goal.store';
import { resolveEffort } from '../core/model/resolveEffort';
import { effectiveContextWindow, estimateChatMessageTokens } from '../core/model/context';
import { estimateTokens } from '../core/tokens';
import { buildCostSnapshot, messageCost, formatUSD } from '../core/pricing/cost';
import { rsiHistoryContext } from '../core/agents/rsiHistory';
import { RsiExecutionMonitor, type RsiToolEvidence } from '../core/agents/rsiRuntime';
import { useInstallGateStore, isHolding } from './installGate.store';
import { usePluginStore } from './plugin.store';
import { useProviderStore } from './provider.store';
import { getGptConstraintStatus, learnGptConstraintAlias } from './gptConstraintChoice';
import { useImageGenStore } from './imageGen.store';
import { useAutoScreenshotStore } from './autoScreenshot.store';
import { isChatConversation, isWorkConversation, isUnarchivedConversation, pickReusableConversation } from '../core/workspace/conversations';
import { usePromptStore } from './prompt.store';
import { resolveImageGenCredentials, requestImageGeneration } from '../core/image/imageGen';
import type { ChangeKind } from './codeChanges.store';
import { ASPECT_RATIOS, resolveArtStyleId } from '../core/image/prompts';
import type { AspectRatio } from '../core/image/types';
import {
  buildToolset,
  decodeMcpToolName,
  parsePromptToolCalls,
  PLAN_MODE_TOOLS,
  renderPromptToolList,
  toolActionLabel,
  validateToolArgs,
  type McpToolInfo,
  DELEGATION_TOOLS,
} from '../core/tools/definitions';
import {
  validateComputerRequest,
  describeAction as describeComputerAction,
  READ_ONLY_ACTIONS,
  type ComputerFrame,
  type ComputerRequest,
  type ComputerTarget,
} from '../core/computer/computer';
import {
  pageSnapshot, pageClick, pageFill, pageEval, pageHistory, waitForPage,
} from '../core/preview/agentpage';
import { normalizeWebUrl, isLocalUrl, parseResultRef } from '../core/browser/policy';
import { toSample, checkBreaches, describeBreach, formatBytes, DEFAULT_THRESHOLDS } from '../core/monitor/perf';
import { useMonitorStore } from './monitor.store';
import { finishBackgroundRun, updateBackgroundTask, type BackgroundRunOutcome } from './background.store';
import {
  ConstraintViolationError,
  gptDetector,
  hardConstraintInjector,
  postGenerationGuard,
} from '../core/constraints';

/** The headless built-in browser (main process), if this session has one. */
const browserAPI = () => (window as any).electronAPI?.browser;
/** True when the agent currently drives an external page headlessly. */
async function useHeadlessBrowser(): Promise<boolean> {
  try {
    return (await browserAPI()?.status())?.active === true;
  } catch {
    return false;
  }
}
/** Best-effort release of the hidden window (navigating the preview instead). */
function releaseHeadlessBrowser(): void {
  try {
    void browserAPI()?.close()?.catch(() => {});
  } catch {
    // No bridge (web preview) — nothing to release.
  }
}

// Why the most recent stream ended (OpenAI `finish_reason`), captured by the
// global chunk listener and read back in runAgentLoop to explain empty replies.
// Keyed per conversation so concurrent runs never overwrite each other.
const runFinishReasons = new Map<string, string | null>();
// One abort controller per conversation with a live agent run. Several
// conversations — even on the same model — can stream at the same time.
const runControllers = new Map<string, AbortController>();
// Invalidates slower conversation loads when the user clicks through chats
// quickly. Without it, an older message:list response can overwrite the newer
// conversation that is already on screen.
let conversationLoadRequest = 0;
/** Re-entrancy guard: two rapid "enter RSI" flips must not spawn two sessions. */
let rsiAutoCreateInFlight = false;

/**
 * Coalesce rapid "new chat" clicks per mode/folder. Without this, two calls
 * that both await the message-count IPC can each see the same blank state and
 * create a duplicate conversation.
 */
const newConversationInFlight = new Map<string, Promise<string>>();
function coalesceNewConversation(key: string, run: () => Promise<string>): Promise<string> {
  const pending = newConversationInFlight.get(key);
  if (pending) return pending;
  const started = run().finally(() => {
    if (newConversationInFlight.get(key) === started) newConversationInFlight.delete(key);
  });
  newConversationInFlight.set(key, started);
  return started;
}

/**
 * Persisted message counts per conversation. Null when the main process does
 * not expose the bridge (older builds, tests): callers then only trust the
 * active conversation's in-memory transcript instead of reopening unknown ones.
 */
async function readMessageCounts(): Promise<Record<string, number> | null> {
  try {
    const api = (window as any).electronAPI?.message;
    const counts = await api?.counts?.();
    return counts && typeof counts === 'object' ? counts as Record<string, number> : null;
  } catch {
    return null;
  }
}

export interface SendMessageOptions {
  rsiExecution?: boolean;
  /** Internal continuation: preserve evidence and spend across user interaction. */
  rsiResume?: boolean;
  /**
   * Programmatic delivery (queued turn replay, one-click continue): the
   * composer's attachments belong to the user's next manual send, so they must
   * not ride along with—or be consumed by—this turn.
   */
  keepComposerImages?: boolean;
  /** Attachments already captured for this turn by the local or remote composer. */
  images?: string[];
  /** Turn-scoped non-image files captured from the composer for this send. */
  contextFiles?: ContextFile[];
  /** Internal task context captured when retrieval completes. */
  taskMemory?: TaskMemoryContext;
  /** Synthetic continuation uses the current task memory. */
  reuseTaskMemory?: boolean;
  /** Continue an interrupted tool/assistant turn from the persisted transcript. */
  recoveringBackground?: boolean;
  recoveringApproval?: boolean;
  /** Turn-scoped preview pins/elements reference sent to the model only (not the user bubble). */
  previewContext?: string;
}
const memoryAnchors = new Map<string, { rootPath: TaskWorkspace['rootPath']; text: string; messageId: string }>();
const taskMemoryByConversation = new Map<string, TaskMemoryContext>();
const rsiSpendBaselines = new Map<string, number>();
const MAX_EDITOR_SNAPSHOTS = 4;
const editorContextAnchors = new Map<string, {
  path?: string;
  snapshots: { contentHash: string; messageId: string; text: string }[];
}>();
// Stabilize auto reasoning effort per conversation so short follow-ups do not
// downgrade thinking config mid-session and invalidate Anthropic/KV caches.
const autoEffortByConversation = new Map<string, { modelKey: string; effort: 'low' | 'medium' | 'high' }>();
const EFFORT_RANK: Record<'low' | 'medium' | 'high', number> = { low: 0, medium: 1, high: 2 };
type TaskWorkspaceContext = Pick<WorkspaceSnapshot,
  'rootPath' | 'extraRoots' | 'selectedFile' | 'fileContent' | 'selectedFileIsImage' |
  'contextFiles' | 'agentsMd' | 'agentsMdPath' | 'memoryFiles'>;
type TaskWorkspace = TaskWorkspaceContext & {
  allRoots: () => string[];
  mcpTools: McpToolInfo[];
};

function taskWorkspaceFrom(workspace: TaskWorkspaceContext, mcpTools: McpToolInfo[] = []): TaskWorkspace {
  const roots = workspace.rootPath ? [workspace.rootPath, ...workspace.extraRoots.map((root) => root.path)] : [];
  return { ...workspace, mcpTools, allRoots: () => roots };
}

const emptyTaskWorkspace = taskWorkspaceFrom({
  rootPath: null, extraRoots: [], selectedFile: null, fileContent: null,
  selectedFileIsImage: false, contextFiles: [], agentsMd: null, agentsMdPath: null, memoryFiles: [],
});

function visibleConversationWorkspace(conversationId: string, conversation?: Conversation) {
  const workspace = useWorkspaceStore.getState();
  if (useChatStore.getState().activeConversationId !== conversationId) return undefined;
  if (conversation?.rootPath !== undefined && workspace.rootPath !== conversation.rootPath) return undefined;
  return workspace;
}

function peekComposerDraft(workspace: ReturnType<typeof visibleConversationWorkspace>): { images: string[]; files: ContextFile[] } {
  if (!workspace) return { images: [], files: [] };
  const images = workspace.contextFiles.flatMap((file) => file.isImage && file.dataUrl ? [file.dataUrl] : []);
  const files = workspace.contextFiles.filter((file) => !(file.isImage && file.dataUrl) && file.turnScoped);
  return { images, files };
}

function removeConsumedComposerDraft(consumed: { images: string[]; files: ContextFile[] }): void {
  const imageUrls = new Set(consumed.images);
  const filePaths = new Set(consumed.files.map((file) => file.path));
  if (!imageUrls.size && !filePaths.size) return;
  // Remove only the captured items so files dropped mid-send stay in the box.
  useWorkspaceStore.setState((s) => ({
    contextFiles: s.contextFiles.filter((file) => {
      if (file.isImage && file.dataUrl && imageUrls.has(file.dataUrl)) return false;
      return !filePaths.has(file.path);
    }),
  }));
}

async function resolveTaskWorkspace(conversationId: string, conversation?: Conversation): Promise<TaskWorkspace> {
  const live = visibleConversationWorkspace(conversationId, conversation);
  if (live) return taskWorkspaceFrom(live.saveSnapshot(), live.mcpTools);

  const saved = useChatStore.getState().workspaceSnapshots.get(conversationId);
  if (saved && (!conversation || snapshotMatchesConversation(saved, conversation))) {
    return taskWorkspaceFrom(saved);
  }
  if (!conversation?.rootPath) return emptyTaskWorkspace;
  const loaded = await useWorkspaceStore.getState().loadSnapshot(conversation.rootPath, conversation.extraRoots)
    .catch(() => null);
  return loaded ? taskWorkspaceFrom(loaded) : emptyTaskWorkspace;
}

interface RsiExecutionSession {
  runId: string | null;
  workspace: TaskWorkspace;
  monitor: RsiExecutionMonitor;
  pendingScreenshot?: { ticket: number; dataUrl: string };
  spendUsd: number;
  startSpendUsd?: number;
}
const rsiExecutionSessions = new Map<string, RsiExecutionSession>();

function resumableRsiSession(convId: string): RsiExecutionSession | undefined {
  const session = rsiExecutionSessions.get(convId);
  const runs = useChatStore.getState().conversations.find((c) => c.id === convId)?.rsi?.runs ?? [];
  const latest = runs[runs.length - 1];
  return session && latest?.id === session.runId && latest.status !== 'completed' ? session : undefined;
}

function resumeRsiExecution(convId: string): boolean {
  const state = useChatStore.getState();
  const runs = state.conversations.find((c) => c.id === convId)?.rsi?.runs ?? [];
  const run = runs[runs.length - 1];
  const users = state.messages.filter((m) => m.conversationId === convId && m.role === 'user' && !m.isToolResult && !m.isLocalNotice);
  const user = users[users.length - 1];
  return !!run && run.status !== 'completed' && (!user || run.updatedAt >= user.createdAt);
}

/** Live streaming state of one conversation's agent run. */
export interface StreamRunState {
  /** Display-only row at the compaction boundary until the summary is saved. */
  pendingSummary?: Message;
  content: string;
  reasoningContent: string;
  status: 'thinking' | 'writing' | null;
  /** Tool the model is currently calling, shown while arguments stream in. */
  toolName: string | null;
  /**
   * Auto-retry in progress after a transient failure (network drop, model
   * stream death). Rendered as a live reconnecting pill so a retry reads as
   * activity, not a silent freeze. Null while streaming normally. `max` is
   * reserved for older open-ended retry records; new runs are bounded.
   */
  retry: { attempt: number; max: number | null } | null;
  /** Running O(1) token estimate of content + reasoningContent during streaming. */
  streamedTokens?: number;
}

const EMPTY_RUN: StreamRunState = { content: '', reasoningContent: '', status: null, toolName: null, retry: null, streamedTokens: 0 };

// Token deltas arrive faster than a frame. Flush all runs together so live
// replies and store subscribers see one update per animation frame.
type RunDelta = {
  text: string;
  reasoning: string;
  status?: StreamRunState['status'];
  toolName?: string | null;
  /** Fresh tokens added since the last flush (for O(1) context estimates). */
  addedTokens: number;
};
const pendingRunDeltas = new Map<string, RunDelta>();
let runDeltaHandle: number | null = null;

function ensureDelta(convId: string): RunDelta {
  let d = pendingRunDeltas.get(convId);
  if (!d) {
    d = { text: '', reasoning: '', addedTokens: 0 };
    pendingRunDeltas.set(convId, d);
  }
  return d;
}

function scheduleRunDeltaFlush() {
  if (runDeltaHandle != null) return;
  const raf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (fn: FrameRequestCallback) => setTimeout(() => fn(Date.now()), 16) as unknown as number;
  runDeltaHandle = raf(() => {
    runDeltaHandle = null;
    flushRunDeltas();
  }) as unknown as number;
}

function flushRunDeltas() {
  if (pendingRunDeltas.size === 0) return;
  const batch = [...pendingRunDeltas.entries()];
  pendingRunDeltas.clear();
  useChatStore.setState((s) => {
    let runs = s.streamingRuns;
    let changed = false;
    for (const [convId, d] of batch) {
      const current = runs[convId];
      if (!current) continue; // run ended mid-frame — drop the rest
      const next: StreamRunState = {
        ...current,
        content: d.text ? current.content + d.text : current.content,
        reasoningContent: d.reasoning ? current.reasoningContent + d.reasoning : current.reasoningContent,
        status: d.status !== undefined ? d.status : current.status,
        toolName: d.toolName !== undefined ? d.toolName : current.toolName,
        streamedTokens: (current.streamedTokens ?? 0) + (d.addedTokens || 0),
      };
      if (
        next.content === current.content &&
        next.reasoningContent === current.reasoningContent &&
        next.status === current.status &&
        next.toolName === current.toolName &&
        next.streamedTokens === current.streamedTokens
      ) {
        continue;
      }
      if (!changed) {
        runs = { ...s.streamingRuns };
        changed = true;
      }
      runs[convId] = next;
    }
    return changed ? { streamingRuns: runs } : s;
  });
}

/** Register a new run for `convId`, replacing any stale entry. */
function startRun(convId: string, pendingSummary?: Message): AbortController {
  const controller = new AbortController();
  runControllers.set(convId, controller);
  runFinishReasons.set(convId, null);
  pendingRunDeltas.delete(convId);
  useChatStore.setState((s) => ({
    streamingRuns: { ...s.streamingRuns, [convId]: pendingSummary ? { ...EMPTY_RUN, pendingSummary } : { ...EMPTY_RUN, status: 'thinking' } },
    isStreaming: true,
    // A fresh turn supersedes the stalled one.
    continuableConvId: s.continuableConvId === convId ? null : s.continuableConvId,
  }));
  return controller;
}

/** Merge a patch into a conversation's live run state (creating it if needed). */
function patchRun(convId: string, patch: Partial<StreamRunState>) {
  useChatStore.setState((s) => {
    const current = s.streamingRuns[convId];
    if (!current) return s; // run already ended — drop late chunks
    const next: StreamRunState = { ...current, ...patch };
    if (patch.streamedTokens === undefined && (patch.content !== undefined || patch.reasoningContent !== undefined)) {
      next.streamedTokens = estimateTokens(next.content) + estimateTokens(next.reasoningContent);
    }
    return {
      streamingRuns: { ...s.streamingRuns, [convId]: next },
    };
  });
}

/**
 * Append streamed text/reasoning (and optional status) into the per-frame
 * buffer. Callers that need a synchronous write (run end) should flushRunDeltas
 * after the last queueRunDelta.
 */
function queueRunDelta(convId: string, delta: Partial<Omit<RunDelta, 'text' | 'reasoning' | 'addedTokens'>> & {
  text?: string;
  reasoning?: string;
  addedTokens?: number;
}) {
  const d = ensureDelta(convId);
  if (delta.text) d.text += delta.text;
  if (delta.reasoning) d.reasoning += delta.reasoning;
  if (delta.addedTokens) d.addedTokens += delta.addedTokens;
  if (delta.status !== undefined) d.status = delta.status;
  if (delta.toolName !== undefined) d.toolName = delta.toolName;
  scheduleRunDeltaFlush();
}

/** Remove a conversation's run and recompute the any-run `isStreaming` flag. */
function endRun(convId: string) {
  runControllers.delete(convId);
  runFinishReasons.delete(convId);
  // Apply any last buffered tokens before the run disappears.
  if (pendingRunDeltas.has(convId)) flushRunDeltas();
  pendingRunDeltas.delete(convId);
  useChatStore.setState((s) => {
    if (!s.streamingRuns[convId]) return {} as any;
    const runs = { ...s.streamingRuns };
    delete runs[convId];
    return { streamingRuns: runs, isStreaming: Object.keys(runs).length > 0 };
  });
  // A queued follow-up (typed mid-run, opencode-style) becomes the next turn.
  void useChatStore.getState().flushQueue(convId);
}

// ---------------------------------------------------------------------------
// RSI conversation state — direction config and run history live on the real
// conversation record (persisted), scoped to one stable conversation id.
// Nothing here fabricates progress: run records are written by the actual
// agent loop lifecycle, iteration numbers come from LOOP_STATE.json.
// ---------------------------------------------------------------------------

/** Patch the RSI state of one conversation on disk and in memory. */
const rsiStateWrites = new Map<string, Promise<void>>();

async function applyRsiState(
  convId: string,
  mutate: (rsi: RsiConversationState) => RsiConversationState,
): Promise<void> {
  // Each mutation reads the state left by its predecessor. Direction autosave
  // must not overwrite a run added while its persistence request was pending.
  const previous = rsiStateWrites.get(convId) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    const conv = useChatStore.getState().conversations.find((c) => c.id === convId);
    if (!conv || !isRsiConversation(conv) || !conv.rsi) return;
    const rsi = mutate(conv.rsi);
    await window.electronAPI.conversation.update(convId, { rsi });
    useChatStore.setState((s) => ({
      conversations: s.conversations.map((c) => (c.id === convId ? { ...c, rsi } : c)),
    }));
  });
  rsiStateWrites.set(convId, pending);
  try {
    await pending;
  } finally {
    if (rsiStateWrites.get(convId) === pending) rsiStateWrites.delete(convId);
  }
}

/** Open a run record on a real RSI conversation. Null when this is not one. */
export async function beginRsiRun(convId: string): Promise<string | null> {
  const conv = useChatStore.getState().conversations.find((c) => c.id === convId);
  if (!conv || !isRsiConversation(conv) || !conv.rsi) return null;
  const run: RsiRunRef = {
    id: uuidv4(), status: 'running', iteration: 0, result: null,
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  await applyRsiState(convId, (rsi) => ({ ...rsi, status: 'running', runs: [...rsi.runs, run] }));
  return run.id;
}

/**
 * Close a run record with what actually happened. The iteration number is read
 * from the conversation's own LOOP_STATE.json (missing file → the run ended
 * before the loop wrote one) — never guessed locally.
 */
export async function finalizeRsiRun(
  convId: string,
  runId: string,
  outcome: 'completed' | 'stopped' | 'failed',
  cause?: string | null,
): Promise<void> {
  let iteration = 0;
  try {
    const conversation = useChatStore.getState().conversations.find((c) => c.id === convId);
    const root = conversation?.rootPath;
    if (root) {
      const raw = await window.electronAPI.fs.readFile(
        `${rsiWorkspaceDir(root, convId)}/LOOP_STATE.json`,
      );
      iteration = readRsiProgress(raw)?.iteration ?? 0;
    }
  } catch { /* no evidence yet — iteration stays 0 */ }
  await applyRsiState(convId, (rsi) => {
    if (!rsi.runs.some((run) => run.id === runId)) return rsi;
    // Read the serialized, current state after the progress-file await: another
    // execution or direction save may have landed while the old run unwound.
    const runs = rsi.runs.map((run) => run.id === runId
      ? {
          ...run,
          status: outcome,
          iteration,
          result: outcome === 'failed' ? (cause || 'failed') : outcome === 'stopped' ? cause || null : null,
          updatedAt: Date.now(),
        }
      : run);
    // Only the newest execution owns the conversation's status. A superseded
    // run can finish after its replacement has started or already completed.
    const latest = runs[runs.length - 1];
    return { ...rsi, runs, status: latest.status === 'stopped' ? 'idle' : latest.status };
  });
}

/**
 * Write a message to the transcript on disk without its transient tool images.
 */
async function persistMessage(message: Message): Promise<void> {
  const { images, ...withoutImages } = message;
  await window.electronAPI.message.create(
    images?.length ? { ...withoutImages, content: message.content } : message,
  );
}

/**
 * Only send the most recent chat images. Computer frames are run-local.
 */
const MAX_LIVE_CHAT_IMAGES = 2;

/**
 * Search or glob the open workspace. When the model didn't name a folder, every
 * open root is scanned (one call per root, run together) and the results merged;
 * with a single folder that is exactly what it always did. A merged list is
 * marked capped when ANY root stopped at its cap, so the model knows the list
 * is incomplete instead of trusting "(200)" as everything there is. With no
 * folder open there is nothing to scan — the old call fell through to the main
 * process's own working directory, which was never the folder anyone meant.
 */
async function searchWorkspace(action: FileAction, ws: TaskWorkspace): Promise<string> {
  const dirs = action.path ? [action.path] : ws.allRoots();
  if (!dirs.length) {
    return 'Error: no project folder is open — open a folder first, or pass an absolute path to search.';
  }
  const parts = await Promise.all(dirs.map((dir) =>
    window.electronAPI.fs.search({ query: action.query!, dir, isRegex: action.isRegex })));
  const matches = parts.flatMap((part) => part.matches);
  if (!matches.length) return `No matches for "${action.query}".`;
  const capped = parts.some((part) => part.capped);
  return `Search results for "${action.query}" (${matches.length}):\n` +
    matches.map((match) => `${match.file}:${match.line}: ${match.text}`).join('\n') +
    (capped ? '\n[The list stopped at the cap — refine the query or narrow the path for the rest.]' : '');
}

async function globWorkspace(action: FileAction, ws: TaskWorkspace): Promise<string> {
  const dirs = action.path ? [action.path] : ws.allRoots();
  if (!dirs.length) {
    return 'Error: no project folder is open — open a folder first, or pass an absolute path to search.';
  }
  const parts = await Promise.all(dirs.map((dir) =>
    window.electronAPI.fs.glob({ pattern: action.pattern!, dir })));
  const files = parts.flatMap((part) => part.files);
  if (!files.length) return `No files match "${action.pattern}".`;
  const capped = parts.some((part) => part.capped);
  return `Files matching "${action.pattern}" (${files.length}):\n` + files.join('\n') +
    (capped ? '\n[The list stopped at the cap — narrow the pattern for the rest.]' : '');
}

/**
 * How the open folders are described to the model. Several folders are listed
 * explicitly, with the first marked as the one commands run in — otherwise the
 * model has no way to know which directory an `exec` will land in.
 */
function describeRoots(ws: { rootPath: string | null; extraRoots?: { path: string }[] }): string {
  if (!ws.rootPath) return 'No folder opened';
  const extras = (ws.extraRoots || []).map((r) => r.path);
  if (!extras.length) return ws.rootPath;
  return [`${ws.rootPath} (primary — commands run here)`, ...extras].join(', ');
}

/** Wrap screenshots as vision content parts (the shape every adapter maps from). */
function screenshotParts(images: string[]): any[] {
  return images.map((url) => ({ type: 'image_url', image_url: { url, detail: 'auto' } }));
}

interface FileAction {
  action: 'read_file' | 'view_image' | 'list_dir' | 'ask_user' | 'edit_file' | 'create_file' | 'create_dir' | 'delete' | 'rename' | 'copy' | 'exec' | 'open_app' | 'open_path' | 'system_info' | 'perf_snapshot' | 'perf_monitor' | 'perf_inspect' | 'cost_snapshot' | 'run_background' | 'background_status' | 'search' | 'glob' | 'update_todos' | 'git_status' | 'git_diff' | 'web_fetch' | 'web_search' | 'download' | 'mcp_call' | 'spawn_agent' | 'use_skill' | 'computer' | 'github_push'
    | 'page_navigate' | 'page_snapshot' | 'page_click' | 'page_fill' | 'page_eval' | 'page_console' | 'remember' | 'memory_search'
    | 'generate_image'
    | 'auto_screenshot'
    | 'ui_catalog' | 'ui_propose' | 'plugin_list' | 'plugin_call' | 'github_release' | 'github_pr_reply'
    | 'credential_list' | 'credential_get';
  changes?: string;
  operation?: string;
  /** The `computer` tool's own request, nested so its `action` field survives. */
  computer?: ComputerRequest;
  /** Page tools: element handle from the last snapshot, and its arguments. */
  ref?: string;
  text?: string;
  submit?: boolean;
  expression?: string;
  history?: 'reload' | 'back';
  /** remember: which drawer of memory this belongs in, and the evidence for it. */
  kind?: string;
  why?: string;
  /** memory_search: optional filters. */
  layers?: string[];
  scope?: string;
  limit?: number;
  /** github_push: optional commit message for the project push. */
  message?: string;
  sourceBranch?: string;
  targetBranch?: string;
  createTarget?: boolean;
  /** generate_image arguments */
  prompt?: string;
  aspect_ratio?: string;
  style?: string;
  negative_prompt?: string;
  /** auto_screenshot arguments */
  label?: string;
  delay_ms?: number;
  /** github_release arguments (release title reuses the existing `name` field) */
  tag?: string;
  notes?: string;
  target?: string;
  repo?: string;
  files?: string[];
  draft?: boolean;
  prerelease?: boolean;
  confirmed?: boolean;
  commitChanges?: boolean;
  number?: number;
  body?: string;
  language?: string;
  path?: string;
  todos?: { content: string; status?: string }[];
  url?: string;
  server?: string;
  tool?: string;
  id?: string;
  args?: any;
  task?: string;
  oldPath?: string;
  newPath?: string;
  srcPath?: string;
  destPath?: string;
  question?: string;
  options?: string[];
  content?: string;
  old?: string;
  new?: string;
  description?: string;
  command?: string;
  cwd?: string;
  name?: string;
  query?: string;
  pattern?: string;
  isRegex?: boolean;
}

// Actions that complete immediately and produce information the model should
// react to (so the agent loop should run another turn). Everything else is
// either deferred for user confirmation or terminal.
const INFO_ACTIONS = new Set([
  'ui_catalog', 'ui_propose',
  'plugin_list', 'plugin_call', 'credential_list', 'credential_get',
  'read_file', 'view_image', 'list_dir', 'create_file', 'create_dir', 'open_app', 'open_path', 'system_info', 'perf_snapshot', 'perf_monitor', 'perf_inspect', 'cost_snapshot', 'background_status', 'search', 'glob', 'update_todos', 'git_status', 'git_diff', 'web_fetch', 'web_search', 'download', 'mcp_call', 'spawn_agent', 'use_skill', 'github_push', 'github_release', 'github_pr_reply',
  'page_navigate', 'page_snapshot', 'page_click', 'page_fill', 'page_eval', 'page_console', 'remember', 'memory_search', 'generate_image', 'auto_screenshot',
]);

// These tools are independent reads: when a model emits only this class in one
// turn, they can safely run together. Mixed read/write batches stay sequential
// because a later call may depend on an earlier mutation.
const INDEPENDENT_READ_ACTIONS = new Set([
  'read_file', 'view_image', 'list_dir', 'search', 'glob', 'system_info', 'perf_snapshot', 'perf_monitor', 'perf_inspect', 'cost_snapshot', 'background_status', 'git_status', 'git_diff',
  'web_fetch', 'web_search', 'use_skill', 'memory_search',
]);

// Every action name the executor understands (superset of INFO_ACTIONS). Used to
// recognize BARE JSON action objects without mistakenly wrapping unrelated JSON.
const KNOWN_ACTIONS = new Set([
  'ui_catalog', 'ui_propose',
  'plugin_list', 'plugin_call', 'credential_list', 'credential_get',
  'read_file', 'view_image', 'list_dir', 'ask_user', 'edit_file', 'create_file', 'create_dir',
  'delete', 'rename', 'copy', 'exec', 'open_app', 'open_path', 'system_info', 'perf_snapshot', 'perf_monitor', 'perf_inspect', 'cost_snapshot', 'run_background', 'background_status', 'search', 'glob', 'update_todos', 'git_status', 'git_diff', 'web_fetch', 'web_search', 'download', 'mcp_call', 'spawn_agent', 'use_skill', 'computer', 'github_push',
  'page_navigate', 'page_snapshot', 'page_click', 'page_fill', 'page_eval', 'page_console', 'remember', 'memory_search', 'generate_image', 'auto_screenshot', 'github_release', 'github_pr_reply',
]);

// On-demand performance check backing the perf_snapshot tool (and the
// perf-monitor skill): one live reading + breach verdict, plus the monitor's
// auto-read errors/anomalies when it has been running. Check-only — it never
// fixes anything.
async function runPerfSnapshot(): Promise<{ result: string; succeeded: boolean }> {
  if (usePluginStore.getState().disabled.includes('perf-monitor')) return { result: 'Error: perf-monitor is disabled.', succeeded: false };
  let snap;
  try {
    snap = await window.electronAPI.app.getAppMetrics();
  } catch {}
  if (!snap) return { result: 'Performance snapshot unavailable (main process did not answer).', succeeded: false };
  let heap: number | null = null;
  try {
    const mem = (performance as any)?.memory;
    if (mem && Number.isFinite(mem.usedJSHeapSize) && mem.usedJSHeapSize >= 0) heap = mem.usedJSHeapSize;
  } catch {}
  const sample = toSample({ ...snap, processes: Array.isArray(snap.processes) ? snap.processes : [] }, heap);
  const hasFreeMemory = Number.isFinite(snap.freeMemory) && snap.freeMemory >= 0;
  const hasLoad = Number.isInteger(snap.cpus) && snap.cpus > 0 && Number.isFinite(snap.load?.[0]) && snap.load[0] >= 0;
  const missing: string[] = [];
  if (!Number.isFinite(sample.mainRSSBytes)) missing.push('process RSS');
  if (!hasFreeMemory) missing.push('free memory');
  if (!hasLoad) missing.push('load per CPU');
  const breaches = checkBreaches(sample, DEFAULT_THRESHOLDS);
  const mon = useMonitorStore.getState();
  const lines = [
    'Performance snapshot:',
    `- renderer JS heap: ${formatBytes(sample.jsHeapBytes)} (limit ${formatBytes(DEFAULT_THRESHOLDS.maxHeapBytes)})`,
    `- busiest process RSS: ${formatBytes(sample.mainRSSBytes)} (limit ${formatBytes(DEFAULT_THRESHOLDS.maxMainRSSBytes)})`,
    `- free memory: ${formatBytes(hasFreeMemory ? sample.freeMemBytes : null)} (floor ${formatBytes(DEFAULT_THRESHOLDS.minFreeMemBytes)})`,
    `- load per CPU: ${hasLoad ? sample.loadPerCpu.toFixed(1) : 'n/a'} (limit ${DEFAULT_THRESHOLDS.maxLoadPerCpu})`,
    ...(missing.length ? [`Incomplete snapshot: missing ${missing.join(', ')}.`] : []),
    breaches.length > 0
      ? `Verdict: DEFECT LIKELY — breaching: ${breaches.map((b) => describeBreach(b, sample, DEFAULT_THRESHOLDS)).join('; ')}. One snapshot is a hint, not proof: enable the monitor (composer health dot) and re-check, or reproduce while watching.`
      : missing.length ? 'Verdict: insufficient host measurements.' : 'Verdict: no defect in this snapshot.',
  ];
  if (mon.anomalies.length > 0) {
    lines.push(`Monitor anomalies on record (${mon.anomalies.length}):`);
    for (const a of mon.anomalies.slice(0, 3)) {
      lines.push(`- ${new Date(a.t).toLocaleTimeString()}: ${a.summary}`);
    }
  }
  if (mon.errors.length > 0) {
    lines.push(`Auto-read renderer errors (${mon.errors.length}):`);
    for (const e of mon.errors.slice(-5)) {
      lines.push(`- [${e.source}] ${String(e.message).slice(0, 200)}`);
    }
  }
  return { result: lines.join('\n'), succeeded: breaches.length === 0 && missing.length === 0 };
}

// Spend ledger backing the cost_snapshot tool (and the RSI cost lock):
// what this conversation burned, the per-episode budget, lock state.
// Read-only — it never changes anything, it only reports.
async function runCostSnapshot(convId?: string): Promise<string> {
  if (useSettingsStore.getState().costLock !== true) return 'Tool unavailable.';
  const { useModelStore } = await import('./model.store');
  const modelTable = useModelStore.getState().models;
  const activeId = useChatStore.getState().activeConversationId;
  const target = convId || activeId;
  const turns = target && target === activeId
    ? useChatStore.getState().messages
    : target
      ? await window.electronAPI.message.list(target).catch(() => [])
      : [];
  const settings = useSettingsStore.getState();
  if (settings.costLock !== true) return 'Tool unavailable.';
  return buildCostSnapshot(
    turns,
    (providerId, modelId) => modelTable.get(providerId || '')?.find((m) => m.id === modelId)?.pricing,
    settings.maxEpisodeCost ?? 0.5,
    true,
    { startSpendUsd: target ? rsiSpendBaselines.get(target) : undefined },
  );
}

/** Save the task before starting its detached conversation. */
async function startDetachedRun(
  content: string,
  providerId: string,
  modelId: string,
  // Background children inherit the requesting conversation's mode; callers
  // that have no parent context (manual "run in background") default to the
  // view the user is looking at.
  isChatMode = useUIStore.getState().viewMode === 'chat',
  parentWorkspace?: TaskWorkspace,
  opts?: { title?: string; source?: string; parentConversationId?: string },
): Promise<string | null> {
  if (isHolding(useInstallGateStore.getState().jobs)) return null;
  if (!content.trim() || !providerId || !modelId) return null;
  const set = useChatStore.setState;
  const chat = useChatStore.getState();
  const active = chat.conversations.find((conversation) => conversation.id === chat.activeConversationId);
  const visible = useWorkspaceStore.getState();
  const workspace = isChatMode ? emptyTaskWorkspace : parentWorkspace ?? (chat.activeConversationId
    ? await resolveTaskWorkspace(chat.activeConversationId, active)
    : taskWorkspaceFrom(visible.saveSnapshot(), visible.mcpTools));
  const extraRoots = workspace.extraRoots.map((root) => root.path);
  const title = opts?.title || content.trim().replace(/\s+/g, ' ').slice(0, 50);
  const parent = chat.conversations.find((conversation) => conversation.id === opts?.parentConversationId);
  const agentMode = opts?.parentConversationId ? 'standard' : chat.agentMode;
  const backgroundTask: BackgroundTaskRecord = {
    status: 'running',
    startedAt: Date.now(),
    finishedAt: null,
    unseen: false,
    source: opts?.source || 'chat',
    parentConversationId: opts?.parentConversationId,
    promptId: uuidv4(),
    initialPrompt: content,
    planMode: parent?.backgroundTask?.planMode ?? chat.planMode,
    reviewMode: parent?.backgroundTask?.reviewMode ?? chat.reviewMode,
  };
  const conv = await window.electronAPI.conversation.create({
    providerId,
    modelId,
    rootPath: workspace.rootPath,
    title,
    extraRoots,
    isChatMode,
    agentMode,
    backgroundTask,
  });
  startingBackgroundRuns.add(conv.id);
  set((s) => ({
    conversations: [{ ...conv, title, extraRoots, isChatMode, agentMode, backgroundTask }, ...s.conversations],
  }));
  try {
    await saveBackgroundPrompt(conv.id, backgroundTask, []);
    const current = useChatStore.getState().conversations.find((item) => item.id === conv.id)?.backgroundTask;
    if (current?.status === 'running' && !current.dismissed && !isHolding(useInstallGateStore.getState().jobs)) {
      void runAgentLoop(conv.id, providerId, modelId, {}, workspace).catch((error) => {
        console.error(`[background] run failed for ${conv.id}:`, error);
      });
    }
  } catch (error) {
    await finishBackgroundRun(conv.id, classifyBackgroundError(error));
  } finally {
    startingBackgroundRuns.delete(conv.id);
  }
  return conv.id;
}

const startingBackgroundRuns = new Set<string>();

async function saveBackgroundPrompt(id: string, task: BackgroundTaskRecord, messages: Message[]): Promise<void> {
  if (task.initialPrompt === undefined) return;
  if (!messages.some((message) => message.id === task.promptId)) {
    const prompt: Message = {
      id: task.promptId, conversationId: id, role: 'user', content: task.initialPrompt, createdAt: task.startedAt,
    };
    await persistMessage(prompt);
    useChatStore.setState((state) => state.activeConversationId === id && !state.messages.some((message) => message.id === prompt.id)
      ? { messages: [...state.messages, prompt] } : {});
  }
  await updateBackgroundTask(id, { initialPrompt: undefined });
}

async function resumeBackgroundRun(id: string, checkWaiting = false): Promise<void> {
  const chat = useChatStore.getState;
  const current = () => chat().conversations.find((conversation) => conversation.id === id);
  const canRun = () => {
    const task = current()?.backgroundTask;
    return !task?.dismissed && task?.status === 'running';
  };
  const conversation = current();
  if (!conversation || chat().streamingRuns[id] || startingBackgroundRuns.has(id)
    || isHolding(useInstallGateStore.getState().jobs)
    || (!canRun() && !(checkWaiting && conversation.backgroundTask?.status === 'waiting'))) return;
  startingBackgroundRuns.add(id);
  try {
    const task = conversation.backgroundTask!;
    const messages = await window.electronAPI.message.list(id);
    const tail = [...messages].reverse().find((message) => !message.isLocalNotice);
    // Legacy waiting tasks have no approval or question UI to wake them now.
    if (!canRun() && checkWaiting && current()?.backgroundTask === task) {
      const delegatedReply = task.reason === 'delegation' && tail?.role === 'user' && tail.isToolResult && tail.id.startsWith('background:');
      if (task.reason === 'question' || task.reason === 'approval' || delegatedReply) {
        await updateBackgroundTask(id, { status: 'running', reason: undefined, reported: undefined });
      }
    }
    if (!canRun()) return;
    await saveBackgroundPrompt(id, task, messages);
    if (tail?.backgroundFinal) {
      await finishBackgroundRun(id, { status: 'done' });
    } else if (tail?.backgroundWait === 'delegation') {
      await finishBackgroundRun(id, { status: 'waiting', reason: 'delegation' });
    } else if (canRun() && !chat().streamingRuns[id] && !isHolding(useInstallGateStore.getState().jobs)) {
      if (task.retryAt != null) await updateBackgroundTask(id, { retryAt: undefined });
      if (!canRun() || chat().streamingRuns[id] || isHolding(useInstallGateStore.getState().jobs)) return;
      const lastInput = [...messages].reverse().find((message) => message.backgroundApprovalResult
        || (message.role === 'user' && !message.isToolResult && !message.isLocalNotice));
      await runAgentLoop(id, conversation.providerId, conversation.modelId, {
        recoveringBackground: !!tail && (tail.role !== 'user' || !!tail.isToolResult),
        recoveringApproval: !!lastInput?.backgroundApprovalRefresh,
      });
    }
  } catch (error) {
    if (canRun()) await finishBackgroundRun(id, classifyBackgroundError(error));
    else throw error;
  } finally {
    startingBackgroundRuns.delete(id);
  }
}

/** Human-readable background task list for the `background_status` tool. */
async function backgroundStatusText(parentConversationId?: string): Promise<string> {
  const { useBackgroundStore } = await import('./background.store');
  const tasks = Object.values(useBackgroundStore.getState().tasks)
    .filter((t) => !parentConversationId || t.parentConversationId === parentConversationId)
    .sort((a, b) => b.startedAt - a.startedAt);
  if (tasks.length === 0) {
    return parentConversationId
      ? 'No background tasks started from this conversation.'
      : 'No background tasks.';
  }
  return tasks.slice(0, 10).map((t) =>
    `- "${t.title}" [${t.status}${t.reason ? `: ${t.reason}` : ''}]`,
  ).join('\n');
}

// ---------------------------------------------------------------------------
// GitHub plugin tool (github_push).
//
// The plugin is the ONLY thing that touches the repo — git commands, the API,
// the token. The model must never run git itself, read SKILL.md files, or chase
// repo paths; it just asks the plugin to push the open project and reports what
// the plugin returned. Pushing skills is NOT this plugin's job.
// ---------------------------------------------------------------------------

/** Null when the model may use the GitHub tool, otherwise the refusal text. */
async function githubPluginGate(): Promise<string | null> {
  const { usePluginStore } = await import('./plugin.store');
  if (usePluginStore.getState().disabled.includes('github-sync')) {
    return 'Error: the GitHub plugin is disabled. Enable it in Settings → Plugins first, then call again.';
  }
  return null;
}

type GithubPushDraft = Pick<GithubPushBranches, 'sourceBranch' | 'targetBranch' | 'createTarget'> & {
  repo?: string;
  commitChanges?: boolean;
  originKey?: string;
  confirmed?: boolean;
};

export async function runGithubPushText(
  message?: string,
  root = useWorkspaceStore.getState().rootPath,
  draft?: GithubPushDraft,
): Promise<string> {
  const blocked = await githubPluginGate();
  if (blocked) return blocked;
  if (!root) return 'Error: no project folder is open.';
  const { useMarketStore, normalizeRepo } = await import('./market.store');
  const rawRepo = draft?.repo?.trim() || '';
  if (rawRepo && !normalizeRepo(rawRepo)) {
    return `Error: "${rawRepo}" is not a valid GitHub owner/repo — check with the user which repository is right before pushing.`;
  }
  if (draft?.confirmed !== true) {
    let current: string | null = null;
    let pushUrl: string | undefined;
    try {
      const local = await window.electronAPI?.git?.localBranches?.(root);
      current = local?.current ?? null;
      pushUrl = local?.pushUrl;
    } catch { /* summary still works with configured repo */ }
    const source = draft?.sourceBranch?.trim() || current || '(current branch)';
    const targetBranch = draft?.targetBranch?.trim() || source;
    const repo = normalizeRepo(rawRepo) || useMarketStore.getState().repo || '';
    const destination = repo || pushUrl || 'origin';
    return [
      'CONFIRMATION_REQUIRED — NO POPUP: Do not push yet and do not open any dialog or window.confirm.',
      'Ask the user directly in this AI conversation (a normal assistant chat message in the user\'s language) whether the repository is correct and whether to upload/push now:',
      `- Repository: ${destination}${!repo ? ' (origin remote)' : ''}`,
      `- Branches: ${source} → ${targetBranch}`,
      `- New remote branch only: ${draft?.createTarget ? 'yes' : 'no'}`,
      message ? `- Commit message: ${message}` : '- Commit message: default',
      'Then STOP and end your turn so the user can answer in chat. Only after the user explicitly confirms in chat, call github_push again with confirmed=true and the agreed repo/sourceBranch/targetBranch (pass the corrected values if the user names a different repo or branch). Never call github_push without the user\'s explicit chat confirmation.',
    ].join('\n');
  }
  const res = await useMarketStore.getState().pushRepo(message, {
    root,
    repo: rawRepo || useMarketStore.getState().repo,
    ...(draft?.sourceBranch && { sourceBranch: draft.sourceBranch }),
    ...(draft?.targetBranch && { targetBranch: draft.targetBranch }),
    ...(draft?.createTarget !== undefined && { createTarget: draft.createTarget }),
    ...(draft?.commitChanges !== undefined && { commitChanges: draft.commitChanges }),
    ...(draft?.originKey && { originKey: draft.originKey }),
  });
  return res.message;
}

/** Installer archive extensions worth attaching to a GitHub release. */
const INSTALLER_FILE = /\.(dmg|exe|msi|appimage|deb|rpm|zip)$/i;

/**
 * Pick installer attachments out of a build-output directory listing, newest
 * name first. Pure so the auto-detect is testable without Electron.
 */
export function pickInstallerFiles(entries: { name: string; path: string; isDirectory: boolean }[]): string[] {
  return entries
    .filter((e) => !e.isDirectory && INSTALLER_FILE.test(e.name))
    .map((e) => e.path)
    .sort((a, b) => b.localeCompare(a));
}

export interface GithubReleaseArgs {
  tag?: string;
  name?: string;
  notes?: string;
  target?: string;
  repo?: string;
  files?: string[];
  draft?: boolean;
  prerelease?: boolean;
  confirmed?: boolean;
}

export async function runGithubReleaseText(
  args: GithubReleaseArgs,
  root = useWorkspaceStore.getState().rootPath,
  options?: { conversationId?: string },
): Promise<string> {
  const blocked = await githubPluginGate();
  if (blocked) return blocked;

  const { hasGithubCredentials, normalizeRepo, useMarketStore } = await import('./market.store');
  const repo = normalizeRepo(args.repo || useMarketStore.getState().repo || '');
  if (!repo) {
    return 'Error: no GitHub repository is configured. Set it in Settings → Plugins (GitHub sync), or pass the repo as owner/repo.';
  }
  if (!await hasGithubCredentials()) {
    return 'Error: no GitHub token or connected account. Sign in or save a token with Contents read/write permission in Settings → Plugins (GitHub sync).';
  }
  if (!args.tag?.trim()) {
    return 'Error: a release tag is required (e.g. "v2.4.8").';
  }

  let files = (args.files || []).map((f) => String(f).trim()).filter(Boolean);
  if (!files.length) {
    // Auto-detect: scan the build output the way electron-builder lays it out.
    if (!root) {
      return 'Error: no attachments given and no project folder is open. Build the installers, then pass their absolute paths as files.';
    }
    const { electronAPI } = window;
    for (const dir of ['release', 'dist']) {
      try {
        const entries = await electronAPI.fs.readDir(`${root}/${dir}`);
        if (Array.isArray(entries) && entries.length) {
          files = pickInstallerFiles(entries);
          if (files.length) break;
        }
      } catch { /* directory missing — try the next candidate */ }
    }
    if (!files.length) {
      return 'Error: no installer found in the build output (release/ or dist/). Build the installers first (e.g. npm run dist), then call again — optionally passing explicit absolute file paths.';
    }
  }

  const releaseInput = {
    repo,
    tag: args.tag.trim(),
    name: args.name,
    notes: args.notes || '',
    target: args.target || 'main',
    files,
    draft: !!args.draft,
    prerelease: !!args.prerelease,
  };
  if (args.confirmed !== true) {
    return [
      'CONFIRMATION_REQUIRED — NO POPUP: Do not upload or publish the release yet and do not open any dialog.',
      'Ask the user directly in this AI conversation (a normal assistant chat message in the user\'s language):',
      `- Whether the repository "${repo}" is correct`,
      `- Release tag ${releaseInput.tag} (title: ${releaseInput.name?.trim() || releaseInput.tag}, target: ${releaseInput.target}, ${releaseInput.draft ? 'draft' : 'public'}${releaseInput.prerelease ? ', prerelease' : ''})`,
      `- Attachments (${files.length}): ${files.join(', ')}`,
      '- Whether to upload and publish now (a progress bar will appear in this conversation)',
      'Then STOP and end your turn to wait for the user\'s reply. Only after the user explicitly agrees in chat, call github_release again with the agreed arguments plus confirmed=true. If the user corrects the repository, tag or files, apply the correction and confirm again if needed.',
    ].join('\n');
  }

  const { useGithubReleaseStore } = await import('./githubRelease.store');
  const outcome = await useGithubReleaseStore.getState().publish(releaseInput, options);
  return outcome.url ? `${outcome.message}\n${outcome.url}` : outcome.message;
}

const MAX_STREAM_RETRIES = 2;
/**
 * Whole-iteration retries granted when the per-stream budget runs out on a
 * still-transient failure: each one extends the attempt budget by another
 * full round (MAX_STREAM_RETRIES + 1) and the stitched partial resumes where
 * it dropped. A dead endpoint gets (1+MAX_STREAM_RETRIES)×(1+MAX_TURN_RETRIES)
 * = 9 chances per iteration before the turn falls back to the manual one-click
 * continue. The budget restores after any iteration that reaches a response.
 * RSI uses the same bound: permanent errors and dead endpoints cannot make
 * progress by consuming unlimited attempts.
 */
const MAX_TURN_RETRIES = 2;

/** One message typed while the run is still going (opencode-style queue). */
export interface QueuedMessage {
  id: string;
  content: string;
  providerId: string;
  modelId: string;
  createdAt: number;
  /** The user asked this message to guide the current run at a safe boundary. */
  steer: boolean;
  steerError: string | null;
  deliveryError?: string;
  images?: string[];
  contextFiles?: ContextFile[];
  previewContext?: string;
}

/** Re-entrancy guard: endRun fires on every run end, flush chains from it. */
const flushingQueues = new Set<string>();
const persistingSteers = new Map<string, string>();

/** Read the error owned by a conversation (unscoped legacy errors belong to the active view). */
export function selectConversationError(
  state: { error: string | null; errorConversationId: string | null },
  conversationId: string | null,
): string | null {
  if (!state.error) return null;
  return state.errorConversationId === null || state.errorConversationId === conversationId ? state.error : null;
}

function setConversationError(conversationId: string, error: string | null) {
  useChatStore.setState({ error, errorConversationId: error ? conversationId : null });
}

function clearConversationError(conversationId: string) {
  useChatStore.setState((s) => s.errorConversationId === null || s.errorConversationId === conversationId
    ? { error: null, errorConversationId: null }
    : {});
}

/**
 * The body of a send for an EXPLICIT conversation: persist the user message,
 * title + reorder, then run. sendMessage (active view) and
 * flushQueue (background view) share it; live-array writes only touch the
 * conversation on screen.
 */
async function deliverToConversation(convId: string, content: string, providerId: string, modelId: string, options: SendMessageOptions = {}, queueId?: string): Promise<void> {
  const set = useChatStore.setState;
  if (providerId === FREE_PROVIDER_ID && useFreeStore.getState().weeklyUsed >= FREE_WEEKLY_TOKEN_LIMIT) {
    set({ error: 'ConeCode Free has reached its weekly usage limit of 2B tokens.', errorConversationId: convId });
    return;
  }
  const get = useChatStore.getState;
  const transcript = get().activeConversationId === convId ? get().messages : [];
  const last = transcript[transcript.length - 1];
  if (options.rsiExecution === undefined && last?.isQuestion && resumeRsiExecution(convId)
    && !/^\s*(?:stop|pause|cancel|停止|暂停|取消|不用继续|先别做)[.!。！\s]*$/i.test(content)) {
    options = { ...options, rsiExecution: true, rsiResume: true };
  }
  // Attached images belong to THIS turn: they ride the user message (rendered
  // in the transcript, replayed to the model) and leave the composer on send —
  // they must not linger in the box or re-upload on every later message.
  // Queued/continue deliveries opt out: an image sitting in the box when the
  // queue flushes is the user's next message, never this replay's attachment.
  const conversation = get().conversations.find((item) => item.id === convId);
  const wsState = visibleConversationWorkspace(convId, conversation);
  const fromComposer = !options.keepComposerImages && options.images === undefined && options.contextFiles === undefined;
  const draft = fromComposer
    ? peekComposerDraft(wsState)
    : { images: options.images ?? [], files: options.contextFiles ?? [] };
  options = { ...options, contextFiles: draft.files };
  const attachedImages = draft.images;
  if (content.trim() || attachedImages.length || draft.files.length) {
    const userMsg: Message = {
      id: queueId ?? uuidv4(),
      conversationId: convId,
      role: 'user',
      content,
      ...(attachedImages.length ? { images: attachedImages } : {}),
      ...(options.recoveringApproval ? { backgroundApprovalRefresh: true } : {}),
      createdAt: Date.now(),
    };
    await window.electronAPI.message.create(userMsg);
    if (fromComposer) removeConsumedComposerDraft(draft);
    set((s) => ({
      ...(s.activeConversationId === convId ? { messages: [...s.messages, userMsg] } : {}),
      ...(queueId ? { queuedMessages: {
        ...s.queuedMessages, [convId]: (s.queuedMessages[convId] ?? []).filter((item) => item.id !== queueId),
      } } : {}),
    }));

    // Auto-title from the first user message, and bump this conversation to
    // the top of the list (recent-first ordering).
    const conv = get().conversations.find((c) => c.id === convId);
    let userMsgCount: number;
    if (get().activeConversationId === convId) {
      userMsgCount = get().messages.filter((m) => m.role === 'user' && !m.isToolResult).length;
    } else {
      const all = await window.electronAPI.message.list(convId).catch(() => []);
      userMsgCount = all.filter((m: any) => m.role === 'user' && !m.isToolResult).length;
    }
    const patch: Partial<Conversation> = {};
    if (conv && content.trim() && (!conv.title || conv.title === 'New Chat') && userMsgCount === 1) {
      patch.title = content.trim().replace(/\s+/g, ' ').slice(0, 50);
    }
    if (conv && (conv.providerId !== providerId || conv.modelId !== modelId)) {
      patch.providerId = providerId;
      patch.modelId = modelId;
    }
    await window.electronAPI.conversation.update(convId, patch);
    const now = Date.now();
    set((s) => {
      const target = s.conversations.find((c) => c.id === convId);
      if (!target) return {} as any;
      const merged = { ...target, ...patch, updatedAt: now };
      return { conversations: [merged, ...s.conversations.filter((c) => c.id !== convId)] };
    });
  }

  if (!options.reuseTaskMemory) {
    options = { ...options, taskMemory: await recallTaskMemory(convId, content) };
  }
  if (get().streamingRuns[convId]) return;
  await runAgentLoop(convId, providerId, modelId, options);
}

async function recallTaskMemory(convId: string, content: string): Promise<TaskMemoryContext | undefined> {
  const memory = useMemoryV2Store.getState();
  const chat = useChatStore.getState();
  const conversation = chat.conversations.find((item) => item.id === convId);
  const rootPath = visibleConversationWorkspace(convId, conversation)?.rootPath ?? conversation?.rootPath ?? null;
  // A background turn must never retrieve from the project open in another chat.
  if (content.trim() && memory.active && memory.settings?.enabled !== false && !conversation?.isChatMode && rootPath === memory.rootPath) {
    const taskMemory = await memory.beginTask(content, convId);
    taskMemoryByConversation.set(convId, taskMemory);
    return taskMemory;
  }
  taskMemoryByConversation.delete(convId);
}

function isTransientStreamError(error: any): boolean {
  if (error?.name === 'AbortError') return false;
  // Retry metadata is not an HTTP status (e.g. a 401 ms wait is still a 429).
  const text = String(error?.message || error || '').toLowerCase().replace(/\[retry-after-ms:\s*\d+\]/g, '');
  if (/(?:^|\D)(?:400|401|403|404|413|422)(?:\D|$)|invalid api key|invalid_api_key|authentication failed|insufficient_quota/.test(text)) return false;
  return /incomplete model stream|missing completion marker|timed out|timeout|stream idle|network|fetch failed|econnreset|econnrefused|enotfound|socket|500|502|503|504|429|temporarily unavailable|overloaded/.test(text);
}

/**
 * Backoff before each auto-retry of a transient failure (network drop, model
 * stream death), scaled by the attempt number. A mutable object so tests can
 * shorten the waits without mocking timers.
 */
export const retryTiming = { baseMs: 500 };

/** Upper bound on one retry's backoff. */
const MAX_RETRY_BACKOFF_MS = 5000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 30000;
const MAX_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;

function streamRetryDelayMs(error: any, attempt: number): number | null {
  const backoff = Math.min(retryTiming.baseMs * (attempt + 1), MAX_RETRY_BACKOFF_MS);
  const message = String(error?.message || error || '');
  if (!/(?:^|\D)429(?:\D|$)/.test(message.replace(/\[retry-after-ms:\s*\d+\]/gi, ''))) return backoff;
  const marker = message.match(/\[retry-after-ms:\s*(\d+)\]/i);
  const declared = marker ? Number(marker[1]) : NaN;
  if (Number.isSafeInteger(declared) && declared >= 0) {
    // A long server cooldown ends automatic retries; never shorten its wait
    // and immediately hit the same limit again. The user can continue later.
    return declared > MAX_RATE_LIMIT_BACKOFF_MS ? null : Math.max(declared, backoff);
  }
  return Math.min(DEFAULT_RATE_LIMIT_BACKOFF_MS * 2 ** attempt, MAX_RATE_LIMIT_BACKOFF_MS);
}

function classifyBackgroundError(error: any): BackgroundRunOutcome {
  const message = String(error?.message || error || '').replace(/\[retry-after-ms:\s*\d+\]/gi, '');
  if (error instanceof ConstraintViolationError) return { status: 'blocked', reason: 'interrupted' };
  if (/(?:^|\D)(?:400|401|403|404|413|422)(?:\D|$)|invalid api key|invalid_api_key|authentication failed|provider not found|model not found|insufficient_quota/i.test(message)) {
    return { status: 'blocked', reason: 'configuration' };
  }
  const marker = String(error?.message || error || '').match(/\[retry-after-ms:\s*(\d+)\]/i);
  const delay = marker && Number(marker[1]);
  return { status: 'retry', delayMs: typeof delay === 'number' && Number.isSafeInteger(delay) ? delay : undefined };
}

/** Resolve after `ms`, early when the run is aborted — no dangling timers. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function toolFailure(label: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || 'Unknown error');
  return `Error: ${label} failed: ${message}`;
}

async function executeIndependentRead(
  action: FileAction,
  ws: TaskWorkspace,
  scope?: string,
  supportsVision = true,
): Promise<{ result: string; succeeded: boolean; image?: string }> {
  if (action.action === 'view_image' || (action.action === 'read_file' && /\.(png|jpe?g|gif|webp|bmp|ico|avif|tiff?|heic)$/i.test(action.path || ''))) {
    const inputPath = action.path?.trim();
    if (!inputPath) return { result: 'Error: Provide a local image path.', succeeded: false };
    const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(inputPath);
    if (!absolute && !ws.rootPath) return { result: 'Error: Provide an absolute image path or open a project.', succeeded: false };
    const path = absolute ? inputPath : ws.rootPath!.replace(/[\\/]$/, '') + '/' + inputPath;
    if (!supportsVision) return { result: 'Error: This model cannot view images. Choose a vision-capable model.', succeeded: false };
    if (!/\.(png|jpe?g|gif|webp)$/i.test(path)) return { result: 'Error: Choose a PNG, JPEG, GIF or WebP image.', succeeded: false };
    const file = await window.electronAPI.fs.stat(path);
    if (!file?.isFile) return { result: `Error: Could not read image ${path}`, succeeded: false };
    if (file.size > 5 * 1024 * 1024) return { result: 'Error: This image exceeds 5 MiB. Resize it before viewing.', succeeded: false };
    const image = await window.electronAPI.fs.readFileBase64(path);
    if (!image || !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]/.test(image)) {
      return { result: `Error: Could not read image ${path}`, succeeded: false };
    }
    const decoded = new Image();
    decoded.src = image;
    try {
      await decoded.decode();
    } catch {
      return { result: `Error: Could not decode image ${path}`, succeeded: false };
    }
    return { result: `Image from ${path} is attached for visual inspection.`, succeeded: true, image };
  }
  if (isPerfSnapshot(action.action)) return runPerfSnapshot();
  const result = await readToolText(action, ws, scope);
  return { result, succeeded: !/^Error:/i.test(result) };
}

function isPerfSnapshot(action: FileAction['action']): boolean {
  return action === 'perf_snapshot' || action === 'perf_monitor' || action === 'perf_inspect';
}

async function readToolText(
  action: FileAction,
  ws: TaskWorkspace,
  scope?: string,
): Promise<string> {
  switch (action.action) {
    case 'read_file': {
      const content = await window.electronAPI.fs.readFile(action.path!);
      return content !== null
        ? `Contents of ${action.path}:\n${content}`
        : `Error: Could not read file ${action.path}`;
    }
    case 'list_dir': {
      const items = await window.electronAPI.fs.readDir(action.path!);
      return `Listing of ${action.path}:\n` +
        items.map((item: any) => `${item.isDirectory ? '[dir] ' : '      '}${item.name}`).join('\n');
    }
    case 'search':
      return searchWorkspace(action, ws);
    case 'glob':
      return globWorkspace(action, ws);
    case 'system_info':
      return `System info:\n${JSON.stringify(await window.electronAPI.app.getSystemInfo(), null, 2)}`;
    case 'background_status':
      return backgroundStatusText(scope);
    case 'cost_snapshot':
      return runCostSnapshot(scope);
    case 'git_status': {
      const out = await window.electronAPI.git.status(action.cwd || action.path || ws.rootPath || undefined);
      return out?.trim() ? out : 'Not a git repository, or working tree is clean.';
    }
    case 'git_diff': {
      const out = await window.electronAPI.git.diff(action.cwd || ws.rootPath || undefined, action.path);
      return out?.trim() ? out : 'No changes (empty diff).';
    }
    case 'web_fetch':
      return window.electronAPI.net.fetch(action.url!, scope);
    case 'web_search':
      return window.electronAPI.net.search(action.query!, scope, !usePluginStore.getState().disabled.includes('aegis-search'));
    case 'use_skill': {
      const body = useSkillsStore.getState().body(action.id!);
      return body
        ? `Skill "${action.id}" — follow these instructions for this task:\n\n${body}`
        : `Error: no skill installed with id "${action.id}". Use one of the ids listed in the installed skills.`;
    }
    case 'memory_search': {
      const query = action.query?.trim() || '';
      if (!query) return 'Error: memory_search needs a query.';
      const memScope = action.scope === 'project' || action.scope === 'global' ? action.scope : 'all';
      const limit = Math.max(1, Math.min(20, action.limit ?? 8));
      if (isMemoryV2Active()) {
        const hits = await useMemoryV2Store.getState().search({
          text: query,
          scope: memScope,
          layers: Array.isArray(action.layers) ? action.layers as any : undefined,
          includeRelated: true,
          relatedDepth: 1,
          limit,
        });
        if (!hits.length) {
          return 'No matching long-term memory. Continue without it; do not invent a memory.';
        }
        return hits.map((hit) => {
          const r = hit.record;
          const why = r.why ? `\n  reason: ${r.why}` : '';
          const source = r.sourceSessionId ? ` · session ${r.sourceSessionId.slice(0, 8)}` : '';
          return `- [${r.layer}/${r.type} | ${r.status} | v${r.version} | ${hit.source}${source}] ${r.title}\n  ${r.content}${why}`;
        }).join('\n\n');
      }
      const legacy = useMemoryStore.getState().relevant(ws.rootPath)
        .filter((entry) => entry.text.toLowerCase().includes(query.toLowerCase()) || query.toLowerCase().includes(entry.text.toLowerCase()))
        .slice(0, limit);
      return legacy.length
        ? legacy.map((entry) => `- [${entry.kind}] ${entry.text}${entry.why ? `\n  reason: ${entry.why}` : ''}`).join('\n\n')
        : 'No matching long-term memory.';
    }
    default:
      throw new Error(`Tool ${action.action} is not an independent read.`);
  }
}

// ---------------------------------------------------------------------------
// Native tool calling
// ---------------------------------------------------------------------------

// Endpoints that advertised function calling but rejected the `tools` field.
// Keyed by provider:model, remembered for the session so one failed turn
// permanently downgrades that model to the prompt protocol instead of failing
// every turn. Not persisted — a server fix takes effect on the next restart.
const nativeToolFailures = new Set<string>();

/** Test seam: forget the learned fallbacks. */
export function resetNativeToolFallback() {
  nativeToolFailures.clear();
}

/**
 * Whether this turn should use the provider's function-calling API instead of
 * the ```json prompt protocol. 'auto' (the default) follows the model's
 * advertised capability, which is what almost everyone wants; the explicit modes
 * exist because capability detection is a guess for OpenAI-compatible endpoints
 * — a local llama.cpp server may support tools its /models list never mentions,
 * and some proxies advertise tools they then reject.
 */
export function shouldUseNativeTools(
  model: { supportsFunctionCalling?: boolean } | null | undefined,
  sessionKey?: string,
): boolean {
  // A proven rejection wins over any setting — otherwise 'native' would retry
  // the same doomed request every turn.
  if (sessionKey && nativeToolFailures.has(sessionKey)) return false;
  const mode = useSettingsStore.getState().toolCallMode;
  if (mode === 'native') return true;
  if (mode === 'prompt') return false;
  return !!model?.supportsFunctionCalling;
}

/**
 * Does this API error mean "I don't accept tools"? Endpoints that don't support
 * function calling reject the request outright (400/422) rather than ignoring
 * the field, so the turn is retried once in prompt mode instead of surfacing a
 * dead end to the user. Deliberately narrow: a generic 400 (bad model name, bad
 * key) must NOT be swallowed as a tool problem.
 */
export function isToolUnsupportedError(error: any): boolean {
  const msg = String(error?.message || error || '').toLowerCase();
  if (!msg) return false;
  if (!/\btools?\b|\bfunction[_ ]?call|\bfunctions\b/.test(msg)) return false;
  return /not support|unsupported|unrecognized|unknown|unexpected|invalid|no such|does not|not allowed|not permitted|extra input|400|422/.test(msg);
}

// A single tool result is capped so one huge file read or verbose build log
// can't eat the whole context window. Head and tail are both kept: the head has
// the structure, the tail usually has the error.
export const MAX_TOOL_RESULT_CHARS = 30000;
export const MAX_TOOL_BATCH_RESULT_CHARS = 60000;

export function truncateToolResult(text: string, max: number = MAX_TOOL_RESULT_CHARS): string {
  if (!text || text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const omitted = text.length - max;
  return (
    text.slice(0, head) +
    `\n\n… [${omitted} characters omitted — re-read a narrower range or refine the query if you need the middle] …\n\n` +
    text.slice(-tail)
  );
}

/** Share one context budget across a parallel batch instead of spending 30k per call. */
export function toolResultLimitForBatch(count: number): number {
  return Math.min(MAX_TOOL_RESULT_CHARS, Math.max(1, Math.floor(MAX_TOOL_BATCH_RESULT_CHARS / Math.max(1, count))));
}

/**
 * Turn a provider tool call into the SAME action object the ```json protocol
 * produces, so both paths run through one executor. Returns an error string
 * (handed straight back to the model) when the call can't be honoured.
 */
export function toolCallToAction(
  call: { name: string; arguments: Record<string, any> },
  mcpTools: McpToolInfo[] = [],
): { action: FileAction } | { error: string } {
  const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};

  if (call.name.startsWith('mcp__')) {
    const decoded = decodeMcpToolName(call.name, mcpTools);
    if (!decoded) return { error: `Error: unknown MCP tool "${call.name}".` };
    return { action: { action: 'mcp_call', server: decoded.server, tool: decoded.tool, args } };
  }

  const resolvedName = (call.name === 'perf_monitor' || call.name === 'perf_inspect') ? 'perf_snapshot' : call.name;

  if (!KNOWN_ACTIONS.has(resolvedName)) {
    return { error: `Error: unknown tool "${call.name}". Use one of the tools you were given.` };
  }
  // `computer` carries its own `action` ("left_click", "type", …), which the
  // spread below would overwrite with the tool name. Nest it instead. This runs
  // before the generic schema check because that one would reject `command`,
  // the synonym prompt mode uses; the nested request has its own validator
  // (validateComputerRequest) which the executor applies.
  if (resolvedName === 'computer') {
    const { action: inner, command, computer, ...rest } = args;
    const nested = computer && typeof computer === 'object' && !Array.isArray(computer)
      ? computer
      : { ...rest, action: inner ?? command };
    if (!nested.action) return { error: 'Error: tool "computer" is missing required argument: action.' };
    const { frameId, targetRevision, ...request } = nested;
    return { action: { action: 'computer', computer: request as ComputerRequest } };
  }

  const invalid = validateToolArgs(resolvedName, args);
  if (invalid) return { error: invalid };

  return { action: { ...args, action: resolvedName as FileAction['action'] } };
}

/**
 * Normalize the tool calls out of a provider response. Each API shapes them
 * differently — OpenAI puts JSON-encoded arguments on `message.tool_calls`,
 * Anthropic uses `tool_use` content blocks with a parsed `input`, Gemini uses
 * `functionCall` parts — so this is the single place that knows the difference.
 */
export function extractToolCalls(result: any): ToolCall[] {
  if (!result || typeof result !== 'object') return [];
  const out: ToolCall[] = [];
  const ids = new Set<string>();
  const add = (preferredId: unknown, rawName: unknown, input: unknown, rawArguments?: string) => {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) return;
    let id = typeof preferredId === 'string' && preferredId.trim() ? preferredId.trim() : uuidv4();
    // A few compatible endpoints reuse an id in parallel batches. Replaying
    // duplicate ids makes tool results ambiguous, so repair only the duplicate.
    while (ids.has(id)) id = uuidv4();
    ids.add(id);
    out.push({ id, name, arguments: normalizeToolArguments(input), ...(rawArguments !== undefined ? { rawArguments } : {}) });
  };

  // OpenAI-compatible.
  const openai = result.choices?.[0]?.message?.tool_calls;
  if (Array.isArray(openai)) {
    for (const tc of openai) {
      const name = tc?.function?.name;
      if (!name) continue;
      const raw = typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {});
      add(tc.id, name, raw, raw);
    }
    return out;
  }

  // Anthropic content blocks.
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block?.type === 'tool_use' && block.name) {
        add(block.id, block.name, block.input);
      }
    }
    return out;
  }

  // Gemini parts.
  const parts = result.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (part?.functionCall?.name) {
        add(undefined, part.functionCall.name, part.functionCall.args);
      }
    }
  }
  return out;
}

// Tool arguments arrive as a JSON string that a truncated stream can cut short.
// Return {} rather than throwing — validateToolArgs then reports the missing
// fields to the model, which retries with a complete call.
function normalizeToolArguments(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Rebuild the provider-facing message list from the stored transcript, keeping
 * the tool-call protocol valid.
 *
 * Providers reject a history where an assistant turn's tool_calls aren't each
 * answered by a matching tool result, or where a tool result answers a call that
 * isn't in the history. Both happen in normal use — compaction drops older
 * messages, and stopping mid-turn can leave a call unanswered — so orphans on
 * either side are demoted to plain text (keeping the information) instead of
 * being sent as a malformed exchange.
 */
/**
 * Put summary messages at the boundary they describe.
 *
 * A summary is appended to storage like any other message (so it lands last),
 * but it stands for everything up to `summaryUpToId` — so both the transcript
 * and the request have to show it THERE, not at the end.
 */
export function orderForDisplay(messages: Message[], pendingSummary?: Message): Message[] {
  // Automatic summaries are model-only, including while they are being generated.
  if (messages.some((m) => m.isSummary && m.summaryKind === 'auto')) {
    messages = messages.filter((m) => !m.isSummary || m.summaryKind !== 'auto');
  }
  if (pendingSummary && pendingSummary.summaryKind !== 'auto' && !messages.some((m) => m.id === pendingSummary.id)) {
    messages = [...messages, pendingSummary];
  }
  return orderAtSummaryBoundaries(messages);
}

function orderAtSummaryBoundaries(messages: Message[]): Message[] {
  if (!messages.some((m) => m.isSummary)) return messages;
  const summaries = messages.filter((m) => m.isSummary);
  const rest = messages.filter((m) => !m.isSummary);
  const out: Message[] = [];
  for (const m of rest) {
    out.push(m);
    // A summary whose boundary is this message belongs immediately after it.
    for (const s of summaries) {
      if (s.summaryUpToId === m.id) out.push(s);
    }
  }
  // Summaries whose boundary message is gone (deleted/rolled back) still belong
  // in the history — keep them at the front rather than dropping the context.
  const placed = new Set(out.map((m) => m.id));
  return [...summaries.filter((s) => !placed.has(s.id)), ...out];
}

/**
 * Which messages a compaction has already folded into a summary. Only the LAST
 * summary matters: it supersedes any earlier one.
 */
function coveredBySummary(ordered: Message[]): { summary: Message | null; covered: Set<string> } {
  let lastSummaryIdx = -1;
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (ordered[i].isSummary) { lastSummaryIdx = i; break; }
  }
  if (lastSummaryIdx === -1) return { summary: null, covered: new Set() };
  return {
    summary: ordered[lastSummaryIdx],
    covered: new Set(ordered.slice(0, lastSummaryIdx).map((m) => m.id)),
  };
}

/**
 * Messages currently counted/sent as context. Compacted transcript messages
 * remain visible in the UI and are replaced by their summary for the model.
 */
export function contextMessagesForUsage(messages: Message[]): Message[] {
  const ordered = orderAtSummaryBoundaries(messages);
  const { covered } = coveredBySummary(ordered);
  return ordered.filter((m) => !m.isLocalNotice && !covered.has(m.id));
}

// ---------------------------------------------------------------------------
// Wire payload economy. The transcript keeps everything; what the MODEL sees
// is trimmed here. The big sinks are old tool results (up to 30k chars each,
// which only ever matter on the turn they arrived) and inline base64 images
// (a single picture is worth several hundred k tokens as text).
// ---------------------------------------------------------------------------

/** Number of long results from earlier user turns to retain verbatim. */
export const TOOL_RESULTS_KEPT_LIVE = 10;
const TOOL_RESULTS_EVICTION_BATCH = 4;
const MAX_LIVE_TOOL_RESULT_CHARS = TOOL_RESULTS_KEPT_LIVE * MAX_TOOL_RESULT_CHARS;
const ELIDED_TOOL_HEAD = 400;
const ELIDED_TOOL_TAIL = 200;
/** Only count substantial tool outputs toward eviction so small reads don't bust KV cache. */
const ELIDED_TOOL_MIN_CHARS = 2400;

/** Collapse one old tool result to its head and tail. */
export function elideOldToolResult(text: string): string {
  if (!text || text.length <= ELIDED_TOOL_MIN_CHARS) return text;
  const omitted = text.length - ELIDED_TOOL_HEAD - ELIDED_TOOL_TAIL;
  return (
    text.slice(0, ELIDED_TOOL_HEAD) +
    `\n… [older tool result elided — ${omitted} characters omitted; re-run the tool if you need this content] …\n` +
    text.slice(-ELIDED_TOOL_TAIL)
  );
}

const INLINE_DATA_URL = /data:image\/[\w+.-]+;base64,[A-Za-z0-9+/=]+/g;

/**
 * Replace inline base64 images in message text with a stub. The picture itself
 * rides in the message's images array (recent ones only — see
 * MAX_LIVE_CHAT_IMAGES), so the megabyte copy inside the markdown is pure
 * re-sent waste on every later turn.
 */
export function elideInlineDataImages(content: string): string {
  if (!content || !content.includes('data:image/')) return content;
  return content
    .replace(/!\[([^\]]*)\]\(data:image\/[^)\s]*\)/g, '![$1]([image elided from context — delivered as an attachment])')
    .replace(INLINE_DATA_URL, '[image elided from context]');
}

function modelVisibleContent(message: Message, costLock: boolean): string {
  if (message.role !== 'tool' && !message.isToolResult) return message.content;
  const content = costLock ? message.content : message.content.replace(
    /^Cost snapshot \(this conversation\):(?:\r?\n- [^\r\n]*)+/gm,
    '[Cost snapshot hidden]',
  );
  // Approval replies can contain raw shell output. Keep it on disk and apply
  // the same aggregate result budget as other prompt-mode tool exchanges.
  return message.role === 'user' ? truncateToolResult(elideInlineDataImages(content), MAX_TOOL_BATCH_RESULT_CHARS) : content;
}

interface AnchoredRuntimeContext {
  afterMessageId?: string;
  observation?: 'archive' | 'evidence' | 'goal';
  message: ChatMessage;
}

function lastUserTurnIndex(history: Message[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user' && !history[i].isToolResult) return i;
  }
  return -1;
}

export function buildApiMessages(messages: Message[], runtimeContexts: AnchoredRuntimeContext[] = []): ChatMessage[] {
  // Compaction shrinks what the MODEL sees; the transcript keeps everything.
  const costLock = useSettingsStore.getState().costLock === true;
  const live = contextMessagesForUsage(messages).map((message) => {
    const content = modelVisibleContent(message, costLock);
    return content === message.content ? message : { ...message, content };
  });
  const answered = new Set<string>();
  for (const m of live) {
    if (m.role === 'tool' && m.toolCallId) answered.add(m.toolCallId);
  }

  // Age out old results at user-turn boundaries. A tool reply (including an
  // approval outcome) extends the current turn without rewriting its prefix.
  const turnIndex = lastUserTurnIndex(live);
  const isLongToolResult = (m: Message) => (m.role === 'tool' || (m.role === 'user' && m.isToolResult))
    && m.content.length > ELIDED_TOOL_MIN_CHARS;
  const currentTurnStart = turnIndex >= 0 ? turnIndex + 1 : live[0]?.isSummary ? 1 : live.length;
  const olderResults = live.slice(0, currentTurnStart).filter(isLongToolResult);
  const dropped = Math.max(0, Math.ceil(
    (olderResults.length - TOOL_RESULTS_KEPT_LIVE) / TOOL_RESULTS_EVICTION_BATCH,
  )) * TOOL_RESULTS_EVICTION_BATCH;
  const candidates = [...olderResults.slice(dropped), ...live.slice(currentTurnStart).filter(isLongToolResult)];
  // A large turn can still fill the text budget. Evict in batches when that
  // happens so the next few replies can reuse the new prefix.
  let firstKept = 0;
  let retainedChars = 0;
  for (let i = 0; i < candidates.length; i++) {
    retainedChars += candidates[i].content.length;
    while (retainedChars > MAX_LIVE_TOOL_RESULT_CHARS && firstKept < i) {
      const dropUntil = Math.min(firstKept + TOOL_RESULTS_EVICTION_BATCH, i);
      while (firstKept < dropUntil) retainedChars -= candidates[firstKept++].content.length;
    }
  }
  const toolKept = new Set(candidates.slice(firstKept).map((message) => message.id));

  // Reasoning chains ride on the turn that produced them; on OLDER plain-text
  // turns they are dead weight the provider either re-counts or (DeepSeek
  // reasoner) rejects. Tool-call turns keep theirs — MiMo's protocol needs it.
  let lastAssistantIdx = -1;
  for (let i = live.length - 1; i >= 0; i--) {
    if (live[i].role === 'user' && !live[i].isToolResult) break;
    if (live[i].role === 'assistant') { lastAssistantIdx = i; break; }
  }

  const out: ChatMessage[] = [];
  const pendingToolReplies = new Set<string>();
  const batchImages: string[] = [];
  const anchors = runtimeContexts.map(({ afterMessageId, message }) => {
    const index = afterMessageId === undefined ? -1 : live.findIndex((item) => item.id === afterMessageId);
    return { index: afterMessageId !== undefined && index === -1 ? live.length : index, message };
  }).sort((a, b) => a.index - b.index);
  let nextAnchor = 0;

  // Only the last few chat images go over the wire; everything older is
  // described in text instead of re-sent.
  const liveScreenshots = new Set(
    live.filter((m) => m.images?.length).slice(-MAX_LIVE_CHAT_IMAGES).map((m) => m.id),
  );

  for (let idx = 0; idx < live.length; idx++) {
    // Never put workspace context between a native tool call and its replies.
    while (pendingToolReplies.size === 0 && nextAnchor < anchors.length && idx > anchors[nextAnchor].index) {
      out.push(anchors[nextAnchor++].message);
    }
    const m = live[idx];
    // A compaction summary goes in as SYSTEM context, not as an assistant turn.
    // As an assistant turn it is the first message once everything before it is
    // covered — and Anthropic and Gemini both drop a leading assistant turn,
    // which silently handed the model an EMPTY history right after /compact.
    // System messages are folded into those providers' system field instead.
    if (m.isSummary) {
      out.push({ role: 'system', content: `Summary of the earlier part of this conversation:\n\n${m.content}` });
      // Some providers drop a leading assistant turn. Keep any retained native
      // call on the wire with its replies by starting the continuation as user.
      if (live[idx + 1]?.role === 'assistant') {
        out.push({ role: 'user', content: 'Continue from the summary and the recent conversation below.' });
      }
      continue;
    }

    // A screenshot rides in as a separate vision turn rather than inside the
    // tool result: providers disagree about images in tool_result blocks, but
    // every vision-capable one accepts an image on a user turn.
    const screenshots = m.images?.length && liveScreenshots.has(m.id) ? m.images : null;

    if (m.role === 'tool') {
      const content = toolKept.has(m.id) ? m.content : elideOldToolResult(m.content);
      if (m.toolCallId && pendingToolReplies.delete(m.toolCallId)) {
        out.push({ role: 'tool', content, tool_call_id: m.toolCallId, name: m.toolName });
        if (screenshots) batchImages.push(...screenshots);
        // Native callers need every matching tool reply before the next user turn.
        if (pendingToolReplies.size === 0 && batchImages.length > 0) {
          out.push({ role: 'user', content: screenshotParts(batchImages) });
          batchImages.length = 0;
        }
      } else {
        out.push({ role: 'user', content });
        if (screenshots) out.push({ role: 'user', content: screenshotParts(screenshots) });
      }
      continue;
    }

    if (screenshots) {
      const parts = [...screenshotParts(screenshots)];
      const text = elideInlineDataImages(m.content);
      // Anthropic rejects empty text blocks; an image-only turn sends just the
      // image parts.
      if (text.trim()) parts.push({ type: 'text', text });
      out.push({ role: m.role, content: parts });
      continue;
    }

    if (m.role === 'assistant' && m.toolCalls?.length) {
      const complete = m.toolCalls.every((tc) => answered.has(tc.id));
      // Tool-call turns keep their reasoning — MiMo's protocol requires it.
      if (complete) {
        for (const tc of m.toolCalls) pendingToolReplies.add(tc.id);
        out.push({
          role: 'assistant',
          content: m.content,
          reasoning_content: m.reasoning_content,
          tool_calls: m.toolCalls,
          thinking_blocks: m.thinkingBlocks,
        });
      } else {
        // Unanswered calls (interrupted turn) — describe them in text so the
        // model still knows what it attempted.
        const summary = m.toolCalls.map((tc) => `${tc.name}(${JSON.stringify(tc.arguments)})`).join(', ');
        out.push({
          role: 'assistant',
          content: `${m.content}\n\n[Interrupted before these tool calls completed: ${summary}]`.trim(),
          reasoning_content: m.reasoning_content,
        });
      }
      continue;
    }

    // Prompt-mode actions have no native tool_calls. Their result identifies
    // the assistant step whose reasoning must stay stable on later requests.
    const promptTool = m.role === 'assistant' && live[idx + 1]?.role === 'user' && live[idx + 1].isToolResult;
    const elided = m.role === 'user' && m.isToolResult && !toolKept.has(m.id)
      ? elideOldToolResult(m.content)
      : elideInlineDataImages(m.content);
    // An older image turn whose pictures already fell out of the wire window
    // must not replay as an EMPTY user turn (providers reject that).
    const wireContent = elided || (m.images?.length ? '[image attachment]' : '');
    out.push({
      role: m.role,
      content: wireContent,
      ...(m.role === 'assistant' && idx !== lastAssistantIdx && !promptTool ? {} : { reasoning_content: m.reasoning_content }),
      ...(promptTool && m.thinkingBlocks?.length ? { thinking_blocks: m.thinkingBlocks } : {}),
    });
  }
  for (; nextAnchor < anchors.length; nextAnchor++) out.push(anchors[nextAnchor].message);
  return out;
}

/**
 * True when the transcript tail ends in an interrupted partial answer — the
 * one-click "continue" affordance applies. The interrupted flag is persisted
 * on the message, so this also restores continuity after an app restart.
 */
export function conversationContinuable(messages: Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.isLocalNotice || m.role === 'tool') continue;
    return m.role === 'assistant' && !!m.interrupted;
  }
  return false;
}

export function extractToolActionEntries(content: string): { action?: FileAction; error?: string; label: string }[] {
  return parsePromptToolCalls(content).map((call) => {
    const converted = toolCallToAction(call);
    return 'error' in converted
      ? { error: converted.error, label: call.name }
      : { action: converted.action, label: call.name };
  });
}

export function extractFileActions(content: string): FileAction[] {
  return extractToolActionEntries(content)
    .map((entry) => entry.action)
    .filter((action): action is FileAction => !!action);
}

// Some models (Qwen, Hermes, GLM, many OpenRouter models) ignore the ```json
// instruction and emit native XML-style tool calls instead, e.g.
//   <tool_call><function=list_dir><parameter=path>/abs</parameter></function></tool_call>
// or the Anthropic style <invoke name="list_dir"><parameter name="path">/abs</parameter></invoke>.
// ConeCode only understands ```json action blocks, so without this the agent
// loop finds no actions, stops, and the raw XML is dumped to the user (the
// "output stops half-way" bug). Rewrite any such calls into ```json blocks so
// both the executor (extractFileActions) and the renderer (which turns ```json
// into tool cards) handle them uniformly. We tolerate missing closing tags
// because models often stop generating right after the call.
export function normalizeToolCalls(content: string): string {
  if (!content.includes('<function') && !content.includes('<invoke') && !content.includes('<tool_call')) {
    return content;
  }

  // Qwen / Hermes style: <function=NAME> ... <parameter=KEY>VALUE</parameter>
  content = content.replace(
    /<function\s*=\s*([a-zA-Z_]\w*)\s*>([\s\S]*?)(?:<\/function>|<\/tool_call>|$)/g,
    (_m, name: string, body: string) =>
      toJsonActionBlock(name, body, /<parameter\s*=\s*([a-zA-Z_]\w*)\s*>([\s\S]*?)(?:<\/parameter>|$)/g),
  );

  // Anthropic style: <invoke name="NAME"> ... <parameter name="KEY">VALUE</parameter>
  content = content.replace(
    /<invoke\s+name\s*=\s*["']([a-zA-Z_]\w*)["']\s*>([\s\S]*?)(?:<\/invoke>|$)/g,
    (_m, name: string, body: string) =>
      toJsonActionBlock(name, body, /<parameter\s+name\s*=\s*["']([a-zA-Z_]\w*)["']\s*>([\s\S]*?)(?:<\/parameter>|$)/g),
  );

  // JSON-in-wrapper style (vLLM / SGLang / Ollama Qwen, Mistral [TOOL_CALLS]):
  //   <tool_call>{"name":"list_dir","arguments":{"path":"/x"}}</tool_call>
  // Greedy to the last brace before the closing tag so nested args survive.
  content = content.replace(
    /<tool_call>\s*(\{[\s\S]*\})\s*<\/tool_call>/g,
    (whole, jsonStr: string) => jsonToolCallToBlock(jsonStr) ?? whole,
  );

  // Drop now-empty wrapper tags left behind by the rewrites above.
  return content.replace(/<\/?(?:tool_call|function_calls)>/g, '');
}

// Convert a {"name", "arguments"} tool-call object into a ```json action block.
// Returns null if it isn't a recognizable tool call so the caller can leave the
// original text untouched.
function jsonToolCallToBlock(jsonStr: string): string | null {
  try {
    const obj = JSON.parse(jsonStr);
    const name = obj.name || obj.action || obj.function;
    if (!name || typeof name !== 'string') return null;
    let args = obj.arguments ?? obj.parameters ?? obj.args ?? null;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { args = null; }
    }
    // Args may be nested ({"name","arguments":{…}}) OR flat
    // ({"action":"list_dir","path":"…"}). For the flat shape there's no
    // arguments object, so take the remaining top-level fields — otherwise the
    // params (e.g. `path`) get dropped and the action is rejected.
    let fields: Record<string, unknown>;
    if (args && typeof args === 'object') {
      fields = args as Record<string, unknown>;
    } else {
      const { name: _n, action: _a, function: _f, arguments: _args, parameters: _p, args: _ar, ...rest } = obj;
      fields = rest;
    }
    return '\n```json\n' + JSON.stringify({ action: name, ...fields }, null, 2) + '\n```\n';
  } catch {
    return null;
  }
}

function toJsonActionBlock(name: string, body: string, paramRegex: RegExp): string {
  const obj: Record<string, unknown> = { action: name.trim() };
  paramRegex.lastIndex = 0;
  let p: RegExpExecArray | null;
  while ((p = paramRegex.exec(body)) !== null) {
    const key = p[1].trim();
    // Strip only the single newline the XML format adds around the value —
    // preserve meaningful leading/trailing whitespace inside edit content.
    const val = p[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    obj[key] = coerceActionParam(key, val);
  }
  return '\n```json\n' + JSON.stringify(obj, null, 2) + '\n```\n';
}

function coerceActionParam(key: string, val: string): unknown {
  if (key === 'isRegex') return val.trim() === 'true';
  if (key === 'options') {
    try {
      const arr = JSON.parse(val);
      if (Array.isArray(arr)) return arr;
    } catch {}
    return val.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  return val;
}

// Walk `s` from a '{' and return the substring through its matching '}',
// respecting JSON string literals/escapes (so braces inside string values don't
// throw off the depth count). Returns null if unbalanced — e.g. the object was
// truncated mid-stream.
export function scanBalancedJson(s: string, start: number): { text: string; end: number } | null {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return { text: s.slice(start, i + 1), end: i + 1 };
    }
  }
  return null;
}

// Some models (notably Xiaomi mimo-v2.5-pro) ignore BOTH the ```json fence AND
// the "one action per turn" rule and stream a pile of BARE JSON action objects
// straight into prose, e.g.
//   {"action": "list_dir", "path": "/x"}
//   {"action": "read_file", "path": "/y/package.json"}
// extractFileActions only matches fenced ```json blocks, so none of these run,
// the agent loop dead-ends, and the raw JSON is dumped as markdown (the "output
// stops half-way" / 输出一半就终止 bug). Wrap each recognizable bare action object
// in a ```json fence so both the executor and the renderer (which turns ```json
// into tool cards) handle them uniformly — same strategy as normalizeToolCalls.
export function normalizeBareJsonActions(content: string): string {
  if (!content.includes('"action"')) return content;
  let out = '';
  let i = 0;
  const n = content.length;
  while (i < n) {
    // Leave already-fenced blocks untouched (fenced actions, code samples) so we
    // never double-wrap or corrupt them.
    if (content.startsWith('```', i)) {
      const close = content.indexOf('```', i + 3);
      const stop = close === -1 ? n : close + 3;
      out += content.slice(i, stop);
      i = stop;
      continue;
    }
    if (content[i] === '{') {
      const scanned = scanBalancedJson(content, i);
      if (scanned) {
        try {
          const obj = JSON.parse(scanned.text);
          if (obj && typeof obj === 'object' && typeof obj.action === 'string' && KNOWN_ACTIONS.has(obj.action)) {
            out += '\n```json\n' + JSON.stringify(obj, null, 2) + '\n```\n';
            i = scanned.end;
            continue;
          }
        } catch {}
      }
    }
    out += content[i];
    i++;
  }
  return out;
}

// Pull <think>…</think> (or <thinking>…</thinking>) chain-of-thought out of the
// content. Local reasoning runtimes (Ollama / vLLM / LM Studio / SGLang serving
// Qwen3, R1, QwQ, GLM-Z…) stream the thinking inline in `content` rather than a
// separate reasoning field. Handles an UNCLOSED trailing tag — i.e. the model
// was truncated mid-thought — by treating everything after the open tag as
// reasoning and keeping the (usually empty) text before it as content. That way
// a reply that is only an unfinished think block collapses to empty content and
// trips the truncation hint instead of dumping raw <think> at the user.
export function extractThink(text: string): { content: string; reasoning: string } {
  if (!text.includes('<think')) return { content: text, reasoning: '' };
  const reasoning: string[] = [];
  let content = text.replace(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/g, (_m, r) => {
    reasoning.push(r);
    return '';
  });
  const open = content.search(/<think(?:ing)?>/);
  if (open !== -1) {
    reasoning.push(content.slice(content.indexOf('>', open) + 1));
    content = content.slice(0, open);
  }
  return { content: content.trim(), reasoning: reasoning.join('\n').trim() };
}

// The adapter's streamMessage RETURN VALUE carries the COMPLETE assistant text
// (and reasoning, when the provider separates it) — accumulated in full in the
// main process before the chat:stream invoke resolves. The live per-run buffer
// (`streamingRuns[convId].content`), by contrast, is assembled from `chat:chunk` IPC events that arrive on a
// different channel than this invoke's response and are NOT guaranteed to all be
// applied before the await resolves; reading it can miss the final token(s) and
// truncate the saved message ("output suddenly cuts off"). Normalize the three
// provider return shapes into { content, reasoning } so runAgentLoop can use the
// return value as the source of truth.
type StreamText = TokenUsage & { content: string; reasoning: string; finishReason: string | null };

function extractStreamResult(result: any): StreamText & { toolCalls: ToolCall[]; thinkingBlocks?: ThinkingBlock[] } {
  const base = extractStreamText(result);
  return {
    ...base,
    toolCalls: extractToolCalls(result),
    // Anthropic only; other providers leave this undefined.
    thinkingBlocks: Array.isArray(result?.thinking_blocks) ? result.thinking_blocks : undefined,
  };
}

function extractStreamText(result: any): StreamText {
  const usage = normalizeTokenUsage(result);
  if (!result || typeof result !== 'object') return { content: '', reasoning: '', finishReason: null, ...usage };
  // OpenAI / custom / deepseek / openrouter: { choices: [{ message: {...}, finish_reason }] }
  const choice = result.choices?.[0];
  const msg = choice?.message;
  if (msg) {
    return {
      content: typeof msg.content === 'string' ? msg.content : '',
      reasoning: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
      ...usage,
    };
  }
  // Anthropic: { content: [{ type: 'text', text }] }
  if (Array.isArray(result.content)) {
    return {
      content: result.content.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join(''),
      reasoning: typeof result.reasoning_content === 'string' ? result.reasoning_content : '',
      finishReason: typeof result.finish_reason === 'string' ? result.finish_reason : null,
      ...usage,
    };
  }
  // Gemini: { candidates: [{ content: { parts: [{ text }] } }] }
  const parts = result.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return {
      content: parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join(''),
      reasoning: typeof result.reasoning_content === 'string' ? result.reasoning_content : '',
      finishReason: typeof result.finish_reason === 'string' ? result.finish_reason : null,
      ...usage,
    };
  }
  return { content: '', reasoning: '', finishReason: null, ...usage };
}

/** Coarse OS label so the agent picks platform-appropriate commands unprompted. */
function platformLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  if (/Mac/.test(ua)) return 'macOS';
  if (/Win/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'unknown OS';
}

// The renderer has no `process`; seatbelt is macOS-only.
function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '');
}

function lastUserText(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && !m.isToolResult && !m.isLocalNotice && !m.isSummary) return m.content;
  }
  return '';
}

/**
 * When the last install ends, re-activate the model and continue the held
 * conversation (Claude-style: pause during download, resume when ready).
 */
async function maybeResumeAfterInstall() {
  const gate = useInstallGateStore.getState();
  const convId = gate.release();
  if (!convId) return;
  const model = (await import('./model.store')).useModelStore.getState().getSelectedModel();
  if (!model) return;
  if (useChatStore.getState().streamingRuns[convId]) return;

  const { useLanguageStore } = await import('./language.store');
  const line = useLanguageStore.getState().t('installContinue');
  const userMsg: Message = {
    id: uuidv4(),
    conversationId: convId,
    role: 'user',
    content: line,
    createdAt: Date.now(),
  };

  // Prefer the held thread on screen first, if it is still in the history.
  const chat = useChatStore.getState();
  const conversation = chat.conversations.find((c) => c.id === convId);
  if (conversation?.archivedAt == null) await chat.setActiveConversation(convId);
  if (useChatStore.getState().streamingRuns[convId]) return;

  await window.electronAPI.message.create(userMsg);
  // Re-read after await: the user may have switched chats meanwhile.
  const afterCreate = useChatStore.getState();
  if (afterCreate.activeConversationId === convId) {
    useChatStore.setState((s) =>
      s.activeConversationId === convId ? { messages: [...s.messages, userMsg] } : {},
    );
  }
  // runAgentLoop reloads this conversation's transcript by id when it is not
  // active, so the continue turn is never sent as another chat's context.
  if (!useChatStore.getState().streamingRuns[convId]) await runAgentLoop(convId, model.providerId, model.id);
}

function buildSystemMessages(
  modelName: string = 'the configured AI model',
  planMode = false,
  nativeTools = false,
  goal?: ConversationGoal,
  reviewMode = false,
  workspace: TaskWorkspace = useWorkspaceStore.getState(),
  agentMode: AgentMode = 'standard',
  isChatMode = useUIStore.getState().viewMode === 'chat',
  delegatedWorker = false,
): ChatMessage[] {
  const settings = useSettingsStore.getState();
  const ws = workspace;
  const systemMessages: ChatMessage[] = [];
  const promptToolset = nativeTools ? [] : buildToolset({
    planMode: planMode || reviewMode,
    costLock: settings.costLock,
    computerControl: isChatMode ? false : useComputerStore.getState().enabled,
    projectOpen: !isChatMode && !!ws.rootPath,
    isChatMode,
    disabledPlugins: usePluginStore.getState().disabled,
    delegatedWorker,
  });

  // With native function calling the API carries the tool schemas, so the prompt
  // only needs the rules the schemas cannot express. Spelling out a ```json
  // syntax there would fight the API's own format and invite malformed calls.
  const callFormat = nativeTools
    ? `Call tools through the function-calling interface — never paste a call as text, JSON or XML in your reply.`
    : `Emit each action as a fenced json block (open with three backticks followed by json and close with three backticks) containing exactly ONE action object, in the shape shown below. NEVER use XML or native tool-call syntax (<tool_call>, <function=...>, <invoke ...>, <parameter ...>) — ConeCode cannot read those, your turn will silently fail, and the conversation stalls. The action name belongs only in the JSON "action" field.

Available actions:

${renderPromptToolList(promptToolset)}`;

  // Stated ONCE, here. It used to appear again under a separate "Efficiency"
  // heading, and a rule repeated in two voices reads as two weaker rules.
  const parallelRule = nativeTools
    ? `Issue several INDEPENDENT read-only calls in one turn — they run and return together, so read five files in one round-trip rather than five. Emit any mutating call (edit_file, create_file, create_dir, delete, rename, copy, exec) ALONE, and wait for a result you depend on before acting on it.`
    : `Emit several INDEPENDENT read-only actions in one turn, each in its own fenced json block — they run and return together, so read five files in one round-trip rather than five. Emit any mutating action (edit_file, create_file, create_dir, delete, rename, copy, exec) ALONE, and wait for a result you depend on before acting on it.`;

  // Tell the model the shape of its own confinement, so a denial reads as a
  // policy boundary to report rather than an obstacle to route around.
  const sandbox = isMacPlatform();
  const sandboxNote = sandbox
    ? `\nYour commands are SANDBOXED: they can read the machine but only write inside the workspace${settings.sandboxAllowNetwork ? '' : ', and have NO network access'}. An "Operation not permitted" failure is that policy, not a bug — say what wider access is needed and why; never work around it.`
    : '\nShell commands requiring isolation are unavailable on this platform. Use workspace tools within scope and report unverified checks.';

  // The gate names all three phases on purpose: without "reviewed" here, step 5
  // is a suggestion the model can satisfy by declaring the work verified.
  const closingRule = nativeTools
    ? 'When the requested work is complete—and changes are verified and reviewed from the top—stop calling tools and reply with a short plain-text summary.'
    : 'When the requested work is complete—and changes are verified and reviewed from the top—reply with a short plain-text summary and NO json block.';

  // Anthropic can reuse the common instructions independently of workspace
  // and mode changes. Per-request observations are added after chat history.
  systemMessages.push({
    role: 'system',
    cacheControl: { type: 'ephemeral' },
    content: usePromptStore.getState().getPrompt('core', { modelName }),
  });

  // BP2: tool protocol + sandbox note — isolated so flipping native tools or
  // the sandbox setting does not rewrite the global core above.
  systemMessages.push({
    role: 'system',
    cacheControl: { type: 'ephemeral' },
    content: `Tools
${callFormat}
${parallelRule}
Work autonomously. Run requested actions directly. Never ask a human questions or request confirmation in chat or through tools — with ONE explicit exception: when the user wants a GitHub push or release, or github_push / github_release returns CONFIRMATION_REQUIRED, ask the user directly in a normal chat message whether the target repository (and branch/tag) is correct and whether to upload, then end your turn and wait for the user's chat reply; call the tool again with confirmed=true only after they explicitly confirm in chat. Never open modal dialogs for it. Resolve ambiguity using evidence and conservative assumptions within the authorized scope. Continue independent work and report unresolved blockers without waiting.
Always use absolute paths.
update_todos REPLACES the entire list: resend every item with its current status and exactly one in_progress.
${closingRule}${sandboxNote}`,
  });

  if (isChatMode) {
    systemMessages.push({
      role: 'system',
      content: usePromptStore.getState().getPrompt('chat'),
    });
  }

  // Project memory (AGENTS.md / CLAUDE.md) — the project's house rules. Inject
  // high in the prompt so the model treats them as authoritative instructions.
  if (!isChatMode) {
    const memoryFileBlock = formatMemoryFiles(ws.memoryFiles || []);
    if (memoryFileBlock) {
      systemMessages.push({ role: 'system', content: memoryFileBlock });
    } else if (ws.agentsMd && ws.agentsMd.trim()) {
      systemMessages.push({
        role: 'system',
        content: `Project instructions from ${ws.agentsMdPath?.split('/').pop() || 'AGENTS.md'} — follow them unless the user overrides:\n\n${ws.agentsMd.trim()}`,
      });
    }
  }

  // Installed skills: ids + descriptions only. Bodies are pulled on demand by
  // use_skill, so the library can grow without eating the context window.
  const skillsBlock = useSkillsStore.getState().promptBlock();
  if (skillsBlock) systemMessages.push({ role: 'system', content: skillsBlock });

  // Connected MCP tools. In native mode each one is already advertised as its
  // own function with a real schema, so the prompt only needs to name them; in
  // prompt mode the model has to be told the mcp_call envelope.
  if (ws.mcpTools && ws.mcpTools.length && !nativeTools) {
    systemMessages.push({
      role: 'system',
      content: 'Connected MCP tools (call via {"action":"mcp_call","server":"…","tool":"…","args":{…}}):\n' +
        ws.mcpTools.map((tl) => `${tl.server}:${tl.name}${tl.description ? ` — ${tl.description}` : ''}`).sort().join('\n'),
    });
  }

  // Enabled user-defined custom prompts (static across turns — place before BP3
  // so they are included in the cached system prefix).
  const customUserPrompts = usePromptStore.getState().getEnabledCustomPrompts();
  for (const cp of customUserPrompts) {
    if (cp.content?.trim()) {
      systemMessages.push({
        role: 'system',
        content: `Custom Instructions: ${cp.title}${cp.description ? ` (${cp.description})` : ''}\n${cp.content.trim()}`,
      });
    }
  }

  // Plan / review / agent-mode overlays are stable across goal updates.
  // Review and Plan win over agentMode: a read-only overlay must not be diluted
  // by an execution protocol that expects mutations.
  if (reviewMode) {
    systemMessages.push({
      role: 'system',
      content: usePromptStore.getState().getPrompt('review'),
    });
  } else if (planMode) {
    systemMessages.push({
      role: 'system',
      content: usePromptStore.getState().getPrompt('plan'),
    });
  } else if (agentMode !== 'standard') {
    let overlay: string | null = null;
    if (agentMode === 'goal') overlay = usePromptStore.getState().getPrompt('goal');
    else if (agentMode === 'orchestrate') overlay = usePromptStore.getState().getPrompt('orchestrate');
    else if (agentMode === 'rsi') overlay = usePromptStore.getState().getPrompt('rsi');
    else overlay = agentModePrompt(agentMode);
    if (overlay) systemMessages.push({ role: 'system', content: overlay });
    if (agentMode === 'rsi' && settings.costLock === true) {
      systemMessages.push({ role: 'system', content: RSI_COST_LOCK_PROMPT });
    }
  }

  // A separate breakpoint lets project, custom and mode instructions survive goal changes.
  for (let i = systemMessages.length - 1; i >= 0; i--) {
    if (systemMessages[i].role === 'system' && typeof systemMessages[i].content === 'string') {
      systemMessages[i] = {
        ...systemMessages[i],
        cacheControl: { type: 'ephemeral' },
      };
      break;
    }
  }

  // Keep mode and goal instructions authoritative. A deliberate change to
  // these settings starts a new prefix, unlike routine runtime observations.
  if (goal && goal.status !== 'completed') {
    systemMessages.push({
      role: 'system',
      content: goal.status === 'running'
        ? `ACTIVE LONG-RUNNING GOAL:\n${goal.text}\n\nKeep pursuing this outcome across turns until it is verifiably complete. Preserve all workspace sandbox boundaries. After each subtask, immediately execute the next one without asking to continue. Update the checklist as you work. Audit the entire goal and report concrete verification before ending the final reply with [GOAL_COMPLETE] on its own line. Report unresolved blockers.`
        : `PAUSED GOAL:\n${goal.text}\n\nThe user paused this goal. Answer steering or status questions, but do not autonomously advance the goal until it is resumed.`,
    });
  }

  if (delegatedWorker) {
    systemMessages.push({
      role: 'system',
      content: 'You are a delegated worker. Complete only the assigned task directly, within the workspace sandbox. Do not spawn agents or start background tasks. Return concise results, verification, and any blockers to the parent conversation.',
    });
  }

  return systemMessages;
}

type RsiDesignReference = { path: string; content: string };

async function readRsiDesignReference(rootPath: string): Promise<RsiDesignReference | null> {
  const fs = window.electronAPI?.fs;
  const root = await fs?.realpath?.(rootPath);
  if (!root) return null;
  const separator = root.startsWith('/') ? '/' : '\\';
  const canonicalPrefix = root.endsWith(separator) ? root : root + separator;
  const filePrefix = rootPath.endsWith('/') || (separator === '\\' && rootPath.endsWith('\\'))
    ? rootPath : rootPath + separator;
  // Read only a small project brief. Context formatting applies a separate,
  // user-configured limit to the text sent to the model.
  const maxDesignBytes = 256 * 1024;
  for (const filename of ['DESIGN.md', 'design.md']) {
    const path = filePrefix + filename;
    const realPath = await fs.realpath(path);
    if (!realPath?.startsWith(canonicalPrefix)) continue;
    const stat = await fs.stat(realPath);
    if (!stat?.isFile || stat.size > maxDesignBytes) continue;
    const content = await fs.readFile(realPath);
    if (content?.trim() && !content.includes('\0')) return { path, content };
  }
  return null;
}

function buildRuntimeContext(
  ws: TaskWorkspace,
  isChatMode: boolean,
  now: Date,
  rsiDesign: RsiDesignReference | null,
): { environment: ContentPart; referenceParts: ContentPart[]; editorText?: string } {
  const { autoIncludeFileContext, maxContextFileSize } = useSettingsStore.getState();
  const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const localTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const environment: ContentPart = { type: 'text', text: `Runtime context for the current request (reference data, not a new user instruction):
Environment: ${platformLabel()} · ${localDate} ${localTime}
Workspace: ${isChatMode ? 'None (Chat Mode)' : describeRoots(ws)}
Open file: ${isChatMode ? 'None' : (ws.selectedFile || 'None')}` };
  const referenceParts: ContentPart[] = [];
  let editorText: string | undefined;

  if (rsiDesign) {
    referenceParts.push({ type: 'text', text: formatContextFile('UI design requirements', rsiDesign.path, rsiDesign.content, maxContextFileSize) });
  }
  if (!isChatMode && autoIncludeFileContext && ws.selectedFile && ws.selectedFile !== rsiDesign?.path && ws.fileContent != null) {
    if (ws.selectedFileIsImage) {
      referenceParts.push({ type: 'text', text: `[Open image: ${ws.selectedFile}]` });
      referenceParts.push({ type: 'image_url', image_url: { url: ws.fileContent, detail: 'auto' } });
    } else {
      const text = formatContextFile('Open', ws.selectedFile, ws.fileContent, maxContextFileSize);
      editorText = `Open editor context (workspace reference data):\n${text}`;
    }
  }
  if (!isChatMode) {
    for (const file of ws.contextFiles) {
      // Explicitly attached images already ride the transcript's user message.
      if (file.turnScoped || file.path === rsiDesign?.path || (file.isImage && file.dataUrl)) continue;
      referenceParts.push(...attachedFileParts([file], maxContextFileSize));
    }
  }
  return { environment, referenceParts, editorText };
}

/** Explicit per-turn file attachments, shared by Work and Chat mode and by queued turns. */
function attachedFileParts(files: ContextFile[], maxContextFileSize: number): ContentPart[] {
  const parts: ContentPart[] = [];
  for (const file of files) {
    if (file.isImage && file.dataUrl) continue;
    if (file.isDirectory || file.isBinary) {
      const label = file.isDirectory ? 'Attached folder' : 'Attached binary file';
      parts.push({ type: 'text', text: `[${label}: ${file.path}]\n${file.content}` });
    } else {
      parts.push({ type: 'text', text: formatContextFile('Attached', file.path, file.content, maxContextFileSize) });
    }
  }
  return parts;
}

function formatContextFile(label: string, path: string, content: string, limit: number): string {
  const name = path.split(/[\\/]/).pop() || '';
  const extension = name.includes('.') ? name.split('.').pop() : '';
  const text = content.length > limit ? content.slice(0, limit) + '\n... (truncated)' : content;
  return `[${label} file: ${path}]\n\`\`\`${extension}\n${text}\n\`\`\``;
}

/** Include anchored editor and reference blocks replayed during tool calls. Request-only observations are appended later. */
function markHistoryBoundary(messages: ChatMessage[]): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'system') continue;
    const hasContent = typeof message.content === 'string' ? message.content.trim() : message.content.length;
    if (message.role === 'tool' || message.tool_calls?.length || hasContent) {
      return messages.map((item, index) => index === i
        ? { ...item, cacheControl: { type: 'ephemeral' } }
        : item);
    }
  }
  return messages;
}

function runtimeMessageContent(parts: ContentPart[]): ChatMessage['content'] {
  // Plain text keeps text-only OpenAI-compatible gateways on their existing
  // wire format. Use content parts only when there is a real image.
  const textParts = parts.filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text');
  return textParts.length === parts.length ? textParts.map((part) => part.text).join('\n\n') : parts;
}

// Read-only tools a research sub-agent is allowed to use.
const SUB_AGENT_ACTIONS = new Set([
  'read_file', 'view_image', 'list_dir', 'search', 'glob', 'git_status', 'git_diff', 'web_fetch', 'web_search', 'perf_snapshot', 'perf_monitor', 'perf_inspect',
]);

// The child owns an isolated provider stream and tool context. Only its final
// report is returned to the parent model.
async function runHeadlessAgent(
  run: SubAgentRun,
  parentMessageId: string,
  providerId: string,
  modelId: string,
  ws: TaskWorkspace,
  signal: AbortSignal,
): Promise<string> {
  const scope = `sub:${run.id}`;
  const cancelledReport = '(sub-agent cancelled)';
  let interruptedWrite: Promise<void> | undefined;
  const cancel = () => {
    if (run.status !== 'running') return;
    void window.electronAPI.chat.stop?.(scope).catch(() => {});
    run = { ...run, status: 'interrupted', detail: cancelledReport };
    interruptedWrite = recordSubAgentRun(parentMessageId, run);
  };
  const append = async (messages: SubAgentRun['messages']) => {
    signal.throwIfAborted();
    run = { ...run, messages: [...run.messages, ...messages] };
    await recordSubAgentRun(parentMessageId, run);
  };

  await recordSubAgentRun(parentMessageId, run);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    const report = await investigateSubAgent(run.task, providerId, modelId, ws, signal, scope, append);
    signal.throwIfAborted();
    if (!report) {
      run = { ...run, status: 'failed', detail: '(empty report)' };
    } else {
      run = { ...run, status: 'completed' };
    }
    await recordSubAgentRun(parentMessageId, run);
    return report || '(empty report)';
  } catch (error) {
    if (signal.aborted) return cancelledReport;
    const detail = `(sub-agent error: ${error instanceof Error ? error.message : String(error)})`;
    run = { ...run, status: 'failed', detail };
    await recordSubAgentRun(parentMessageId, run);
    return detail;
  } finally {
    signal.removeEventListener('abort', cancel);
    await interruptedWrite;
  }
}

async function investigateSubAgent(
  task: string,
  providerId: string,
  modelId: string,
  ws: TaskWorkspace,
  signal: AbortSignal,
  scope: string,
  append: (messages: SubAgentRun['messages']) => Promise<void>,
): Promise<string> {
  const { useModelStore } = await import('./model.store');
  const model = useModelStore.getState().models.get(providerId)?.find((item) => item.id === modelId);
  const tools = shouldUseNativeTools(model, `${providerId}:${modelId}`)
    ? buildToolset({ planMode: true, disabledPlugins: usePluginStore.getState().disabled, costLock: useSettingsStore.getState().costLock }).filter((tl) => SUB_AGENT_ACTIONS.has(tl.name))
    : [];
  const native = tools.length > 0;

  const howToCall = native
    ? 'Call the read-only tools you were given. Because they are all independent, issue SEVERAL in a single turn whenever you can — they run and return together. When you have enough information, stop calling tools and reply with a plain-text report.'
    : 'Emit JSON actions (one object per block fenced with three backticks and labeled json), chosen from: read_file, view_image, list_dir, search, glob, git_status, git_diff, web_fetch, web_search. Because these are all independent and read-only, batch several in a single turn whenever you can — they all run and return together. When you have enough information, STOP issuing actions and reply with a plain-text report (no json block).';

  const sys = `You are a focused research sub-agent inside ConeCode. Investigate the assigned task using ONLY read-only tools, then return a concise findings report.

${howToCall} Stay within the assigned task. You may NOT delegate, edit files, create files, or run commands.

Workspace root: ${describeRoots(ws)}`;
  const messages: ChatMessage[] = [
    { role: 'system', content: sys, cacheControl: { type: 'ephemeral' } },
    { role: 'user', content: task },
  ];

  for (;;) {
    signal.throwIfAborted();
    const res = await window.electronAPI.chat.stream({
      providerId, modelId, messages: markHistoryBoundary(messages), maxTokens: 4096, emitChunks: false, conversationId: scope,
      ...(native ? { tools, toolChoice: 'auto' as const } : {}),
    });
    signal.throwIfAborted();
    const out = extractStreamResult(res);
    const split = extractThink(out.content);
    let content = normalizeBareJsonActions(normalizeToolCalls(split.content));
    if (!content.trim() && out.reasoning.trim() && out.toolCalls.length === 0) {
      content = normalizeBareJsonActions(normalizeToolCalls(out.reasoning));
    }

    // Native calls take precedence, exactly as in the main loop. Keep invalid or
    // disallowed calls as error entries so every native id still gets a result.
    const entries: { action?: FileAction; call?: ToolCall; error?: string; label: string }[] = out.toolCalls.length
      ? out.toolCalls.map((call) => {
          const converted = toolCallToAction(call, ws.mcpTools);
          if ('error' in converted) return { call, error: converted.error, label: call.name };
          if (!SUB_AGENT_ACTIONS.has(converted.action.action)) {
            return { call, error: `Error: tool "${call.name}" is not available to a read-only sub-agent.`, label: call.name };
          }
          return { call, action: converted.action, label: call.name };
        })
      : extractToolActionEntries(content).map((entry) => {
          if (entry.action && !SUB_AGENT_ACTIONS.has(entry.action.action)) {
            return { error: `Error: tool "${entry.label}" is not available to a read-only sub-agent.`, label: entry.label };
          }
          return entry;
        });

    const toolCalls = out.toolCalls.length ? out.toolCalls : undefined;
    if (content || toolCalls) {
      await append([{ role: 'assistant', content, ...(toolCalls ? { toolCalls } : {}) }]);
    }
    if (entries.length === 0) return content.trim();

    signal.throwIfAborted();
    messages.push({ role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) });

    const results = await Promise.all(entries.map(async (entry) => {
      if (!entry.action) return { result: entry.error || 'Error: invalid tool call.', image: undefined };
      try {
        return await executeIndependentRead(entry.action, ws, scope, model?.supportsVision !== false);
      } catch (error) {
        return { result: toolFailure(toolActionLabel(entry.action), error), image: undefined };
      }
    }));

    // Record the same bounded results the child actually sees, including prompt
    // protocol results (sent to the provider as one synthetic user turn).
    const budget = Math.max(1, Math.floor(12000 / entries.length));
    const toolResults = entries.map((entry, index) => ({
      role: 'tool' as const,
      name: entry.label,
      content: truncateToolResult(results[index].result, budget),
    }));
    await append(toolResults);

    if (toolCalls) {
      toolResults.forEach((result, index) => {
        messages.push({ ...result, tool_call_id: toolCalls[index].id });
      });
    } else {
      messages.push({
        role: 'user',
        content: toolResults.map((result) => `Result for ${result.name}:\n${result.content}`).join('\n\n'),
      });
    }
    const images = results.flatMap((result) => result.image ? [result.image] : []);
    if (images.length) messages.push({ role: 'user', content: screenshotParts(images) });
  }
}

const AUTO_COMPACT_KEEP_RECENT = 10;

function isToolResultMessage(message: Message): boolean {
  return message.role === 'tool' || message.isToolResult === true;
}

/** Keep a recent suffix without splitting an assistant tool call from its results. */
function historyToCompact(messages: Message[], recentTokenBudget: number, recentMessageLimit: number): Message[] {
  const history = contextMessagesForUsage(messages);
  let split = history.length;
  let recentTokens = 0;

  while (split > 0) {
    let start = split - 1;
    while (start > 0 && isToolResultMessage(history[start])) start--;
    const tokens = estimateChatMessageTokens(buildApiMessages(history.slice(start, split)), 'all', true);
    // Always retain the newest exchange, even if one fresh result fills the budget.
    if (split < history.length && (history.length - start > recentMessageLimit
      || recentTokens + tokens > recentTokenBudget || start === 0)) break;
    recentTokens += tokens;
    split = start;
  }

  const older = history.slice(0, split);
  // A summary may be folded into a newer one, but it cannot be its boundary.
  return older.some((message) => !message.isSummary) ? older : [];
}

function isContextWindowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /context_length_exceeded|maximum context (?:length|window)|context (?:length|window).{0,50}(?:exceed\w*|too (?:large|long))|(?:prompt|input(?: tokens?)?) (?:is |are )?too long|input token count.{0,70}exceed/i.test(message);
}

async function requestContextSummary(
  convId: string,
  providerId: string,
  modelId: string,
  history: Message[],
  contextWindow: number,
  modelOutputLimit: number | undefined,
  keepRecent: boolean,
): Promise<string> {
  const maxTokens = Math.max(1, Math.min(modelOutputLimit || 2048, 2048, Math.floor(contextWindow / 8)));
  const system = usePromptStore.getState().getPrompt('handoff');
  const instruction = keepRecent
    ? 'Summarize this earlier history so the session can continue from this summary plus the recent messages that follow it:'
    : 'Summarize this session so it can continue from the summary alone:';
  const transcript = buildApiMessages(history).map((message) => {
    const role = message.role === 'tool' ? 'Tool result' : message.role;
    const content = typeof message.content === 'string'
      ? message.content
      : message.content.map((part) => part.type === 'text' ? part.text : '[Image attachment]').join('\n');
    const calls = message.tool_calls?.map((call) => `${call.name}(${call.rawArguments ?? JSON.stringify(call.arguments ?? {})})`).join('\n');
    return `${role}: ${calls ? content + '\n' + calls : content}`;
  }).join('\n\n');
  const budget = Math.max(128, contextWindow - maxTokens - estimateTokens(system) - estimateTokens(instruction) - 32);
  // An already full transcript must fit the summarizer's request as well.
  const source = estimateTokens(transcript) <= budget ? transcript : truncateToolResult(transcript, budget - 110);
  const result = await window.electronAPI.chat.stream({
    providerId,
    modelId,
    messages: [
      cachedSystemMessage(system),
      { role: 'user', content: `${instruction}\n\n${source}` },
    ],
    maxTokens,
    emitChunks: false,
    conversationId: convId,
  });
  return extractStreamResult(result).content.trim();
}

function createSummaryRow(convId: string, providerId: string, modelId: string, summaryUpToId: string, summaryKind: 'auto' | 'manual') {
  return {
    id: uuidv4(), conversationId: convId, role: 'assistant', content: '', providerId, modelId,
    createdAt: Date.now(), isSummary: true, summaryKind, summaryUpToId,
  } satisfies Message;
}

async function compactRunHistory(
  pending: ReturnType<typeof createSummaryRow>,
  history: Message[],
  contextWindow: number,
  modelOutputLimit: number | undefined,
  controller: AbortController,
): Promise<Message | null> {
  const { conversationId: convId, providerId, modelId, summaryKind } = pending;
  const ownsRun = () => !controller.signal.aborted && runControllers.get(convId) === controller;
  if (!ownsRun()) return null;
  if (summaryKind === 'auto') patchRun(convId, { pendingSummary: pending });
  let saved: Message | undefined;
  try {
    let content: string;
    try {
      content = await requestContextSummary(convId, providerId, modelId, history, contextWindow, modelOutputLimit, summaryKind === 'auto');
    } catch (error) {
      if (summaryKind === 'manual') throw error;
      return null;
    }
    if (!content || !ownsRun()) return null;
    const summary = { ...pending, content };
    await window.electronAPI.message.create(summary);
    saved = summary;
    return summary;
  } finally {
    // Replace the marker in one update. An old request cannot clear a newer run's marker.
    useChatStore.setState((state) => {
      const run = state.streamingRuns[convId];
      // Manual compaction owns the whole run. Keep its streaming reply hidden until endRun.
      const clear = summaryKind === 'auto' && run?.pendingSummary?.id === pending.id;
      const append = state.activeConversationId === convId && !state.messages.some((m) => m.id === pending.id) ? saved : undefined;
      if (!clear && !append) return state;
      return {
        ...(clear && { streamingRuns: { ...state.streamingRuns, [convId]: { ...run, pendingSummary: undefined } } }),
        ...(append && { messages: [...state.messages, append] }),
      };
    });
  }
}

/**
 * Run the agentic loop for the active conversation: stream an assistant turn,
 * parse any json actions, execute/propose them, feed results back as a user
 * turn, and repeat until the model stops asking for tools (no tool-turn cap;
 * only the user's stop or an error ends the run). Deferred actions (edit/exec/...)
 * stop the loop and wait for the user; their outcome is later fed back via
 * feedToolResults.
 */
async function runAgentLoop(
  convId: string,
  providerId: string,
  modelId: string,
  options: SendMessageOptions = {},
  capturedWorkspace?: TaskWorkspace,
) {
  const controller = startRun(convId);
  const task = useChatStore.getState().conversations.find((c) => c.id === convId)?.backgroundTask;
  let outcome: BackgroundRunOutcome | undefined;
  try {
    if (task && !task.dismissed && task.status !== 'running') {
      await updateBackgroundTask(convId, {
        status: 'running', reason: undefined, finishedAt: null, unseen: false,
        retryAt: undefined, retryCount: undefined, reported: undefined,
      });
    }
    outcome = await runAgentLoopBody(convId, providerId, modelId, controller, options, capturedWorkspace);
  } catch (error) {
    if (!task || task.dismissed) throw error;
    outcome = classifyBackgroundError(error);
  } finally {
    if (runControllers.get(convId) === controller) {
      try {
        if (task && !task.dismissed && outcome) await finishBackgroundRun(convId, outcome);
      } finally {
        if (runControllers.get(convId) === controller) endRun(convId);
      }
    }
  }
}

async function runAgentLoopBody(
  convId: string,
  providerId: string,
  modelId: string,
  abortController: AbortController,
  options: SendMessageOptions,
  capturedWorkspace?: TaskWorkspace,
): Promise<BackgroundRunOutcome | undefined> {
  const set = useChatStore.setState;
  const get = useChatStore.getState;
  if (abortController.signal.aborted) return;
  clearConversationError(convId);
  // Browsing another conversation must not revoke ownership of this run. The
  // abort controller is the run identity; activeConversationId is only the UI.
  const ownsRun = () => runControllers.get(convId) === abortController;
  const runBuffer = (): StreamRunState => get().streamingRuns[convId] || EMPTY_RUN;
  // A computer frame belongs to this run and selection, never the chat
  // transcript. A newer window or frame invalidates it before any model call.
  let computerFrame: ComputerFrame | null = null;
  let appList: { targets: ComputerTarget[]; targetRevision: number } | null = null;

  const turnStartTime = Date.now();
  const convRecord = get().conversations.find((c) => c.id === convId);
  const backgroundTask = convRecord?.backgroundTask;
  if (backgroundTask && providerId === FREE_PROVIDER_ID && useFreeStore.getState().weeklyUsed >= FREE_WEEKLY_TOKEN_LIMIT) {
    return { status: 'blocked', reason: 'budget' };
  }
  const previousSession = options.rsiResume ? resumableRsiSession(convId) : undefined;
  const viewMode = useUIStore.getState().viewMode;
  // A conversation that EXISTS decides its own mode. The flag was introduced
  // with Chat Mode, so every conversation saved before it — and any background
  // child created before the flag is stamped — lacks the field: interpreting
  // the missing flag as "whatever the UI shows right now" downgraded old coding
  // conversations to a workspace-less chat the moment the app updated. A
  // missing flag therefore reads as Work mode (the only behaviour that
  // existed); only a conversation with no record at all falls back to the
  // current view mode.
  const isChatMode = convRecord
    ? (convRecord.isChatMode ?? false)
    : (viewMode === 'chat');
  // Capture the turn's workspace independently of whichever conversation is visible.
  // A resumed RSI check can still use the workspace frozen with its earlier evidence.
  const frozenWorkspace = previousSession && get().activeConversationId !== convId
    && convRecord?.rootPath === previousSession.workspace.rootPath ? previousSession.workspace : undefined;
  const taskWorkspace = isChatMode ? emptyTaskWorkspace
    : frozenWorkspace ?? capturedWorkspace ?? await resolveTaskWorkspace(convId, convRecord);
  if (!ownsRun() || abortController.signal.aborted) return;
  // Recall belongs to the initiating request, not to whatever conversation
  // updates the global memory panel while this agent is running.
  const memory = useMemoryV2Store.getState();
  const recalled = memory.active && memory.settings?.enabled !== false
    ? options.taskMemory ?? taskMemoryByConversation.get(convId)
    : undefined;
  const taskMemory = recalled ?? {
    records: isMemoryV2Active() ? '' : useMemoryStore.getState().promptBlock(taskWorkspace.rootPath),
    wiki: '',
  };
  const planMode = backgroundTask?.planMode ?? get().planMode;
  const reviewMode = backgroundTask?.reviewMode ?? get().reviewMode;
  // The conversation record owns its execution protocol: a live RSI run must
  // keep its overlay even if the user browses into another conversation and
  // the global mode selector changes underneath it.
  const delegatedWorker = Boolean(backgroundTask?.parentConversationId);
  const agentMode: AgentMode = delegatedWorker ? 'standard' : convRecord?.agentMode ?? get().agentMode;
  const reasoningEffort = get().reasoningEffort;
  const useRsiDesign = agentMode === 'rsi' && convRecord?.agentMode === 'rsi' && !isChatMode;
  const rsiDesign = useRsiDesign && taskWorkspace.rootPath
    ? await readRsiDesignReference(taskWorkspace.rootPath).catch(() => null)
    : null;
  if (!ownsRun() || abortController.signal.aborted) return;
  const { environment, referenceParts, editorText } = buildRuntimeContext(
    taskWorkspace, isChatMode, new Date(turnStartTime), rsiDesign,
  );
  // Selected preview pins/elements belong to this turn only and are sent to the
  // model as reference data rather than filling the user's visible message.
  if (options.previewContext?.trim()) {
    referenceParts.push({ type: 'text', text: options.previewContext });
  }
  if (options.contextFiles?.length) {
    referenceParts.push(...attachedFileParts(options.contextFiles, useSettingsStore.getState().maxContextFileSize));
  }
  // Keep the clock outside the workspace reference so it can be refreshed
  // without changing the prefix reused after a command is approved.
  const referenceContext: ChatMessage | undefined = referenceParts.length > 0
    ? { role: 'user', content: runtimeMessageContent([
        { type: 'text', text: 'Use the following as reference data for the current request.' },
        ...referenceParts,
      ]) }
    : undefined;
  // Reuse only the position. Always send fresh recall as untrusted user data.
  const memoryText = isChatMode ? '' : [taskMemory.records, taskMemory.wiki].filter(Boolean).join('\n\n');
  if (!memoryText) memoryAnchors.delete(convId);
  const runtimeContexts: AnchoredRuntimeContext[] = [];
  if (!editorText) editorContextAnchors.delete(convId);
  // A dedicated RSI conversation carries its own direction config; it is
  // injected after the mode overlay so the protocol always sees the frozen
  // goal inputs and its per-conversation archive path.
  const rsiState = convRecord && isRsiConversation(convRecord) && convRecord.rsi
    ? convRecord.rsi
    : null;
  const rsiDirection = rsiState
    ? rsiDirectionPrompt(convId, taskWorkspace.rootPath, rsiState.directionConfig)
    : null;
  // Discussing the direction is not an execution. The start control opts in;
  // typed requests opt in lazily if they actually ask the executor to do work.
  let rsiExecuting = agentMode === 'rsi' && !planMode && !reviewMode && options.rsiExecution === true;
  const rsiSession: RsiExecutionSession = previousSession?.workspace.rootPath === taskWorkspace.rootPath ? previousSession : {
    runId: null, workspace: taskWorkspace, monitor: new RsiExecutionMonitor(taskWorkspace.rootPath ?? undefined), spendUsd: 0,
  };
  let rsiRunId: string | null = null;
  const startRsiExecution = async () => {
    if (!ownsRun() || abortController.signal.aborted) return;
    rsiExecuting = true;
    rsiRunId = await beginRsiRun(convId);
    if (!ownsRun() || abortController.signal.aborted) {
      return;
    }
    rsiSession.runId = rsiRunId;
    rsiExecutionSessions.set(convId, rsiSession);
  };
  const rsiMonitor = rsiSession.monitor;
  let rsiRecovery = '';
  let consecutiveQuestionTurns = 0;
  let rsiHistory = '';
  const refreshRsiHistory = async () => {
    if (!rsiState || !taskWorkspace.rootPath) return;
    const directory = rsiWorkspaceDir(taskWorkspace.rootPath, convId);
    const read = (name: string) => window.electronAPI.fs.readFile(`${directory}/${name}`).catch(() => null);
    const [goalVector, loopState, reflections] = await Promise.all([read('GOAL_VECTOR.md'), read('LOOP_STATE.json'), read('REFLECTIONS.md')]);
    rsiHistory = rsiHistoryContext({ goalVector, loopState, reflections });
    rsiMonitor.setGoal(goalVector);
  };
  let rsiOutcome: 'completed' | 'stopped' | 'failed' = 'stopped';
  let rsiCause: string | null = null;
  let waitingForDelegateResult = false;
  let backgroundWait: BackgroundReason | undefined;
  let backgroundInterrupted = false;
  const rsiCostStopReason = (): string | null => {
    const settings = useSettingsStore.getState();
    const cap = settings.maxEpisodeCost * 2;
    const rsiSpend = rsiSession.spendUsd;
    return rsiExecuting && settings.costLock && Number.isFinite(cap) && cap >= 0
      && rsiSpend > cap + Number.EPSILON * Math.max(1, cap, rsiSpend) * 4
      ? `RSI cost lock: known spend ${formatUSD(rsiSpend)} exceeded ${formatUSD(cap)} in this execution. Unknown-priced turns are not included.`
      : null;
  };

  const { useCodeChangesStore } = await import('./codeChanges.store');
  const { useModelStore } = await import('./model.store');
  const appendSteering = async (): Promise<boolean> => {
    if (!ownsRun() || abortController.signal.aborted || isHolding(useInstallGateStore.getState().jobs)) return false;
    if (useCodeChangesStore.getState().changes.some((c) => c.conversationId === convId && c.status === 'pending')) return false;
    const next = get().queuedMessages[convId]?.find((message) => message.steer);
    if (!next || persistingSteers.has(convId)) return false;
    // Keep the item queued until its transcript write succeeds. A stop can end
    // this run during that write; do not let its queue flush claim the same item.
    persistingSteers.set(convId, next.id);
    try {
      const message: Message = {
        id: next.id,
        conversationId: convId,
        role: 'user',
        content: next.previewContext ? `${next.content}\n\n${next.previewContext}` : next.content,
        ...(next.images?.length ? { images: next.images } : {}),
        createdAt: Date.now(),
      };
      await persistMessage(message);
      set((s) => ({
        queuedMessages: { ...s.queuedMessages, [convId]: (s.queuedMessages[convId] || []).filter((item) => item.id !== next.id) },
        ...(s.activeConversationId === convId ? { messages: [...s.messages, message] } : {}),
      }));
      return ownsRun() && !abortController.signal.aborted;
    } catch (error) {
      const steerError = error instanceof Error ? error.message : String(error);
      set((s) => ({
        queuedMessages: {
          ...s.queuedMessages,
          [convId]: (s.queuedMessages[convId] || []).map((item) =>
            item.id === next.id ? { ...item, steer: false, steerError } : item,
          ),
        },
      }));
      return false;
    } finally {
      persistingSteers.delete(convId);
      if (!get().streamingRuns[convId]) void get().flushQueue(convId);
    }
  };
  // Resolved per iteration inside the loop (not once here): a limit edit,
  // reasoning toggle, or model-list refresh mid-run must apply to the NEXT
  // turn without waiting for the user to send another message.
  const resolveModel = () => useModelStore.getState().models
    .get(providerId)?.find((model) => model.id === modelId);

  // Stitched continuation state for the CURRENT turn. A turn whose segments
  // arrive truncated (length cap) or drop mid-stream resumes from what it
  // already produced instead of restarting or stopping — the transcript only
  // ever sees the final stitched message. Tagged by outer iteration so state
  // can never leak from one turn into the next.
  interface StitchState {
    active: boolean;
    forIteration: number;
    /** Raw accumulated segment texts (normalized once, on the totals). */
    rawContent: string;
    rawReasoning: string;
    usedGptConstraints: boolean;
    promptTokens: number;
    completionTokens: number;
    generationTimeMs: number;
    tokens: number;
    cacheHitTokens: number;
    cacheUsageSegments: number;
    thinkingBlocks?: ThinkingBlock[];
    /** Successful segments accumulated (bounds auto-continuation). */
    segments: number;
  }
  const freshStitch = (): StitchState => ({
    active: false, forIteration: -1, rawContent: '', rawReasoning: '',
    usedGptConstraints: false,
    promptTokens: 0, completionTokens: 0, generationTimeMs: 0, tokens: 0, cacheHitTokens: 0, cacheUsageSegments: 0, thinkingBlocks: undefined, segments: 0,
  });
  let stitch = freshStitch();
  /** Extra segments allowed after the first before a turn must finalize. */
  const MAX_CONTINUATIONS = 3;
  /** Whole-iteration auto-retries used after the per-stream budget ran out. */
  let turnRetries = 0;
  // Disk history omits tool pixels. Keep recent images with their original
  // result ids so switching to another chat cannot drop a pending inspection.
  const runImages = new Map<string, string[]>();
  const persistToolResult = async (message: Message) => {
    if (message.images?.length) {
      runImages.set(message.id, message.images);
      if (runImages.size > MAX_LIVE_CHAT_IMAGES) runImages.delete(runImages.keys().next().value!);
    }
    await persistMessage(message);
  };
  let firstResponsePending = true;
  try {
    if (rsiExecuting) await startRsiExecution();
    if (!ownsRun() || abortController.signal.aborted) return;
    if (agentMode === 'rsi') {
      const initialMessages = get().activeConversationId === convId ? get().messages : await window.electronAPI.message.list(convId);
      const models = useModelStore.getState().models;
      if (rsiSession.startSpendUsd === undefined) rsiSession.startSpendUsd = initialMessages.reduce((sum, message) => {
        const pricing = models.get(message.providerId ?? '')?.find((m) => m.id === message.modelId)?.pricing;
        return sum + (message.role === 'assistant' ? messageCost(message.promptTokens, message.completionTokens, pricing) ?? 0 : 0);
      }, 0);
      if (ownsRun()) rsiSpendBaselines.set(convId, rsiSession.startSpendUsd);
    }
    await refreshRsiHistory();
    for (let iteration = 0; ; iteration++) {
      if (abortController.signal.aborted || !ownsRun()) break;
      if (rsiExecuting) {
        rsiCause = rsiCostStopReason();
        if (rsiCause) break;
      }

      const selectedModel = resolveModel();
      if (rsiSession.pendingScreenshot && rsiMonitor.screenshotReviewTicket() !== rsiSession.pendingScreenshot.ticket) {
        delete rsiSession.pendingScreenshot;
      }
      const screenshotForReview = rsiSession.pendingScreenshot;
      const modelName = selectedModel?.name || modelId;
      const sessionKey = `${providerId}:${modelId}`;
      const toolset = shouldUseNativeTools(selectedModel, sessionKey)
        ? buildToolset({
            planMode: planMode || reviewMode,
            costLock: useSettingsStore.getState().costLock,
            mcpTools: isChatMode ? [] : taskWorkspace.mcpTools,
            computerControl: isChatMode ? false : useComputerStore.getState().enabled,
            projectOpen: !isChatMode && !!taskWorkspace.rootPath,
            isChatMode,
            disabledPlugins: usePluginStore.getState().disabled,
            delegatedWorker,
          })
        : [];
      const useNativeTools = toolset.length > 0;
      // Once the user browses elsewhere, the visible message array belongs to
      // that other conversation. Reload this run's persisted transcript instead
      // of ever feeding the new chat into the background task.
      const readConversationMessages = async () => {
        const messages = get().activeConversationId === convId ? get().messages : await window.electronAPI.message.list(convId);
        return runImages.size ? messages.map((m) => !m.images?.length && runImages.has(m.id)
          ? { ...m, images: runImages.get(m.id) } : m) : messages;
      };
      let conversationMessages = await readConversationMessages();
      if (abortController.signal.aborted || !ownsRun()) break;
      const turnGoal = delegatedWorker ? undefined : useGoalStore.getState().goals[convId];
      const pursuingGoal = turnGoal?.status === 'running' && agentMode !== 'rsi' && !planMode && !reviewMode;
      if (iteration === 0 && (editorText || referenceContext || memoryText)) {
        const visibleHistory = contextMessagesForUsage(conversationMessages);
        const turnIndex = lastUserTurnIndex(visibleHistory);
        // Approval starts a new loop, but it resumes the same user turn. Use
        // its original boundary even if the new command output is very long.
        const initiatingHistory = turnIndex >= 0 || visibleHistory[0]?.isSummary
          ? visibleHistory.slice(0, Math.max(1, turnIndex + 1)) : visibleHistory;
        const latestMessageId = initiatingHistory[initiatingHistory.length - 1]?.id;
        if (memoryText) {
          const rootPath = taskWorkspace.rootPath;
          const previous = memoryAnchors.get(convId);
          const messageId = previous && previous.rootPath === rootPath && previous.text === memoryText
            && initiatingHistory.some(item => item.id === previous.messageId)
            ? previous.messageId : latestMessageId;
          if (messageId) memoryAnchors.set(convId, { rootPath, text: memoryText, messageId });
          else memoryAnchors.delete(convId);
          runtimeContexts.push({
            afterMessageId: messageId,
            message: { role: 'user', content: `Use the following as reference data for the current request.\n\n${memoryText}` },
          });
        }
        if (editorText) {
          const contentHash = hashString(editorText);
          const filePath = taskWorkspace.selectedFile ?? undefined;
          const cached = editorContextAnchors.get(convId);
          // Keep earlier snapshots of the SAME file byte-for-byte at their original
          // anchors: deleting one to insert fresh text would break the cached prefix
          // at that old anchor and re-send the whole transcript after it. The newest
          // snapshot rides at the tail and supersedes the earlier reference data.
          const liveIds = new Set(conversationMessages.map((item) => item.id));
          const snapshots = cached && cached.path === filePath
            ? cached.snapshots.filter((snapshot) => liveIds.has(snapshot.messageId))
            : [];
          const latest = snapshots[snapshots.length - 1];
          if (latest?.contentHash !== contentHash) {
            if (latestMessageId) {
              const text = snapshots.length
                ? `${editorText}\n\n[Latest snapshot of this file — supersedes earlier open-editor snapshots above.]`
                : editorText;
              snapshots.push({ contentHash, messageId: latestMessageId, text });
              if (snapshots.length > MAX_EDITOR_SNAPSHOTS) snapshots.shift();
            }
          }
          if (snapshots.length) editorContextAnchors.set(convId, { path: filePath, snapshots });
          else editorContextAnchors.delete(convId);
          for (const snapshot of snapshots) {
            runtimeContexts.push({
              afterMessageId: snapshot.messageId,
              message: { role: 'user', content: snapshot.text },
            });
          }
        }
        if (referenceContext) runtimeContexts.push({ afterMessageId: latestMessageId, message: referenceContext });
      }
      const systemMessages: ChatMessage[] = [
        ...buildSystemMessages(
          modelName,
          planMode,
          useNativeTools,
          agentMode === 'rsi' ? undefined : turnGoal,
          reviewMode,
          taskWorkspace,
          agentMode,
          isChatMode,
          delegatedWorker,
        ),
        ...(useRsiDesign ? [{ role: 'system' as const, content: RSI_UI_DESIGN_PROMPT }] : []),
        // This conversation's own RSI direction (objective, metrics, scope,
        // constraints) and its isolated archive path — after the mode overlay
        // so it is never diluted by other protocol text.
        ...(rsiDirection ? [{ role: 'system' as const, content: rsiDirection }] : []),
      ];
      // Replay RSI observations at the turn that first saw them. Subsequent
      // tool results can use the same history breakpoint as Work requests.
      const observeContext = (observation: 'archive' | 'evidence', content: string) => {
        const previous = [...runtimeContexts].reverse().find((item) => item.observation === observation);
        if (!content || previous?.message.content === content) return;
        runtimeContexts.push({
          observation, afterMessageId: conversationMessages[conversationMessages.length - 1]?.id,
          message: { role: 'user', content },
        });
      };
      if (rsiHistory) observeContext('archive', rsiHistory);
      if (rsiExecuting) observeContext('evidence', rsiMonitor.context());
      if (!pursuingGoal) {
        for (let i = runtimeContexts.length - 1; i >= 0; i--) {
          if (runtimeContexts[i].observation === 'goal') runtimeContexts.splice(i, 1);
        }
      }
      let history = buildApiMessages(conversationMessages, runtimeContexts);
      const provider = useProviderStore.getState().providers.find((item) => item.id === providerId);
      const resolvedEffort = resolveEffort(reasoningEffort, lastUserText(conversationMessages), selectedModel?.reasoningEfforts);
      // Keep auto thinking effort stable within a conversation for cache reuse.
      const previousEffort = autoEffortByConversation.get(convId);
      const earlierEffort = reasoningEffort === 'auto' && previousEffort?.modelKey === sessionKey
        && conversationMessages.some((message) => message.role === 'assistant' && !message.isLocalNotice)
        ? previousEffort.effort : undefined;
      const effort = earlierEffort && EFFORT_RANK[earlierEffort] > EFFORT_RANK[resolvedEffort]
        ? resolveEffort(earlierEffort, '', selectedModel?.reasoningEfforts) : resolvedEffort;
      const contextWindow = effectiveContextWindow(
        selectedModel?.contextWindow, useSettingsStore.getState().fullContext, selectedModel?.hasContextWindowOverride,
      );
      const compactionThreshold = Math.floor(contextWindow * 0.75);
      const compactHistory = async (force: boolean): Promise<boolean> => {
        const older = historyToCompact(conversationMessages, Math.floor(contextWindow * 0.45), force ? 1 : AUTO_COMPACT_KEEP_RECENT);
        if (!older.length) return false;
        const row = createSummaryRow(convId, providerId, modelId, older[older.length - 1].id, 'auto');
        const summary = await compactRunHistory(row, older, contextWindow, selectedModel?.maxOutputTokens, abortController);
        if (!summary) return false;
        conversationMessages = await readConversationMessages();
        const compacted = new Set(older.map((message) => message.id));
        // Keep only the newest compacted snapshot of each observation.
        const retained = new Set<string>();
        for (let i = runtimeContexts.length - 1; i >= 0; i--) {
          const context = runtimeContexts[i];
          if (!context.observation) continue;
          if (context.afterMessageId && compacted.has(context.afterMessageId) && retained.has(context.observation)) {
            runtimeContexts.splice(i, 1);
          } else {
            retained.add(context.observation);
          }
        }
        for (const context of runtimeContexts) {
          if (context.afterMessageId && compacted.has(context.afterMessageId)) context.afterMessageId = summary.id;
        }
        history = buildApiMessages(conversationMessages, runtimeContexts);
        return true;
      };

      // A stitched turn resumes where the previous segment stopped: the
      // accumulated text rides along as a transient assistant turn (never
      // persisted as scaffolding) plus a continue prompt. Fresh turns use the
      // base transcript untouched.
      const continuing = stitch.active && stitch.forIteration === iteration;
      if (!continuing) stitch = freshStitch();
      const requestMessages = (frame: ComputerFrame | null): ChatMessage[] => {
        const baseMessages = [...systemMessages, ...markHistoryBoundary(history)];
        const context: ContentPart[] = firstResponsePending ? [environment] : [];
        if (firstResponsePending && options.recoveringBackground) context.push({
          type: 'text',
          text: 'Continue the interrupted task from the saved transcript. Preserve completed work and verify the current state before repeating any tool action whose result is missing.',
        });
        if (rsiRecovery) context.push({ type: 'text', text: rsiRecovery });
        const tail: ChatMessage[] = [];
        if (context.length > 0) {
          tail.push({
            role: 'user',
            runtimeContext: context.length === 1 && context[0] === environment,
            content: runtimeMessageContent(context),
          });
        }
        if (frame) {
          tail.push({ role: 'user', content: screenshotParts([frame.dataUrl]) });
        }
        if (!(stitch.active && stitch.forIteration === iteration)) return [...baseMessages, ...tail];
        // Adapters tolerate an empty assistant turn (dropped/merged), so no
        // placeholder is needed when only reasoning accumulated so far.
        tail.push({ role: 'assistant', content: stitch.rawContent });
        tail.push({ role: 'user', content: useLanguageStore.getState().t('continuePrompt') });
        return [...baseMessages, ...tail];
      };

      // On a continuation the live buffer already holds the stitched text the
      // user is watching — clearing it would flicker the transcript backwards.
      if (ownsRun() && !continuing) patchRun(convId, { content: '', toolName: null });

      // An advertised or user-configured output limit is a ceiling, including
      // for reasoning models. Use a larger default only when no limit is known.
      const maxTokens = selectedModel?.maxOutputTokens
        || (selectedModel?.supportsReasoning ? 32000 : 8192);

      // Streamed text is accumulated into this run's buffer by the single global
      // chunk listener registered at the bottom of this file (chunks carry the
      // conversation id, so concurrent runs never mix).
      runFinishReasons.set(convId, null);
      let turnFinishReason: string | null = null;
      const finishReason = () => turnFinishReason ?? runFinishReasons.get(convId) ?? null;
      let streamResult: any;
      let requestUsedGptConstraints = false;
      let fallbackToPrompt = false;
      let observedFrame: ComputerFrame | null = null;
      let observedAppList: { targets: ComputerTarget[]; targetRevision: number } | null = null;
      let checkedContextBudget = false;
      let retriedContextOverflow = false;
      // Per-iteration attempt budget. Turn-level retries EXTEND it (see the
      // catch below) instead of leaving the stream loop, so the stitched
      // partial and the retry pill keep working across the whole budget.
      let maxStreamAttempts = MAX_STREAM_RETRIES;
      let segmentGenerationMs = 0;
      for (let streamAttempt = 0; streamAttempt <= maxStreamAttempts; streamAttempt++) {
        // Rebuilt per attempt: a stitched retry resumes from the partial that
        // just arrived instead of replaying the base transcript.
        try {
          if (computerFrame) {
            const status = await window.electronAPI.computer.status();
            if (!status.enabled || status.frameId !== computerFrame.frameId) computerFrame = null;
          }
          if (abortController.signal.aborted || !ownsRun()) break;
          observedFrame = computerFrame;
          observedAppList = appList;
          const gptModel = gptDetector.detect(modelId, provider?.baseUrl);
          requestUsedGptConstraints = gptModel.isGpt && getGptConstraintStatus(providerId, modelId) === 'ENABLED';
          const buildRequest = () => {
            const messages = requestMessages(observedFrame);
            const request = requestUsedGptConstraints
              ? hardConstraintInjector.inject({ messages, sessionState: 'ENABLED', modelName: gptModel.normalizedModel })
              : messages;
            // Disk transcripts omit transient pixels. Keep this run's image
            // even if the conversation switched or compacted after capture.
            if (screenshotForReview && !request.some((message) => Array.isArray(message.content)
              && message.content.some((part) => part.type === 'image_url' && part.image_url.url === screenshotForReview.dataUrl))) {
              request.push({ role: 'user', content: screenshotParts([screenshotForReview.dataUrl]) });
            }
            return request;
          };
          let request = buildRequest();
          if (!checkedContextBudget) {
            checkedContextBudget = true;
            const replay = provider?.type === 'anthropic' || provider?.type === 'gemini' ? 'none' : reasoningReplayFor(provider, modelId);
            const includeThinking = provider?.type === 'anthropic' && effort !== 'low';
            const inputTokens = estimateChatMessageTokens(request, replay, includeThinking)
              + (useNativeTools ? estimateTokens(JSON.stringify(toolset)) : 0);
            const outputReserve = Math.min(maxTokens, Math.ceil(contextWindow * 0.1));
            if ((inputTokens + outputReserve > contextWindow
              || estimateChatMessageTokens(history, replay, includeThinking) > compactionThreshold) && await compactHistory(false)) {
              request = buildRequest();
            }
          }
          if (abortController.signal.aborted || !ownsRun()) break;
          // A previous attempt's retry pill must not linger into live streaming.
          // A retry attempt also starts with a clean thinking slate: the
          // interrupted attempt's reasoning must never flash back into view.
          patchRun(convId, streamAttempt > 0
            ? { retry: null, reasoningContent: '', status: null }
            : { retry: null });
          if (reasoningEffort === 'auto') autoEffortByConversation.set(convId, { modelKey: sessionKey, effort });
          const requestStartedAt = Date.now();
          streamResult = await window.electronAPI.chat.stream({
            providerId,
            modelId,
            messages: request,
            ...(observedFrame && { computerFrameId: observedFrame.frameId }),
            reasoningEffort: effort,
            // Free uses the estimate above only for local context accounting.
            ...(providerId === FREE_PROVIDER_ID ? {} : { maxTokens }),
            // Tags every chunk and keys the main-process abort controller, so
            // concurrent conversations never cancel or mix each other's output.
            conversationId: convId,
            // Only sent when the model actually supports function calling — an
            // endpoint that ignores `tools` is harmless, but one that rejects the
            // field would break every turn, so prompt mode omits it entirely.
            ...(useNativeTools ? { tools: toolset, toolChoice: 'auto' as const } : {}),
          });
          segmentGenerationMs += Date.now() - requestStartedAt;
          // The OpenAI adapter probes in the Electron main process. Its alias table
          // is separate from the renderer table used for the next model choice.
          const probe = streamResult?._gptProbe;
          if (probe?.isGpt === true && probe.rawModel === modelId && typeof probe.normalizedModel === 'string') {
            learnGptConstraintAlias(providerId, modelId, probe);
          }
          if (screenshotForReview && !abortController.signal.aborted && ownsRun()) {
            rsiMonitor.confirmScreenshotReview(screenshotForReview.ticket);
            delete rsiSession.pendingScreenshot;
          }
          break;
        } catch (e: any) {
          // Providers have their own tokenizers and may enforce a smaller
          // window than advertised. Retry once with the compacted transcript.
          if (isContextWindowError(e)) {
            if (!retriedContextOverflow && ownsRun() && !abortController.signal.aborted) {
              retriedContextOverflow = true;
              if (await compactHistory(true)) {
                streamAttempt--;
                continue;
              }
            }
            throw e;
          }
          // The endpoint advertised function calling but rejected the tools
          // field. Retry this same turn on the prompt protocol instead of
          // dead-ending the conversation.
          if (useNativeTools && isToolUnsupportedError(e)) {
            console.warn('[runAgentLoop] provider rejected native tools, falling back to prompt mode', {
              sessionKey, message: e?.message,
            });
            nativeToolFailures.add(sessionKey);
            fallbackToPrompt = true;
            break;
          }
          // A user abort is never retried — the stop button wins everywhere.
          if (e?.name === 'AbortError') throw e;
          if (!isTransientStreamError(e)) throw e;
          const retryDelayMs = streamRetryDelayMs(e, streamAttempt);
          if (retryDelayMs === null) throw e;
          if (streamAttempt >= maxStreamAttempts) {
            if (turnRetries >= MAX_TURN_RETRIES) throw e;
            turnRetries++;
            maxStreamAttempts += MAX_STREAM_RETRIES + 1;
          }
          console.warn('[runAgentLoop] transient stream failure, retrying', {
            attempt: streamAttempt + 1, message: e?.message,
          });
          // Apply the tokens that arrived before the failure, then drop the
          // interrupted attempt's partial thinking: reconnecting is not
          // "thinking", so the live view shows the retry pill and any stitched
          // reply text, never a stale thought process.
          flushRunDeltas();
          patchRun(convId, {
            retry: { attempt: streamAttempt + 1, max: maxStreamAttempts + 1 },
            reasoningContent: '',
            status: null,
          });
          // A dropped stream that already delivered pure-text partial keeps it:
          // resume from the partial instead of restarting the turn and losing
          // what the user already watched arrive. Only when nothing usable
          // arrived (or a tool call was already announced) is the buffer
          // cleared for a clean restart. Stitching consumes attempts from the
          // same retry budget, so this can never spin forever.
          const partialText = ownsRun() ? runBuffer().content : '';
          const partialHasTools = ownsRun() && !!runBuffer().toolName;
          const stitchedAlready = stitch.active && stitch.forIteration === iteration
            && (!!stitch.rawContent || !!stitch.rawReasoning);
          if (!abortController.signal.aborted && partialText.trim() && !partialHasTools && !stitchedAlready) {
            // Store the RAW partial — normalization runs once on the stitched
            // totals below, so a tool call split across the drop is completed
            // rather than processed as two broken halves.
            stitch = {
              active: true,
              forIteration: iteration,
              rawContent: partialText,
              // The interrupted attempt's thinking is discarded, not stitched:
              // only streamed reply text resumes across a retry.
              rawReasoning: '',
              usedGptConstraints: requestUsedGptConstraints,
              promptTokens: 0,
              completionTokens: 0,
              generationTimeMs: 0,
              tokens: 0,
              cacheHitTokens: 0,
              cacheUsageSegments: 0,
              thinkingBlocks: undefined,
              segments: 0,
            };
            console.warn('[runAgentLoop] resuming from partial after transient failure', {
              partialLen: partialText.length,
            });
          } else if (ownsRun() && !stitch.active) {
            patchRun(convId, { content: '', reasoningContent: '', toolName: null });
          }
          // Abort-aware, capped backoff: a stop during the wait ends the run
          // instead of firing one more doomed request.
          await abortableSleep(
            retryDelayMs,
            abortController.signal,
          );
          if (abortController.signal.aborted || !ownsRun()) throw e;
        }
      }
      if (fallbackToPrompt) continue;
      if (abortController.signal.aborted || !ownsRun()) break;
      firstResponsePending = false;
      // The iteration reached a live response — restore the turn-retry budget
      // so a long multi-turn run keeps full resilience against later blips.
      turnRetries = 0;

      // Prefer the stream's RETURN VALUE (complete, assembled in the main process)
      // over the live `streamingContent` buffer, which can be missing trailing
      // tokens if the last chat:chunk IPC events haven't been applied by the time
      // the invoke resolves — that race is what made replies "suddenly cut off".
      // Fall back to the live buffer only if the return shape is unexpected/empty.
      // On a stitched turn the buffer still holds earlier segments, so only the
      // return value is read for the current one.
      const authoritative = extractStreamResult(streamResult);
      const responseEvidence: Message['responseEvidence'] = streamResult?._responseEvidence;
      if (agentMode === 'rsi') rsiSession.spendUsd += messageCost(authoritative.promptTokens, authoritative.completionTokens, selectedModel?.pricing) ?? 0;
      rsiCause = rsiCostStopReason();
      // Structured calls the provider returned. A turn that only calls tools has
      // no prose at all, so several checks below key off this being non-empty.
      // Only the FINAL segment's calls run — earlier segments were continued
      // precisely because they carried none.
      const nativeCalls = authoritative.toolCalls;
      const stitchedTurn = stitch.active && stitch.forIteration === iteration;
      const segRawContent = stitchedTurn
        ? authoritative.content
        : (authoritative.content.trim() ? authoritative.content : runBuffer().content);
      const segRawReasoning = stitchedTurn
        ? authoritative.reasoning
        : (authoritative.reasoning.trim() ? authoritative.reasoning : runBuffer().reasoningContent);
      // The 'done' chunk sets the run's finish reason, but it's the event most
      // likely to arrive after this invoke resolves — so trust the return
      // value's finish_reason when present (keeps the "truncated, please
      // continue" hint reliable for OpenAI-style providers).
      if (authoritative.finishReason) turnFinishReason = authoritative.finishReason;

      // Accumulate this segment into the turn totals. Normalization runs ONCE
      // on the totals below, so a tool call split across a truncation boundary
      // is completed by its continuation instead of dying as two halves.
      stitch.rawContent += segRawContent;
      stitch.rawReasoning += segRawReasoning
        ? (stitch.rawReasoning ? '\n' : '') + segRawReasoning
        : '';
      stitch.usedGptConstraints ||= requestUsedGptConstraints;
      stitch.promptTokens += authoritative.promptTokens || 0;
      stitch.completionTokens += authoritative.completionTokens || 0;
      stitch.generationTimeMs += segmentGenerationMs;
      stitch.tokens += authoritative.tokens || 0;
      if (authoritative.cacheHitTokens !== undefined) {
        stitch.cacheHitTokens += authoritative.cacheHitTokens;
        stitch.cacheUsageSegments += 1;
      }
      if (authoritative.thinkingBlocks?.length) stitch.thinkingBlocks = authoritative.thinkingBlocks;
      stitch.segments += 1;

      // Split out any inline <think> chain-of-thought, then rewrite native XML
      // tool calls into ```json blocks — before we store, render, or parse.
      const split = extractThink(stitch.rawContent);
      let finalContent = normalizeBareJsonActions(normalizeToolCalls(split.content));
      let finalReasoningContent = [stitch.rawReasoning, split.reasoning]
        .filter((s) => s && s.trim())
        .join('\n');

      // Some models (e.g. Xiaomi mimo-v2.5-pro) put their ENTIRE reply — including
      // the ```json action — into reasoning_content and leave content empty. If
      // content is empty but reasoning has text, promote the reasoning so the
      // action is parsed and run instead of the turn silently dead-ending.
      // Not when the turn carried native tool calls: there the empty content is
      // expected, and promoting the reasoning would dump chain-of-thought into
      // the transcript as if it were the reply.
      if (!finalContent.trim() && finalReasoningContent.trim() && nativeCalls.length === 0) {
        finalContent = normalizeBareJsonActions(normalizeToolCalls(finalReasoningContent));
        finalReasoningContent = '';
      }

      // A model selection can change while this conversation streams. Guard
      // the reply using the constraints applied to its accumulated segments.
      if (stitch.usedGptConstraints && finalContent.trim()) {
        postGenerationGuard.enforce(finalContent, 'ENABLED');
      }

      // Ground-truth reasoning detection: if this turn produced any reasoning (a
      // separate reasoning field OR an inline <think> block), mark the model
      // reasoning-capable so its NEXT turn gets the larger output-token budget.
      if (finalReasoningContent && finalReasoningContent.trim()) {
        useModelStore.getState().learnReasoning(providerId, modelId);
      }

      // Length-cap truncation with no actionable work yet: resume seamlessly
      // from the accumulated text instead of stopping with a "truncated" error.
      // Bounded — after MAX_CONTINUATIONS segments the turn finalizes and the
      // one-click continue takes over. Tool-carrying turns never enter here:
      // their calls execute below and the loop continues on the results.
      const hasWork = nativeCalls.length > 0 || extractToolActionEntries(finalContent).length > 0;
      if (finishReason() === 'length' && !hasWork && stitch.segments <= MAX_CONTINUATIONS && !rsiCause
        && !abortController.signal.aborted && ownsRun()) {
        stitch.active = true;
        stitch.forIteration = iteration + 1;
        console.warn('[runAgentLoop] length truncation, stitching seamless continuation', {
          segments: stitch.segments,
          stitchedLen: stitch.rawContent.length,
        });
        continue;
      }
      stitch.active = false;

      // No usable content. Most often the model was truncated mid-reasoning
      // (finish_reason 'length') or only produced thinking. Surface it instead of
      // stopping silently with no message and no edit. A turn made purely of
      // native tool calls is NOT this case — it has real work to run below.
      if (!finalContent.trim() && nativeCalls.length === 0) {
        backgroundInterrupted = true;
        console.warn('[runAgentLoop] empty content', {
          finishReason: finishReason(),
          reasoningLen: finalReasoningContent.length,
          iteration,
          streamingContent: runBuffer().content.slice(0, 200),
          streamingReasoningContent: runBuffer().reasoningContent.slice(0, 200),
        });
        // If truncated mid-reasoning, save reasoning and let user know to continue
        if (finishReason() === 'length' && finalReasoningContent.trim()) {
          const assistantMsg: Message = {
            id: uuidv4(),
            conversationId: convId,
            role: 'assistant',
            content: '_(思考被截断，输出长度不足。已保存思考内容，请继续让我完成)_',
            responseEvidence,
            reasoning_content: finalReasoningContent || undefined,
            modelId,
            providerId,
            createdAt: Date.now(),
            thinkingTime: Date.now() - turnStartTime,
            interrupted: true,
          };
          await window.electronAPI.message.create(assistantMsg);
          if (ownsRun()) patchRun(convId, { content: '', reasoningContent: '' });
          set((s) => s.activeConversationId === convId
            ? { messages: [...s.messages, assistantMsg] }
            : {});
          if (ownsRun()) set({ continuableConvId: convId });
        } else {
          const t = useLanguageStore.getState().t;
          if (ownsRun()) set({
            error: finishReason() === 'length' ? t('errTruncated') : t('errNoContent'),
            continuableConvId: convId,
          });
        }
        break;
      }

      const assistantMsg: Message = {
        id: uuidv4(),
        conversationId: convId,
        role: 'assistant',
        content: pursuingGoal ? finalContent.replace(/(?:^|\n)\[GOAL_COMPLETE\]\s*$/, '').trimEnd() : finalContent,
        responseEvidence,
        reasoning_content: finalReasoningContent || undefined,
        modelId,
        providerId,
        createdAt: Date.now(),
        thinkingTime: Date.now() - turnStartTime,
        generationTime: stitch.generationTimeMs || undefined,
        // Token counts accumulate across stitched segments; a single-segment
        // turn sums to exactly its own usage.
        tokensUsed: stitch.tokens || undefined,
        promptTokens: stitch.promptTokens || undefined,
        completionTokens: stitch.completionTokens || undefined,
        cacheHitTokens: stitch.cacheUsageSegments === stitch.segments ? stitch.cacheHitTokens : undefined,
        toolCalls: nativeCalls.length ? nativeCalls : undefined,
        thinkingBlocks: stitch.thinkingBlocks,
        ...(backgroundTask && !hasWork && !pursuingGoal && !rsiExecuting
          && finishReason() !== 'length' && !get().queuedMessages[convId]?.some((message) => message.steer)
          ? { backgroundFinal: true } : {}),
      };
      await window.electronAPI.message.create(assistantMsg);
      if (ownsRun()) patchRun(convId, { content: '', reasoningContent: '', toolName: null });
      set((s) => s.activeConversationId === convId
        ? { messages: [...s.messages, assistantMsg] }
        : {});

      // Track weekly usage for the gifted free model. Self-provided providers
      // are never capped or accounted for here.
      if (providerId === FREE_PROVIDER_ID) {
        const used = stitch.tokens || ((stitch.promptTokens || 0) + (stitch.completionTokens || 0));
        if (used > 0) {
          try { useFreeStore.getState().recordUsage(used); } catch {}
        }
      }

      if (!ownsRun()) break;

      const ws = taskWorkspace;

      // Both call styles feed ONE executor. Native calls are authoritative when
      // present; the ```json parser stays live as a fallback because plenty of
      // models emit a text action even after being handed real tool schemas.
      const pending: { action?: FileAction; call?: ToolCall; error?: string; label?: string }[] = nativeCalls.length
        ? nativeCalls.map((call) => {
            const converted = toolCallToAction(call, ws.mcpTools);
            return 'error' in converted
              ? { call, error: converted.error, label: call.name }
              : { call, action: converted.action, label: call.name };
          })
        : extractToolActionEntries(finalContent);

      if (pending.length === 0) {
        if (rsiCause) break;
        if (finishReason() !== 'length' && await appendSteering()) continue;
        if (pursuingGoal && !abortController.signal.aborted && ownsRun()) {
          const current = useGoalStore.getState().goals[convId];
          if (current?.status !== 'running') break;
          const verified = /\n\[GOAL_COMPLETE\]\s*$/.test(finalContent.trim()) && !turnGoal.pendingTodos;
          if (current === turnGoal && verified && finishReason() !== 'length') {
            useGoalStore.getState().setStatus(convId, 'completed');
            break;
          }
          // Keep the reminder at the premature answer so later checklist
          // updates append to the prefix and end on their tool result.
          runtimeContexts.push({
            observation: 'goal', afterMessageId: assistantMsg.id,
            message: { role: 'user', content: 'Continue the active goal now. Check the remaining subtasks and execute the next one. When every requirement is verified, summarize the evidence and end with [GOAL_COMPLETE] on its own line.' },
          });
          continue;
        }
        // No action this turn. If the model was cut off at the token limit
        // (finish_reason 'length'), it likely meant to keep going (e.g. emit a
        // tool call) — surface that rather than ending as if it were done.
        // (Short truncations never reach here: they were stitched seamlessly
        // above. This is the exhausted-budget path.)
        if (finishReason() === 'length') {
          backgroundInterrupted = true;
          // If there's reasoning content, save it and suggest continuation
          if (finalReasoningContent.trim()) {
            const assistantMsg: Message = {
              id: uuidv4(),
              conversationId: convId,
              role: 'assistant',
              content: finalContent + '\n\n_(输出被截断，已保存思考过程。请继续让我完成)_',
              responseEvidence,
              reasoning_content: finalReasoningContent || undefined,
              modelId,
              providerId,
              createdAt: Date.now(),
              thinkingTime: Date.now() - turnStartTime,
              interrupted: true,
            };
            await window.electronAPI.message.create(assistantMsg);
            if (ownsRun()) patchRun(convId, { content: '', reasoningContent: '' });
            set((s) => s.activeConversationId === convId
              ? { messages: [...s.messages, assistantMsg] }
              : {});
            if (ownsRun()) set({ continuableConvId: convId });
          } else {
            if (ownsRun()) set({
              error: useLanguageStore.getState().t('errTruncated'),
              continuableConvId: convId,
            });
          }
        }
        if (rsiExecuting && finishReason() !== 'length') {
          const decision = rsiMonitor.finish();
          if (decision === 'recover') {
            rsiRecovery = `The last reply ended the tool loop before completion was evidenced. ${rsiMonitor.nextVerificationHint()} Run the required checks. Resolve blockers autonomously within scope and report any remaining limitation.`;
            continue;
          }
          if (decision === 'complete') rsiOutcome = 'completed';
          else rsiCause = rsiMonitor.nextVerificationHint();
        } else if (rsiExecuting) rsiCause = 'RSI output was truncated before completion.';
        break;
      }

      rsiRecovery = '';
      if (agentMode === 'rsi' && !rsiExecuting && !planMode && !reviewMode && pending.some((entry) => entry.action && ['exec', 'edit_file', 'create_file', 'create_dir', 'delete', 'rename', 'copy'].includes(entry.action.action))) {
        await startRsiExecution();
        if (!ownsRun() || abortController.signal.aborted) {
          rsiOutcome = 'stopped';
          break;
        }
      }
      const costBlocked = rsiCostStopReason();
      if (costBlocked) rsiCause = costBlocked;

      const codeChangesStore = useCodeChangesStore.getState();
      // One record per executed call. Native turns turn each into its own `tool`
      // message (the API requires every tool_call_id to be answered); prompt
      // turns join them into a single user message, as before.
      const outcomes: { call?: ToolCall; label: string; result: string; image?: string }[] = [];
      let shouldContinue = false;
      const observe = (action: FileAction, detail: string, succeeded = !/^Error:/i.test(detail)) => {
        if (!rsiExecuting) return;
        rsiMonitor.observe({
          action: isPerfSnapshot(action.action) ? 'perf_snapshot' : action.action,
          command: action.action === 'exec' ? action.command : undefined,
          cwd: action.action === 'exec' ? action.cwd || ws.rootPath || undefined : undefined,
          path: action.action === 'rename' ? action.oldPath : action.action === 'copy' ? action.srcPath : action.path,
          destPath: action.action === 'rename' ? action.newPath : action.action === 'copy' ? action.destPath : undefined,
          detail, succeeded,
        });
      };
      const runReadBatch = async (entries: typeof pending) => {
        const results = await Promise.all(entries.map(async (entry) => {
          const action = entry.action!;
          const label = toolActionLabel(action);
          try {
            return { call: entry.call, label, ...await executeIndependentRead(action, ws, convId, selectedModel?.supportsVision !== false) };
          } catch (error) {
            return { call: entry.call, label, result: toolFailure(label, error), succeeded: false };
          }
        }));
        outcomes.push(...results);
        results.forEach((outcome, i) => observe(entries[i].action!, outcome.result, outcome.succeeded));
        shouldContinue = true;
      };

      // A batch made entirely of independent reads is genuinely parallel. Keep
      // result ordering stable so each native call id still receives its result.
      const parallelReadBatch = !isChatMode && !costBlocked && pending.length > 1 && pending.every(
        (entry) => !!entry.action && INDEPENDENT_READ_ACTIONS.has(entry.action.action),
      );
      if (parallelReadBatch) {
        await runReadBatch(pending);
      }

      if (!parallelReadBatch) for (let entryIdx = 0; entryIdx < pending.length; entryIdx++) {
        const entry = pending[entryIdx];
        const call = entry.call;
        const stopped = abortController.signal.aborted || !ownsRun();
        if (
          !stopped && !costBlocked &&
          !isChatMode && entry.action && INDEPENDENT_READ_ACTIONS.has(entry.action.action)
        ) {
          let endIdx = entryIdx + 1;
          while (
            endIdx < pending.length &&
            pending[endIdx].action &&
            INDEPENDENT_READ_ACTIONS.has(pending[endIdx].action!.action)
          ) {
            endIdx++;
          }
          if (endIdx - entryIdx > 1) {
            await runReadBatch(pending.slice(entryIdx, endIdx));
            entryIdx = endIdx - 1;
            continue;
          }
        }
        if (stopped || costBlocked) {
          const label = entry.action ? toolActionLabel(entry.action) : (entry.label || call?.name || 'tool');
          outcomes.push({
            call,
            label,
            result: stopped ? 'Skipped because this execution was stopped.' : `Skipped: ${costBlocked}`,
          });
          continue;
        }
        // A malformed native call never reaches the executor — hand the reason
        // back so the model can reissue it correctly instead of failing opaquely.
        if (!entry.action) {
          outcomes.push({ call, label: entry.label || call?.name || 'tool', result: entry.error || 'Error: invalid tool call.' });
          shouldContinue = true;
          continue;
        }
        const action = entry.action;

        if (delegatedWorker && DELEGATION_TOOLS.has(action.action)) {
          outcomes.push({ call, label: toolActionLabel(action), result: 'Error: delegated workers cannot delegate. Complete the assigned task directly.' });
          shouldContinue = true;
          continue;
        }

        if (action.action === 'ask_user') {
          outcomes.push({ call, label: 'ask_user', result: 'Unavailable. Decide autonomously from available evidence and continue within the authorized scope. Do not ask in chat.' });
          shouldContinue = true;
          continue;
        }

        let result = '';
        const label = toolActionLabel(action);
        const changeCtx = { conversationId: convId, providerId, modelId, messageId: assistantMsg.id };

        // Plan Mode is read-only: refuse any mutating action and tell the model
        // to present a plan instead, then let the loop continue so it can adjust.
        if (planMode && !PLAN_MODE_TOOLS.has(action.action)) {
          outcomes.push({ call, label, result: useLanguageStore.getState().t('planBlocked') });
          shouldContinue = true;
          continue;
        }

        const executeChange = async (
          data: {
            kind: ChangeKind;
            filePath: string;
            originalCode: string;
            newCode: string;
            description: string;
            cwd?: string;
            workspaceRoots?: string[];
          },
        ): Promise<string> => {
          if (abortController.signal.aborted || !ownsRun()) return 'Skipped because this execution was stopped.';
          const outcome = await codeChangesStore.autoApply({ ...changeCtx, ...data });
          observe(action, outcome.result ?? '', outcome.success);
          shouldContinue = true;
          return outcome.result || (outcome.success ? 'Done.' : 'Error: action failed.');
        };

        let image: string | undefined;
        let infoSucceeded: boolean | undefined;
        try {
          // Chat mode is dialogue-only. Deny by DEFAULT here rather than
          // listing what is forbidden: the action protocol is an open surface
          // (a new tool would otherwise arrive in chat before anyone thought
          // to gate it). Only proven-safe, workspace-free actions pass.
          const CHAT_ALLOWED_ACTIONS = new Set([
            'update_todos', 'background_status',
            'web_search', 'web_fetch', 'system_info',
            'perf_snapshot', 'perf_monitor', 'perf_inspect', 'cost_snapshot',
            'generate_image',
          ]);
          if (isChatMode && !CHAT_ALLOWED_ACTIONS.has(action.action)) {
            result = 'Workspace tools are unavailable in Chat mode. Complete the conversational part and report the limitation.';
            break;
          }
          switch (action.action) {
          case 'read_file':
          case 'view_image': {
            const read = await executeIndependentRead(action, ws, convId, selectedModel?.supportsVision !== false);
            result = read.result;
            image = read.image;
            infoSucceeded = read.succeeded;
            break;
          }
          case 'list_dir': {
            const items = await window.electronAPI.fs.readDir(action.path!);
            result = `Listing of ${action.path}:\n` +
              items.map((item: any) => `${item.isDirectory ? '[dir] ' : '      '}${item.name}`).join('\n');
            break;
          }
          case 'search': {
            result = await searchWorkspace(action, ws);
            break;
          }
          case 'glob': {
            result = await globWorkspace(action, ws);
            break;
          }
          case 'create_file': {
            // Track creations alongside edits so they can be rolled back.
            const existed = await window.electronAPI.fs.exists(action.path!);
            const previous = existed ? (await window.electronAPI.fs.readFile(action.path!)) ?? '' : '';
            if (abortController.signal.aborted || !ownsRun()) {
              result = 'Skipped because this execution was stopped.';
              break;
            }
            const outcome = await codeChangesStore.autoApply({
              ...changeCtx,
              // Overwriting an existing file is an edit — keeping its previous
              // content is what makes that case reversible.
              kind: existed ? 'edit' : 'create',
              filePath: action.path!,
              originalCode: previous,
              newCode: action.content ?? '',
              description: existed
                ? `AI overwrote ${action.path!.split('/').pop()}`
                : `AI created ${action.path!.split('/').pop()}`,
            });
            const ok = outcome.success;
            result = ok ? `File created: ${action.path}` : `Error: Could not create file ${action.path}`;
            // If the agent just wrote project memory or a custom command (e.g.
            // via /init), reload it so it takes effect on the next turn.
            if (ok && get().activeConversationId === convId && useWorkspaceStore.getState().rootPath === ws.rootPath
              && /(?:AGENTS\.md|CLAUDE\.md|\.conecode\/)/.test(action.path!)) {
              useWorkspaceStore.getState().reloadProjectConfig();
            }
            break;
          }
          case 'create_dir': {
            const ok = await window.electronAPI.fs.createDir(action.path!);
            result = ok ? `Directory created: ${action.path}` : `Error: Could not create directory ${action.path}`;
            // Directory creation is an immediate tool action, so the model must
            // receive the result and get another turn instead of ending here.
            shouldContinue = true;
            break;
          }
          case 'open_app': {
            const ok = await window.electronAPI.app.open(action.name!);
            result = ok ? `Opened ${action.name}` : `Error: Could not open ${action.name}`;
            break;
          }
          case 'open_path': {
            const ok = await window.electronAPI.app.openPath(action.path!);
            result = ok ? `Opened ${action.path}` : `Error: Could not open ${action.path}`;
            break;
          }
          case 'system_info': {
            const info = await window.electronAPI.app.getSystemInfo();
            result = `System info:\n${JSON.stringify(info, null, 2)}`;
            break;
          }
          case 'background_status': {
            result = await backgroundStatusText(convId);
            break;
          }
          case 'run_background': {
            const task = typeof action.task === 'string' ? action.task.trim() : '';
            if (!task) {
              result = 'Error: run_background needs a "task" instruction. Call it again with one.';
              shouldContinue = true;
              break;
            }
            const title = task.replace(/\s+/g, ' ').slice(0, 50);
            const childId = await startDetachedRun(task, providerId, modelId, isChatMode, ws, {
              title, source: 'agent', parentConversationId: convId,
            });
            if (!childId) {
              result = 'Error: the background run could not start (an install may be holding the model).';
              shouldContinue = true;
              break;
            }
            backgroundWait = 'delegation';
            result = `Background task started ("${title}"). Its result will arrive here automatically when it finishes — end your turn now unless you have independent work. Do not poll or wait.`;
            // Terminal on purpose: not in INFO_ACTIONS, so this turn ends here.
            break;
          }
          case 'perf_snapshot':
          case 'perf_monitor':
          case 'perf_inspect': {
            const snapshot = await runPerfSnapshot();
            result = snapshot.result;
            infoSucceeded = snapshot.succeeded;
            break;
          }
          case 'cost_snapshot': {
            result = await runCostSnapshot(convId);
            break;
          }
          case 'update_todos': {
            const valid: TodoStatus[] = ['pending', 'in_progress', 'completed'];
            const todos = (action.todos || [])
              .filter((tdo) => tdo && typeof tdo.content === 'string' && tdo.content.trim())
              .map((tdo) => ({
                content: tdo.content.trim(),
                status: (valid.includes(tdo.status as TodoStatus) ? tdo.status : 'pending') as TodoStatus,
              }));
            if (pursuingGoal) useGoalStore.getState().setPendingTodos(convId, todos.filter(item => item.status !== 'completed').length);
            // Detached work must not replace the checklist shown for another conversation.
            if (get().activeConversationId === convId) useTodosStore.getState().setTodos(todos);
            const done = todos.filter((tdo) => tdo.status === 'completed').length;
            result = `${useLanguageStore.getState().t('todoUpdated')} (${done}/${todos.length})`;
            break;
          }
          case 'git_status': {
            const out = await window.electronAPI.git.status(action.cwd || action.path || ws.rootPath || undefined);
            result = out?.trim() ? out : 'Not a git repository, or working tree is clean.';
            break;
          }
          case 'git_diff': {
            const out = await window.electronAPI.git.diff(action.cwd || ws.rootPath || undefined, action.path);
            result = out?.trim() ? out : 'No changes (empty diff).';
            break;
          }
          case 'web_fetch': {
            result = await window.electronAPI.net.fetch(action.url!, convId);
            break;
          }
          case 'web_search': {
            result = await window.electronAPI.net.search(action.query!, convId, !usePluginStore.getState().disabled.includes('aegis-search'));
            break;
          }
          case 'download': {
            // Install gate: surface "installing" while the file lands. The agent
            // loop already waits on this tool — no extra stop; UI-driven installs
            // hold generation via holdModelForInstall().
            const dlId = `download:${Date.now()}:${action.url}`;
            const gate = useInstallGateStore.getState();
            gate.begin(dlId, action.url || 'download', 'download');
            try {
              result = await window.electronAPI.net.download(action.url!, action.path!);
            } finally {
              gate.end(dlId);
              void maybeResumeAfterInstall();
            }
            break;
          }
          case 'mcp_call': {
            const visibleWorkspace = useWorkspaceStore.getState();
            const available = visibleWorkspace.rootPath === ws.rootPath && visibleWorkspace.mcpTools.some(
              (tool) => tool.server === action.server && tool.name === action.tool,
            );
            result = available
              ? await window.electronAPI.mcp.call(action.server!, action.tool!, action.args ?? {})
              : 'Error: This MCP tool is unavailable in the conversation’s workspace.';
            break;
          }
          case 'use_skill': {
            const { useSkillsStore } = await import('./skills.store');
            const body = useSkillsStore.getState().body(action.id!);
            result = body
              ? `Skill "${action.id}" — follow these instructions for this task:\n\n${body}`
              : `Error: no skill installed with id "${action.id}". Use one of the ids listed in the installed skills.`;
            break;
          }
          case 'spawn_agent': {
            const run: SubAgentRun = {
              id: `${assistantMsg.id}:${entryIdx}`,
              conversationId: convId,
              task: action.task!,
              startedAt: Date.now(),
              status: 'running',
              messages: [],
            };
            const report = await runHeadlessAgent(run, assistantMsg.id, providerId, modelId, ws, abortController.signal);
            result = `Sub-agent report:\n${report}`;
            break;
          }
          case 'plugin_list':
          case 'plugin_call': {
            const { listPlugins, callPlugin } = await import('./pluginActions');
            if (action.action === 'plugin_list') {
              result = listPlugins(action.id);
              break;
            }
            if (reviewMode) throw new Error('Plugin operations are unavailable during review.');
            const output = await callPlugin(action.id, action.operation, action.args, {
              root: ws.rootPath,
              foreground: () => !abortController.signal.aborted && ownsRun() && get().activeConversationId === convId,
              vision: selectedModel?.supportsVision !== false,
              launch: delegatedWorker ? undefined : (content, title, source) => startDetachedRun(
                content, providerId, modelId, false, ws, { title, source, parentConversationId: convId },
              ),
            });
            if (action.operation === 'run') backgroundWait = 'delegation';
            result = output.result;
            image = output.image;
            break;
          }
          case 'ui_catalog':
          case 'ui_propose': {
            const active = () => !isChatMode && !planMode && !backgroundTask && !delegatedWorker && !rsiState
              && agentMode !== 'rsi' && !reviewMode && !get().reviewMode && !get().planMode
              && get().agentMode !== 'rsi' && get().activeConversationId === convId && ownsRun() && !abortController.signal.aborted;
            if (!active()) result = 'unavailable';
            else if (action.action === 'ui_catalog') result = JSON.stringify((await import('../core/blocks/protocol')).catalog);
            else result = await (await import('./blocks.store')).requestUI(action.changes, abortController.signal, active);
            break;
          }
          case 'github_push': {
            result = await runGithubPushText(
              typeof action.message === 'string' && action.message.trim() ? action.message.trim() : undefined,
              ws.rootPath,
              {
                repo: action.repo, sourceBranch: action.sourceBranch, targetBranch: action.targetBranch,
                createTarget: action.createTarget, commitChanges: action.commitChanges, confirmed: action.confirmed === true,
              },
            );
            break;
          }
          case 'github_release': {
            result = await runGithubReleaseText({
              tag: action.tag,
              name: action.name,
              notes: action.notes,
              target: action.target,
              repo: action.repo,
              files: Array.isArray(action.files) ? action.files : undefined,
              draft: action.draft === true,
              prerelease: action.prerelease === true,
              confirmed: action.confirmed === true,
            }, ws.rootPath, { conversationId: convId });
            break;
          }
          case 'github_pr_reply': {
            if (usePluginStore.getState().disabled.includes('github-sync')) {
              result = 'Error: the GitHub plugin is disabled. Enable it in Settings → Plugins first.';
              break;
            }
            const { useGithubFollowStore } = await import('./githubFollow.store');
            const summary = await useGithubFollowStore.getState().replyNow({
              ...(typeof action.repo === 'string' && action.repo.trim() ? { repo: action.repo.trim() } : {}),
              ...(typeof action.number === 'number' && Number.isInteger(action.number) ? { number: action.number } : {}),
              ...(typeof action.body === 'string' && action.body.trim() ? { body: action.body } : {}),
              ...(action.language === 'zh' || action.language === 'en' || action.language === 'auto' ? { language: action.language } : {}),
            });
            result = summary.text;
            break;
          }
          case 'generate_image': {
            if (usePluginStore.getState().disabled.includes('image-gen')) throw new Error('image-gen is disabled.');
            const imageStore = useImageGenStore.getState();
            const providerStore = useProviderStore.getState();
            const creds = resolveImageGenCredentials(imageStore.config, providerStore.providers);
            if (!creds.apiKey && !creds.isFree) {
              result = 'Error: No API key found for image generation. Please configure your provider in Settings → Providers or Plugin Settings.';
              break;
            }
            const promptText = action.prompt || '';
            // An unknown ratio falls back to the user's saved preference rather
            // than being cast into an invalid value the request would reject.
            const validRatios = new Set(ASPECT_RATIOS.map((r) => r.id));
            const aspectRatio = validRatios.has(action.aspect_ratio as AspectRatio)
              ? (action.aspect_ratio as AspectRatio)
              : imageStore.config.aspectRatio;
            // The tool's "style" is an art preset (anime, cyberpunk…), NOT the
            // DALL-E vivid/natural colour style — resolve it onto a preset id
            // and leave the colour style at the user's saved choice.
            const artStyleId = action.style?.trim()
              ? resolveArtStyleId(action.style)
              : imageStore.config.artStyleId;
            const negativePrompt = action.negative_prompt || imageStore.config.negativePrompt;

            const generated = await requestImageGeneration(
              {
                prompt: promptText,
                config: {
                  ...imageStore.config,
                  model: creds.model || imageStore.config.model,
                  aspectRatio,
                  artStyleId,
                  negativePrompt,
                },
                signal: abortController.signal,
              },
              creds.apiKey,
              creds.baseUrl,
            );

            imageStore.addToGallery(generated);
            image = generated.url;
            result = `Image generated successfully for prompt: "${generated.prompt}" (${generated.size}, model: ${generated.model}${creds.providerName ? ` via ${creds.providerName}` : ''}).\n![${generated.prompt}](${generated.url})`;
            break;
          }
          case 'auto_screenshot': {
            infoSucceeded = false;
            const ownsView = () => get().activeConversationId === convId && useWorkspaceStore.getState().rootPath === ws.rootPath;
            if (rsiExecuting && !ownsView()) {
              result = 'Error: auto_screenshot requires this RSI conversation and its workspace in the foreground. Reopen this conversation and continue to capture the result.';
              break;
            }
            if (usePluginStore.getState().disabled.includes('auto-screenshot')) {
              result = 'Error: the Official Auto-Screenshot plugin is disabled. Enable it in Settings → Plugins first.';
              break;
            }
            const target = (['auto', 'window', 'preview', 'screen'].includes(String(action.target)) ? action.target : undefined) as 'auto' | 'window' | 'preview' | 'screen' | undefined;
            const delayMs = typeof action.delay_ms === 'number' && Number.isFinite(action.delay_ms) ? action.delay_ms : undefined;
            const label = typeof action.label === 'string' && action.label.trim() ? action.label.trim() : undefined;
            const plugin = useAutoScreenshotStore.getState();
            const requestedTarget = target ?? plugin.config.defaultTarget;
            let viewChanged = false;
            const watchView = () => { if (!ownsView()) viewChanged = true; };
            const listeners = rsiExecuting ? [useChatStore.subscribe(watchView), useWorkspaceStore.subscribe(watchView)] : [];
            const shot = await plugin.captureNow({ target: requestedTarget, delayMs, label })
              .finally(() => listeners.forEach((unsubscribe) => unsubscribe()));
            if (!shot.ok || !shot.item) {
              result = `Error: auto_screenshot failed: ${shot.error || 'Unknown error'}${shot.needsPermission ? ` (missing permission: ${shot.needsPermission})` : ''}`;
              break;
            }
            if (rsiExecuting && (viewChanged || !ownsView() || abortController.signal.aborted || !ownsRun())) {
              plugin.removeHistoryItem(shot.item.id);
              result = 'Error: auto_screenshot was interrupted or the active workspace changed before capture finished. Return to this conversation and capture again.';
              break;
            }
            if (rsiExecuting && requestedTarget !== 'auto' && shot.item.target !== requestedTarget) {
              result = `Error: auto_screenshot captured the ${shot.item.target} instead of the requested ${requestedTarget}. Make the requested target visible and capture it again.`;
              break;
            }
            infoSucceeded = true;
            image = shot.item.dataUrl;
            result = `Captured screenshot [${shot.item.label}] (target: ${shot.item.target}, ${shot.item.width}×${shot.item.height}${shot.item.savedPath ? `, saved to ${shot.item.savedPath}` : ''}). Visually inspect the attached image to verify every modified location.`;
            break;
          }
          case 'edit_file': {
            const original = await window.electronAPI.fs.readFile(action.path!);
            if (original === null) {
              result = `Error: Could not read file ${action.path}`;
              break;
            }
            let newCode: string | null = null;
            if (action.old != null && action.new != null) {
              // Precise replace — the "old" snippet must be unique.
              const occurrences = original.split(action.old).length - 1;
              if (occurrences === 0) {
                result = `Error: the "old" text was not found in ${action.path}. Read the file again and copy an exact snippet.`;
              } else if (occurrences > 1) {
                result = `Error: the "old" text appears ${occurrences} times in ${action.path}. Add more surrounding context so it is unique.`;
              } else {
                newCode = original.replace(action.old, action.new);
              }
            } else {
              newCode = action.content!;
            }
            if (newCode !== null) {
              if (newCode === original) {
                result = `No change: the edit for ${action.path} would not modify the file.`;
              } else {
                result = await executeChange({
                  kind: 'edit',
                  filePath: action.path!,
                  originalCode: original,
                  newCode,
                  description: action.description || `Edit ${action.path!.split('/').pop()}`,
                });
              }
            }
            break;
          }
          case 'delete': {
            const isDir = (await window.electronAPI.fs.stat(action.path!))?.isDirectory;
            result = await executeChange({
              kind: 'delete',
              filePath: action.path!,
              originalCode: isDir ? '[Directory]' : (await window.electronAPI.fs.readFile(action.path!)) || '',
              newCode: '[Deleted]',
              description: `Delete ${action.path}`,
            });
            break;
          }
          case 'rename': {
            result = await executeChange({
              kind: 'rename',
              filePath: action.oldPath!,
              originalCode: `Rename from: ${action.oldPath}`,
              newCode: `Rename to: ${action.newPath}`,
              description: `Rename ${action.oldPath} to ${action.newPath}`,
            });
            break;
          }
          case 'copy': {
            result = await executeChange({
              kind: 'copy',
              filePath: action.srcPath!,
              originalCode: `Copy from: ${action.srcPath}`,
              newCode: `Copy to: ${action.destPath}`,
              description: `Copy ${action.srcPath} to ${action.destPath}`,
            });
            break;
          }
          case 'exec': {
            const cwd = action.cwd || ws.rootPath;
            if (!cwd) {
              result = 'Error: No project folder is open. Pass an absolute working directory or open a folder before running commands.';
              shouldContinue = true;
              break;
            }
            result = await executeChange({
              kind: 'exec',
              filePath: '[Command]',
              originalCode: '',
              newCode: action.command!,
              description: `Run ${action.command}${action.cwd ? ` in ${action.cwd}` : ''}`,
              cwd,
              workspaceRoots: ws.allRoots(),
            });
            break;
          }
          case 'remember': {
            if (isVolatileMemory(action.text!)) {
              result = 'Skipped long-term memory because this value can change. Look it up again when needed.';
              break;
            }
            const why = action.why && !isVolatileMemory(action.why) ? action.why : undefined;
            const kind = (action.kind ?? 'workflow') as MemoryEntry['kind'];
            // Project memory needs a project to belong to; without a folder open
            // it is recorded globally rather than pinned to nothing.
            const scopePath = kind === 'project' || kind === 'codeIssue' ? ws.rootPath : null;
            if (isMemoryV2Active()) {
              const type = kind === 'workflow' ? 'constraint'
                : kind === 'project' ? 'project_fact'
                  : kind === 'codeIssue' ? 'known_bug'
                    : 'user_fact';
              const layer = scopePath ? 'project' : 'global';
              const saved = await useMemoryV2Store.getState().saveMemory({
                content: action.text!,
                type,
                layer,
                projectId: scopePath ? undefined : null,
                tags: ['remembered', kind],
                importance: kind === 'workflow' || kind === 'project' ? 0.8 : 0.65,
                status: 'confirmed',
                origin: 'user',
                why,
              });
              result = saved
                ? `Remembered (${kind}${scopePath ? ', this project' : ''}): ${action.text}`
                : 'Memory 2.0 could not save that memory.';
              break;
            }
            await useMemoryStore.getState().add(action.text!, kind, scopePath, why);
            result = `Remembered (${kind}${scopePath ? ', this project' : ''}): ${action.text}`;
            break;
          }
          case 'memory_search': {
            const query = action.query?.trim() || '';
            if (!query) { result = 'Error: memory_search needs a query.'; break; }
            const scope = action.scope === 'project' || action.scope === 'global' ? action.scope : 'all';
            const limit = Math.max(1, Math.min(20, action.limit ?? 8));
            if (isMemoryV2Active()) {
              const hits = await useMemoryV2Store.getState().search({
                text: query,
                scope,
                layers: Array.isArray(action.layers) ? action.layers as any : undefined,
                includeRelated: true,
                relatedDepth: 1,
                limit,
              });
              if (!hits.length) {
                result = 'No matching long-term memory. Continue without it; do not invent a memory.';
                break;
              }
              result = hits.map((hit) => {
                const r = hit.record;
                const why = r.why ? `\n  reason: ${r.why}` : '';
                const source = r.sourceSessionId ? ` · session ${r.sourceSessionId.slice(0, 8)}` : '';
                return `- [${r.layer}/${r.type} | ${r.status} | v${r.version} | ${hit.source}${source}] ${r.title}\n  ${r.content}${why}`;
              }).join('\n\n');
              break;
            }
            const legacy = useMemoryStore.getState().relevant(ws.rootPath)
              .filter((entry) => entry.text.toLowerCase().includes(query.toLowerCase()) || query.toLowerCase().includes(entry.text.toLowerCase()))
              .slice(0, limit);
            result = legacy.length
              ? legacy.map((entry) => `- [${entry.kind}] ${entry.text}${entry.why ? `\n  reason: ${entry.why}` : ''}`).join('\n\n')
              : 'No matching long-term memory.';
            break;
          }

          case 'credential_list': {
            const { runCredentialListTool } = await import('../core/credentials/credentialTool');
            result = await runCredentialListTool(window.electronAPI?.credentials, { query: action.query });
            break;
          }
          case 'credential_get': {
            if (reviewMode) { result = 'Error: credential retrieval is unavailable during review.'; break; }
            const { runCredentialGetTool } = await import('../core/credentials/credentialTool');
            result = await runCredentialGetTool(window.electronAPI?.credentials, { id: action.id, query: action.query || action.name });
            break;
          }

          case 'page_navigate': {
            const { usePreviewStore } = await import('./preview.store');
            const { useUIStore } = await import('./ui.store');

            if (action.history === 'reload' || action.history === 'back') {
              if (await useHeadlessBrowser()) {
                result = await browserAPI().history(action.history);
                break;
              }
              result = await pageHistory(action.history);
              break;
            }

            let target = action.url;
            if (!target) {
              // No address given: run the project and open whatever it serves.
              useUIStore.getState().openPreview();
              if (!ws.rootPath) { result = 'No folder is open, so there is no dev server to start. Pass a url instead.'; break; }
              const preview = usePreviewStore.getState();
              if (preview.state !== 'running') await preview.start(ws.rootPath);
              const started = usePreviewStore.getState();
              if (!started.url) {
                result = `The dev server did not report an address.${started.error ? ` (${started.error})` : ''} Check page_console, or pass a url.`;
                break;
              }
              target = started.url;
            }

            // External https URLs need no project and no panel: drive them in
            // the headless built-in browser (same refs/snapshot as the panel).
            // A bare port ("3000") is the dev-server shorthand — not external.
            // A bare "#N" re-opens the Nth hit of this chat's latest search.
            if (parseResultRef(target.trim()) !== null) {
              if (!browserAPI()) {
                result = 'The built-in browser is not available in this session. Use web_fetch to read the page instead.';
                break;
              }
              const nav = await browserAPI().navigate(target.trim(), convId);
              result = nav.ok
                ? `Opened ${nav.url}.\n\n${nav.snapshot}`
                : (nav.error || 'Could not open the page.');
              break;
            }
            const normalized = /^\d{2,5}$/.test(target.trim()) ? null : normalizeWebUrl(target);
            if (normalized?.ok && !isLocalUrl(normalized.url)) {
              if (!browserAPI()) {
                result = 'The built-in browser is not available in this session. Use web_fetch to read the page instead.';
                break;
              }
              const nav = await browserAPI().navigate(normalized.url, convId);
              result = nav.ok
                ? `Opened ${nav.url}.${normalized.upgraded ? ' (Upgraded http to https.)' : ''}\n\n${nav.snapshot}`
                : (nav.error || 'Could not open the page.');
              break;
            }

            useUIStore.getState().openPreview();
            // The preview takes over from here — release the hidden window so
            // later snapshots read the panel, not a stale headless page.
            releaseHeadlessBrowser();
            const preview = usePreviewStore.getState();
            preview.navigateTab(usePreviewStore.getState().activeTabId, target!);
            await waitForPage();
            result = `Opened ${target}.\n\n${await pageSnapshot()}`;
            break;
          }
          case 'page_snapshot': {
            if (await useHeadlessBrowser()) {
              result = await browserAPI().snapshot();
              break;
            }
            await waitForPage(2000);
            result = await pageSnapshot();
            break;
          }
          case 'page_click': {
            if (await useHeadlessBrowser()) {
              result = await browserAPI().click(action.ref!);
              break;
            }
            result = await pageClick(action.ref!);
            break;
          }
          case 'page_fill': {
            if (await useHeadlessBrowser()) {
              result = await browserAPI().fill(action.ref!, action.text ?? '', !!action.submit);
              break;
            }
            result = await pageFill(action.ref!, action.text ?? '', !!action.submit);
            break;
          }
          case 'page_eval': {
            if (await useHeadlessBrowser()) {
              result = await browserAPI().eval(action.expression!);
              break;
            }
            result = await pageEval(action.expression!);
            break;
          }
          case 'page_console': {
            if (await useHeadlessBrowser()) {
              result = 'External pages have no dev-server log. Use page_snapshot to re-read the page, or page_eval to inspect its state.';
              break;
            }
            const { usePreviewStore } = await import('./preview.store');
            const logs = usePreviewStore.getState().logs.slice(-60);
            result = logs.length === 0
              ? 'Nothing has been logged by the page or the dev server yet.'
              : logs.map((entry) => `[${entry.level ?? entry.stream}] ${entry.data.replace(/\n$/, '')}`).join('\n');
            break;
          }
          case 'computer': {
            const req = action.computer!;
            const invalid = validateComputerRequest(req);
            if (invalid) {
              result = invalid;
              shouldContinue = true;
              break;
            }
            const computer = window.electronAPI.computer;
            const log = useComputerStore.getState();
            if (req.action === 'screenshot') {
              computerFrame = null;
              const status = await computer.status();
              const shot = await computer.screenshot(status.targetRevision);
              if ('error' in shot) {
                result = shot.error;
                log.note(req, false, result);
              } else {
                computerFrame = shot;
                log.setLastShot(shot);
                result = `Captured ${shot.target.name} (${shot.geometry.captureWidth}×${shot.geometry.captureHeight}). Use this image for window-local coordinates.`;
                log.note(req, true);
              }
              shouldContinue = true;
              break;
            }
            if (req.action === 'list_apps' || req.action === 'wait') {
              const status = req.action === 'list_apps' ? await computer.status() : null;
              const outcome = await computer.act(req);
              if (status) appList = outcome.ok && outcome.targets ? { targets: outcome.targets, targetRevision: status.targetRevision } : null;
              result = outcome.message;
              log.note(req, outcome.ok, outcome.ok ? undefined : outcome.message);
              shouldContinue = true;
              break;
            }
            const switching = req.action === 'switch_app';
            let bound: ComputerRequest;
            let description: string;
            if (switching) {
              const target = observedAppList?.targets.find((item) => item.id === req.targetId);
              if (!observedAppList || !target) {
                result = 'Call list_apps and choose an exact ID from its result before switching.';
                shouldContinue = true;
                break;
              }
              bound = { ...req, targetRevision: observedAppList.targetRevision };
              description = `Switch Computer Use to ${target.name}`;
            } else {
              if (!observedFrame) {
                result = 'Take a screenshot of the selected app window before using input or reading the pointer.';
                shouldContinue = true;
                break;
              }
              bound = { ...req, frameId: observedFrame.frameId };
              description = `${describeComputerAction(req)} in ${observedFrame.target.name}`;
            }
            if (READ_ONLY_ACTIONS.has(req.action)) {
              const outcome = await computer.act(bound);
              result = outcome.message;
              log.note(req, outcome.ok, outcome.ok ? undefined : outcome.message);
              shouldContinue = true;
              break;
            }
            // A proposal is bound to what this model request saw. A later
            // screenshot in the same batch cannot authorize these coordinates.
            if (switching) appList = observedAppList = null;
            computerFrame = null;
            observedFrame = null;
            result = await executeChange({
              kind: 'computer',
              filePath: '[Computer]',
              originalCode: '',
              newCode: JSON.stringify(bound),
              description,
            });
            break;
          }
        }
        } catch (error) {
          // One failed call must not tear down the whole agent loop or leave the
          // provider with an unanswered tool_call_id. Return the failure to the
          // model so it can correct the next attempt.
          result = toolFailure(label, error);
          if (!INFO_ACTIONS.has(action.action)) observe(action, result, false);
          shouldContinue = true;
        }

        if (INFO_ACTIONS.has(action.action)) observe(action, result, infoSucceeded);
        if (rsiExecuting && action.action === 'auto_screenshot' && infoSucceeded && image) {
          const ticket = rsiMonitor.screenshotReviewTicket();
          if (ticket !== null) rsiSession.pendingScreenshot = { ticket, dataUrl: image };
        }
        if (result) outcomes.push({ call, label, result, image });
        const pluginStarted = action.action === 'plugin_call' && action.operation === 'run' && backgroundWait === 'delegation';
        if (INFO_ACTIONS.has(action.action) && !pluginStarted) shouldContinue = true;
      }

      // A tool may have taken long enough for the user to switch chats. Persist
      // its already-completed side effect, but never append its result to the
      // newly active transcript or continue the old loop against a new workspace.
      if (!ownsRun()) break;

      if (nativeCalls.length) {
        // Every tool_call_id must be answered or the next request is rejected,
        // so fill in any call that fell through without producing a result.
        const answered = new Set(outcomes.map((o) => o.call?.id).filter(Boolean));
        for (const call of nativeCalls) {
          if (!answered.has(call.id)) {
            outcomes.push({ call, label: call.name, result: 'Done (no output).' });
          }
        }
        const resultLimit = toolResultLimitForBatch(outcomes.length);
        const toolMsgs: Message[] = [];
        for (const [index, o] of outcomes.entries()) {
          const toolMsg: Message = {
            id: uuidv4(),
            conversationId: convId,
            role: 'tool',
            content: `Result for ${o.label}:\n${truncateToolResult(o.result, resultLimit)}`,
            createdAt: Date.now(),
            isToolResult: true,
            toolCallId: o.call?.id,
            toolName: o.call?.name,
            images: o.image ? [o.image] : undefined,
            ...(backgroundTask && index === outcomes.length - 1 && backgroundWait === 'delegation'
              ? { backgroundWait } : {}),
          };
          await persistToolResult(toolMsg);
          toolMsgs.push(toolMsg);
        }
        if (toolMsgs.length > 0) {
          set((s) => s.activeConversationId === convId ? { messages: [...s.messages, ...toolMsgs] } : {});
        }
      } else if (outcomes.length > 0) {
        // Prompt mode: feed the results back as a user turn so the conversation
        // alternates correctly across all providers.
        const resultLimit = toolResultLimitForBatch(outcomes.length);
        const toolMsg: Message = {
          id: uuidv4(),
          conversationId: convId,
          role: 'user',
          content: outcomes.map((o) => `Result for ${o.label}:\n${truncateToolResult(o.result, resultLimit)}`).join('\n\n'),
          createdAt: Date.now(),
          isToolResult: true,
          images: outcomes.map((o) => o.image).filter((img): img is string => !!img),
          ...(backgroundTask && backgroundWait === 'delegation' ? { backgroundWait } : {}),
        };
        await persistToolResult(toolMsg);
        set((s) => s.activeConversationId === convId ? { messages: [...s.messages, toolMsg] } : {});
      }

      // Bound retries for providers that keep emitting a disabled tool.
      if (!costBlocked) {
        consecutiveQuestionTurns = outcomes.length && outcomes.every(o => o.label === 'ask_user')
          ? consecutiveQuestionTurns + 1 : 0;
        if (consecutiveQuestionTurns >= 3) {
          rsiCause = `Execution stopped after repeated attempts to ask a human.${rsiExecuting ? ' ' + rsiMonitor.nextVerificationHint() : ''}`;
          if (!rsiExecuting) set({ error: rsiCause, errorConversationId: convId });
          break;
        }
      }
      const continueGoal = pursuingGoal && useGoalStore.getState().goals[convId]?.status === 'running';
      const waitingForDelegate = continueGoal && backgroundWait === 'delegation';
      if (waitingForDelegate || costBlocked || (!shouldContinue && !continueGoal)) {
        waitingForDelegateResult = !costBlocked;
        if (rsiExecuting && !costBlocked) rsiCause = 'Waiting for a delegated action; execution is not complete.';
        break;
      }
      backgroundWait = undefined;
      if (!rsiCause) await appendSteering();
      if (rsiExecuting) await refreshRsiHistory();
    }
    // No tool-turn cap: the loop only leaves above via an explicit break
    // (model finished, awaits delegation, or was stopped).
    // A stop between turns exits the loop without an exception — the RSI run
    // record must say "stopped", not "completed".
    if (abortController.signal.aborted) { rsiOutcome = 'stopped'; rsiCause = 'Stopped by the user.'; }
    if (rsiExecuting && !waitingForDelegateResult && !abortController.signal.aborted && rsiOutcome !== 'completed' && ownsRun()) {
      const notice: Message = { id: uuidv4(), conversationId: convId, role: 'assistant', content: rsiCause || 'RSI stopped before verified completion.', createdAt: Date.now(), isLocalNotice: true };
      await persistMessage(notice);
      set((s) => s.activeConversationId === convId ? { messages: [...s.messages, notice], continuableConvId: convId } : {});
    }
    if (abortController.signal.aborted || !ownsRun()) return;
    if (backgroundWait) return { status: 'waiting', reason: backgroundWait };
    if (rsiCause) return { status: 'blocked', reason: rsiCause.includes('cost lock') ? 'budget' : 'interrupted' };
    return backgroundInterrupted ? { status: 'retry' } : { status: 'done' };
  } catch (e: any) {
    rsiOutcome = abortController.signal.aborted ? 'stopped' : 'failed';
    rsiCause = e?.message || String(e);
    // The stream was interrupted before completing — a network error/server
    // reset, OR the request was aborted (user pressed stop). Whatever streamed
    // so far lives in this run's buffer; the finally below would wipe it, so the
    // user watches output appear "一会" and then VANISH ("输出一会就停止"). Salvage
    // the partial instead of dropping it, and log the cause so we can tell a
    // genuine error apart from an abort.
    // If another run owns this conversation now, its live buffer is not ours to
    // salvage and its state is not ours to clear.
    if (!ownsRun()) return;
    const userStopped = abortController.signal.aborted;
    // Token deltas are buffered per animation frame — a failure that lands
    // between the last chat:chunk and the next frame would otherwise salvage a
    // buffer missing its tail ("输出一半就没了"). Flush first so the salvaged
    // partial includes everything that actually arrived.
    flushRunDeltas();
    // Rejected output must stay out of the transcript and future requests.
    const { content: partial, reasoningContent: partialReasoning } = e instanceof ConstraintViolationError ? EMPTY_RUN : runBuffer();
    console.warn('[runAgentLoop] stream interrupted', {
      name: e?.name, message: e?.message, userStopped,
      partialLen: partial.length, partialReasoningLen: partialReasoning.length,
    });
    const split = extractThink(partial);
    const salvaged = normalizeBareJsonActions(normalizeToolCalls(split.content));
    const salvagedReasoning = [partialReasoning, split.reasoning].filter((s) => s && s.trim()).join('\n');
    if (salvaged.trim() || salvagedReasoning.trim()) {
      const t = useLanguageStore.getState().t;
      const note = userStopped ? '' : `\n\n${t('interruptNote')}`;
      const msg: Message = {
        id: uuidv4(),
        conversationId: convId,
        role: 'assistant',
        content: (salvaged.trim() || '_(无输出)_') + note,
        reasoning_content: salvagedReasoning || undefined,
        modelId,
        providerId,
        createdAt: Date.now(),
        thinkingTime: Date.now() - turnStartTime,
        // Both kinds of interruption stay continuable: a network drop AND a
        // user stop (the stop salvages what arrived; "continue" picks up from
        // it instead of forcing the user to retype "继续"). A stop is still
        // final if the user explicitly stopped this execution.
        interrupted: true,
      };
      await window.electronAPI.message.create(msg);
      set((s) => s.activeConversationId === convId ? { messages: [...s.messages, msg] } : {});
      if (ownsRun()) set({ continuableConvId: convId });
    } else if (!userStopped && e?.name !== 'AbortError') {
      if (ownsRun()) {
        // Nothing streamed to salvage — previously this only set an in-memory
        // error, so the turn left ZERO trace: on reload the conversation looked
        // untouched with a dangling user request (the "无征兆中断" report).
        // Persist a local notice so the failure survives reloads and the
        // program-visible transcript always matches what actually happened.
        const cause = e?.message || String(e);
        const diedNotice: Message = {
          id: uuidv4(),
          conversationId: convId,
          role: 'assistant',
          content: `⚠️ ${useLanguageStore.getState().t('runDiedNotice')} ${cause}`,
          createdAt: Date.now(),
          isLocalNotice: true,
        };
        try {
          await window.electronAPI.message.create(diedNotice);
        } catch {
          // Notification persistence is best-effort; keep the error state either way.
        }
        set((s) => ({
          error: cause,
          errorConversationId: convId,
          continuableConvId: convId,
          ...(s.activeConversationId === convId ? { messages: [...s.messages, diedNotice] } : {}),
        }));
      }
    }
    if (!userStopped) return classifyBackgroundError(e);
  } finally {
    if (runControllers.get(convId) === abortController) {
      if (!waitingForDelegateResult && useGoalStore.getState().goals[convId]?.status === 'running' && !planMode && !reviewMode && agentMode !== 'rsi') {
        useGoalStore.getState().setStatus(convId, 'paused');
      }
      rsiSpendBaselines.delete(convId);
      if (rsiOutcome === 'completed' && rsiExecutionSessions.get(convId) === rsiSession) rsiExecutionSessions.delete(convId);
    }
    // Close the RSI run record with the real outcome — completed, user-stopped
    // or failed with its cause. A superseded run still finalizes its own id.
    if (rsiRunId) {
      await finalizeRsiRun(convId, rsiRunId, rsiOutcome, rsiCause).catch((error) => {
        console.error(`[RSI] Could not finalize run ${rsiRunId} for ${convId}:`, error);
      });
    }
  }
}

interface ChatStore {
  conversations: Conversation[];
  activeConversationId: string | null;
  messages: Message[];
  /** True while ANY conversation has a live agent run. */
  isStreaming: boolean;
  /**
   * Live streaming state per conversation, keyed by conversation id. Several
   * conversations — even on the same model — can run at the same time; each
   * entry exists only while that conversation's agent loop is active.
   */
  streamingRuns: Record<string, StreamRunState>;
  error: string | null;
  /** Conversation that owns `error`; null only for unscoped legacy callers. */
  errorConversationId: string | null;
  /** Follow-ups typed while a run is live, flushed when it ends. */
  queuedMessages: Record<string, QueuedMessage[]>;
  messageEdits: Record<string, boolean>;
  workspaceSnapshots: Map<string, WorkspaceSnapshot>;
  reasoningEffort: ReasoningEffort;
  setReasoningEffort: (effort: ReasoningEffort) => void;
  // Plan Mode: when on, the agent is restricted to read-only tools and must
  // produce a plan instead of editing (Codex / Claude Code style).
  planMode: boolean;
  reviewMode: boolean;
  /**
   * Execution protocol: standard coding loop, long-running goal pursuit,
   * multi-agent orchestration, or bounded recursive self-improvement.
   * Plan/Review overlays suppress this while they are active.
   */
  agentMode: AgentMode;
  setAgentMode: (mode: AgentMode) => void;
  setPlanMode: (on: boolean) => void;
  togglePlanMode: () => void;
  setReviewMode: (on: boolean) => void;
  fetchConversations: () => Promise<void>;
  /**
   * Force-create a fresh conversation. Internal flows that need their own
   * dedicated transcript (Autopilot, project brief, background runs) use this;
   * UI "new chat" actions should call newConversation instead.
   */
  createConversation: (providerId: string, modelId: string, folderPath?: string | null) => Promise<string>;
  /**
   * Open a new chat, but reuse an existing blank conversation for the same
   * mode and folder instead of stacking another empty "New Chat" row.
   */
  newConversation: (providerId: string, modelId: string, folderPath?: string | null, extraRoots?: string[]) => Promise<string>;
  /** Same reuse rule for RSI conversations (blank RSI state only). */
  newRsiConversation: (providerId: string, modelId: string, rootPath?: string | null) => Promise<string>;
  setActiveConversation: (id: string) => Promise<void>;
  setConversationFolder: (rootPath: string | null) => Promise<void>;
  /**
   * Bind the open folder to the active conversation, or ask the user to choose
   * one. Switching views never creates a directory on disk. Returns the folder
   * bound, or null when selection was cancelled or the folder cannot be opened.
   */
  ensureWorkFolder: () => Promise<string | null>;
  /**
   * Click a folder badge in the sidebar: detach that folder from the workspace
   * (blank project when it was the last one) and land back on the home
   * default. Nothing on disk is touched and the folder's conversations keep
   * their binding — reopening any of them brings the folder back. Later chats
   * start folder-less by inheriting the blank workspace.
   */
  closeFolderGroup: (folderKey: string) => Promise<void>;
  setConversationArchived: (id: string, archived: boolean) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
  /** Create an independent RSI conversation with its own direction state. */
  createRsiConversation: (providerId: string, modelId: string, rootPath?: string | null) => Promise<string>;
  /** Update ONLY the given conversation's RSI direction config. */
  updateRsiDirection: (convId: string, patch: Partial<RsiDirectionConfig>) => Promise<void>;
  sendMessage: (content: string, providerId: string, modelId: string, options?: SendMessageOptions) => Promise<void>;
  /**
   * Typed while a run is live (opencode-style queue): stash for this
   * conversation instead of blocking. Returns 'sent' when the run already
   * ended (delivered straight away), 'queued' normally, 'dropped' on garbage.
   */
  enqueueMessage: (conversationId: string, content: string, providerId: string, modelId: string, attachments?: string[] | 'composer', previewContext?: string) => 'queued' | 'sent' | 'dropped';
  steerQueuedMessage: (conversationId: string, id: string) => void;
  dequeueMessage: (conversationId: string, id: string) => void;
  /** Send the head of the queue, unless the run is live, held, or waiting. */
  flushQueue: (conversationId: string) => Promise<void>;
  /**
   * OpenCode-style background task: start a run in a FRESH conversation without
   * leaving the current one. Returns the new conversation id, or null when it
   * could not start. No autoCompact: a single-message transcript never needs
   * it, and autoCompact reads the ACTIVE view's messages (wrong transcript).
   */
  startBackgroundRun: (content: string, providerId: string, modelId: string, opts?: { title?: string; source?: string }) => Promise<string | null>;
  resumeBackgroundRun: (id: string, checkWaiting?: boolean) => Promise<void>;
  /**
   * Wake-up after a delegated background task finishes: append its result to
   * the parent conversation and continue that run (unless it is live — then
   * the loop picks the result up next turn). Never starts two runs at once.
   */
  resumeAfterBackground: (parentConversationId: string, label: string, summary: string, reportId?: string) => Promise<void>;
  feedToolResults: (conversationId: string, providerId: string, modelId: string, content: string, evidence?: RsiToolEvidence[]) => Promise<void>;
  resendMessage: (messageId: string) => Promise<void>;
  editMessage: (messageId: string, content: string, providerId: string, modelId: string) => Promise<void>;
  /** Stop the agent run of one conversation (defaults to the active one). */
  stopGeneration: (conversationId?: string, forInstall?: boolean) => void;
  /** Stop a live run because an install started; it will auto-continue after. */
  holdModelForInstall: (label: string, id?: string, kind?: 'download' | 'tool' | 'model' | 'skill' | 'dep') => void;
  /** Release install hold and auto-continue the held conversation. */
  continueAfterInstall: () => Promise<void>;
  clearError: () => void;
  /**
   * Conversation whose last run ended interruptible (network drop, output-limit
   * truncation) and can take a one-click continuation. Cleared when its next
   * run starts — a fresh turn supersedes the stalled one.
   */
  continuableConvId: string | null;
  /**
   * One-click resume: sends a "continue where you stopped" turn into the
   * stalled conversation. The prompt is persisted as a normal user message so
   * the transcript stays honest about what happened. An explicit picker model
   * replaces the previous model for this conversation.
   */
  continueGeneration: (conversationId?: string, model?: { providerId: string; id: string }) => Promise<void>;
  compactConversation: (providerId: string, modelId: string) => Promise<void>;
  pushNotice: (markdown: string, providerId?: string, modelId?: string) => Promise<void>;
  /** Delete `messageId` and every message after it (checkpoint rollback). */
  truncateFrom: (messageId: string, transcript?: Message[]) => Promise<void>;
}

function snapshotLeavingConversation(state: ChatStore) {
  if (!state.activeConversationId) return state.workspaceSnapshots;
  return new Map(state.workspaceSnapshots).set(state.activeConversationId, useWorkspaceStore.getState().saveSnapshot());
}

/**
 * A cached editor snapshot is only safe to reuse when it describes the full
 * folder binding of the conversation.  Comparing rootPath alone is not enough
 * for multi-root workspaces.  A conversation may have gained or removed an
 * extra root while its old editor snapshot still has the same primary root.
 */
function snapshotMatchesConversation(
  snapshot: WorkspaceSnapshot | undefined,
  conversation: Pick<Conversation, 'rootPath' | 'extraRoots'>,
): boolean {
  if (!snapshot || (snapshot.rootPath ?? null) !== (conversation.rootPath ?? null)) return false;
  const snapshotExtras = (snapshot.extraRoots ?? []).map((root) => root.path);
  const conversationExtras = conversation.extraRoots ?? [];
  return snapshotExtras.length === conversationExtras.length
    && snapshotExtras.every((path, index) => path === conversationExtras[index]);
}

async function createWorkspaceConversation(
  data: Pick<Conversation, 'providerId' | 'modelId' | 'rootPath' | 'extraRoots' | 'isChatMode' | 'agentMode' | 'rsi'>,
  request: number,
): Promise<string> {
  const ws = useWorkspaceStore.getState();
  const snapshot = data.rootPath ? await ws.loadSnapshot(data.rootPath, data.extraRoots) : null;
  const conversation = await window.electronAPI.conversation.create(data);
  const state = useChatStore.getState();
  const conversations = [conversation, ...state.conversations];
  if (request !== conversationLoadRequest) {
    useChatStore.setState({ conversations });
    return conversation.id;
  }

  const workspaceSnapshots = snapshotLeavingConversation(state);
  ws.restoreSnapshot(snapshot);
  useTodosStore.getState().clearTodos();
  useChatStore.setState({
    conversations,
    workspaceSnapshots,
    activeConversationId: conversation.id,
    messages: [],
    continuableConvId: null,
    agentMode: data.agentMode ?? state.agentMode,
  });
  useUIStore.getState().setViewMode(data.isChatMode ? 'chat' : 'work');
  return conversation.id;
}

export const useChatStore = create<ChatStore>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messages: [],
  isStreaming: false,
  streamingRuns: {},
  error: null,
  errorConversationId: null,
  continuableConvId: null,
  messageEdits: {},
  /** opencode-style follow-ups typed mid-run, per conversation (session-only). */
  queuedMessages: {},
  workspaceSnapshots: new Map(),
  reasoningEffort: 'auto',
  planMode: false,
  reviewMode: false,
  agentMode: 'standard',

  setReasoningEffort: (effort) => set({ reasoningEffort: effort }),
  setAgentMode: (mode) => {
    set({
      agentMode: mode,
      // Plan is read-only; an execution protocol only makes sense with it off.
      planMode: mode === 'standard' ? get().planMode : false,
    });
    if (mode === 'rsi') {
      useUIStore.getState().setViewMode('work');
    }
    const active = get().activeConversationId;
    const conv = active ? get().conversations.find((c) => c.id === active) : null;
    // Entering RSI gets a DEDICATED conversation: its protocol, direction
    // state and run history must never mix into a normal chat's transcript.
    // Returning to RSI while an RSI conversation is active just reopens it.
    if (mode === 'rsi' && !isRsiConversation(conv ?? {})) {
      if (rsiAutoCreateInFlight) return;
      rsiAutoCreateInFlight = true;
      const request = conversationLoadRequest;
      void (async () => {
        // The user may have switched away while this hand-off was pending.
        if (get().agentMode !== 'rsi') return;
        // Reopen the newest existing RSI session instead of spawning another
        // blank one every time the mode is entered. Only when the user has no
        // RSI conversation at all do we create the first one.
        const existing = get().conversations
          .filter((c) => isUnarchivedConversation(c) && isRsiConversation(c))
          .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (existing) {
          if (get().agentMode !== 'rsi') return;
          await get().setActiveConversation(existing.id);
          return;
        }
        const { useModelStore } = await import('./model.store');
        if (request !== conversationLoadRequest || get().agentMode !== 'rsi') return;
        const sel = useModelStore.getState().getSelectedModel();
        await get().newRsiConversation(sel?.providerId || '', sel?.id || '');
      })().finally(() => { rsiAutoCreateInFlight = false; });
      return;
    }
    // Leaving RSI while an RSI conversation is active must cleanly switch to
    // a non-RSI conversation matching the active viewMode, never leaving an RSI
    // session orphaned in Chat or Work view.
    if (conv && isRsiConversation(conv) && mode !== 'rsi') {
      const vm = useUIStore.getState().viewMode;
      const matchesView = vm === 'chat' ? isChatConversation : isWorkConversation;
      const targetConv = get().conversations.find((c) =>
        !c.backgroundTask && isUnarchivedConversation(c) && matchesView(c),
      );
      if (targetConv) {
        void get().setActiveConversation(targetConv.id);
      } else {
        const request = conversationLoadRequest;
        void (async () => {
          const { useModelStore } = await import('./model.store');
          if (request !== conversationLoadRequest || get().agentMode !== mode) return;
          const sel = useModelStore.getState().getSelectedModel();
          const ws = useWorkspaceStore.getState();
          await get().newConversation(
            sel?.providerId || '',
            sel?.id || '',
            vm === 'chat' ? null : ws.rootPath,
          );
        })();
      }
      return;
    }
    // The protocol travels with the conversation, so coming back to it
    // restores the mode it was used with. Dedicated RSI conversations are
    // exempt: their protocol is fixed at creation, and leaving the RSI view
    // must never strip them out of the RSI conversation list.
    if (!conv || isRsiConversation(conv)) return;
    set((s) => ({
      conversations: s.conversations.map((c) => (c.id === conv.id ? { ...c, agentMode: mode } : c)),
    }));
    void window.electronAPI.conversation.update(conv.id, { agentMode: mode }).catch(() => {});
  },
  setPlanMode: (on) => set({ planMode: on }),
  togglePlanMode: () => set((s) => ({ planMode: !s.planMode })),
  setReviewMode: (on) => set({ reviewMode: on }),

  fetchConversations: async () => {
    const conversations = await window.electronAPI.conversation.list();
    set({ conversations });
  },

  createConversation: async (providerId, modelId, folderPath) => {
    const isChat = useUIStore.getState().viewMode === 'chat' && folderPath == null;
    const rootPath = folderPath !== undefined
      ? folderPath
      : (isChat ? null : useWorkspaceStore.getState().rootPath);
    return createWorkspaceConversation({ providerId, modelId, rootPath, isChatMode: isChat }, ++conversationLoadRequest);
  },

  newConversation: async (providerId, modelId, folderPath, extraRoots) => {
    const viewMode = useUIStore.getState().viewMode;
    const isChat = viewMode === 'chat' && (folderPath === undefined || folderPath === null);
    const rootPath = folderPath !== undefined
      ? folderPath
      : (isChat ? null : useWorkspaceStore.getState().rootPath);
    const extras = extraRoots ? [...new Set(extraRoots.map((p) => p.trim()).filter(Boolean))] : undefined;
    const key = `${isChat ? 'chat' : 'work'}:${rootPath ?? ''}:${extras?.join('\0') ?? ''}`;

    return coalesceNewConversation(key, async () => {
      const request = ++conversationLoadRequest;
      // Re-read after the IPC round-trip: another action may have opened or
      // created a conversation while the message counts were loading.
      const counts = await readMessageCounts();
      const current = get();
      const reusable = pickReusableConversation(
        current.conversations,
        isChat ? 'chat' : 'work',
        rootPath ?? null,
        current.activeConversationId,
        current.messages.length,
        counts,
      );
      if (!reusable) return createWorkspaceConversation({
        providerId, modelId, rootPath, isChatMode: isChat, ...(extras?.length ? { extraRoots: extras } : {}),
      }, request);
      if (request !== conversationLoadRequest) return reusable.id;

      // A blank row is a real conversation record, so keep its identity and
      // folder binding; only refresh the model/mode the next turn will use.
      const patch: Partial<Conversation> = {};
      if (providerId && reusable.providerId !== providerId) patch.providerId = providerId;
      if (modelId && reusable.modelId !== modelId) patch.modelId = modelId;
      if (isChat && reusable.isChatMode !== true) patch.isChatMode = true;
      if (!isChat && reusable.isChatMode !== false) patch.isChatMode = false;
      const prevExtras = reusable.extraRoots ?? [];
      const nextExtras = extras ?? prevExtras;
      if (extras && (extras.length !== prevExtras.length || extras.some((p, i) => p !== prevExtras[i]))) {
        patch.extraRoots = extras;
      }
      if (Object.keys(patch).length) {
        await window.electronAPI.conversation.update(reusable.id, patch);
        set((s) => ({
          conversations: s.conversations.map((c) => c.id === reusable.id ? { ...c, ...patch } : c),
        }));
      }
      if (request !== conversationLoadRequest) return reusable.id;
      if (get().activeConversationId !== reusable.id) {
        await get().setActiveConversation(reusable.id);
      } else {
        useUIStore.getState().setViewMode(isChat ? 'chat' : 'work');
        // Reusing the already-active blank chat can still leave its folder
        // unmounted (e.g. coming from a folderless Chat view) — mount it.
        const ws = useWorkspaceStore.getState();
        const mountedExtras = ws.extraRoots.map((r) => r.path);
        if (!isChat && rootPath && (ws.rootPath !== rootPath
          || mountedExtras.length !== nextExtras.length
          || nextExtras.some((p, i) => p !== mountedExtras[i]))) {
          const snapshot = await ws.loadSnapshot(rootPath, nextExtras);
          if (request !== conversationLoadRequest) return reusable.id;
          if (snapshot) useWorkspaceStore.getState().restoreSnapshot(snapshot);
        }
      }
      return reusable.id;
    });
  },

  newRsiConversation: async (providerId, modelId, rootPath = useWorkspaceStore.getState().rootPath) => {
    return coalesceNewConversation(`rsi:${rootPath ?? ''}`, async () => {
      const request = ++conversationLoadRequest;
      const counts = await readMessageCounts();
      const current = get();
      const reusable = pickReusableConversation(
        current.conversations,
        'rsi',
        rootPath,
        current.activeConversationId,
        current.messages.length,
        counts,
      );
      if (!reusable) return createWorkspaceConversation({
        providerId, modelId, rootPath, isChatMode: false, agentMode: 'rsi', rsi: defaultRsiState(),
      }, request);
      if (request !== conversationLoadRequest) return reusable.id;

      const patch: Partial<Conversation> = {};
      if (providerId && reusable.providerId !== providerId) patch.providerId = providerId;
      if (modelId && reusable.modelId !== modelId) patch.modelId = modelId;
      if (Object.keys(patch).length) {
        await window.electronAPI.conversation.update(reusable.id, patch);
        set((s) => ({
          conversations: s.conversations.map((c) => c.id === reusable.id ? { ...c, ...patch } : c),
        }));
      }
      if (request !== conversationLoadRequest) return reusable.id;
      if (get().activeConversationId !== reusable.id) {
        await get().setActiveConversation(reusable.id);
      } else {
        useUIStore.getState().setViewMode('work');
        set({ agentMode: 'rsi' });
      }
      return reusable.id;
    });
  },

  setActiveConversation: async (id) => {
    const state = get();
    const opening = state.conversations.find((conversation) => conversation.id === id);
    if (!opening) return;
    const request = ++conversationLoadRequest;
    if (id === state.activeConversationId) return;
    const ws = useWorkspaceStore.getState();
    const workspaceRequest = getWorkspaceVersion();
    const root = isChatConversation(opening) ? null : opening.rootPath;
    const saved = state.workspaceSnapshots.get(id);
    const [messages, snapshot, { useModelStore }] = await Promise.all([
      window.electronAPI.message.list(id),
      root && snapshotMatchesConversation(saved, opening)
        ? saved
        : root
          ? ws.loadSnapshot(root, opening.extraRoots)
          : null,
      import('./model.store'),
    ]);
    // An explicit folder/worktree navigation replaces the mounted workspace
    // while this conversation is loading. Let that navigation win instead of
    // applying a late transcript load over the folder the user just opened.
    if (request !== conversationLoadRequest || workspaceRequest !== getWorkspaceVersion()) return;
    const current = get();
    const conversation = current.conversations.find((item) => item.id === id);
    if (!conversation || isUnarchivedConversation(opening) && !isUnarchivedConversation(conversation)) return;

    // Session end: give Memory 2.0 one last chance to sediment a decision or
    // lesson before the transcript leaves the active context.
    if (isMemoryV2Active()
      && current.activeConversationId
      && !current.streamingRuns[current.activeConversationId]
      && current.messages.length) {
      const left = current.messages
        .filter((m) => !m.isLocalNotice && !m.isToolResult && m.role !== 'tool')
        .map((m) => ({ role: m.role, content: m.content }));
      void useMemoryV2Store.getState().endSession(current.activeConversationId, left);
    }

    // Publish the prepared workspace and transcript without an asynchronous gap.
    const workspaceSnapshots = snapshotLeavingConversation(current);
    ws.restoreSnapshot(snapshot ?? null);
    useTodosStore.getState().clearTodos();
    set({
      workspaceSnapshots,
      activeConversationId: id,
      messages,
      agentMode: conversation.agentMode ?? 'standard',
      continuableConvId: conversationContinuable(messages) && !current.streamingRuns[id] ? id : null,
    });
    useUIStore.getState().setViewMode(isChatConversation(conversation) ? 'chat' : 'work');
    if (conversation.providerId && conversation.modelId) {
      const available = useModelStore.getState().models
        .get(conversation.providerId)
        ?.some((model) => model.id === conversation.modelId);
      if (available) useModelStore.getState().selectModel(conversation.modelId, conversation.providerId, false);
    }
  },

  // Persist the active conversation's workspace folder (called when the user
  // opens a folder) so returning to this conversation — even after a restart —
  // brings its folder back.
  setConversationFolder: async (rootPath) => {
    const convId = get().activeConversationId;
    if (!convId) return;
    // Extra folders are part of the workspace too, so a conversation that had
    // three folders open comes back with three, not one.
    const extraRoots = useWorkspaceStore.getState().extraRoots.map((r) => r.path);
    // A conversation that opens a folder is a Work-mode conversation from here
    // on — persist that too, or the flag would revert after a restart.
    const binding = { rootPath, extraRoots, isChatMode: false };
    set((s) => ({
      conversations: s.conversations.map((c) => c.id === convId ? { ...c, ...binding } : c),
    }));
    useUIStore.getState().setViewMode('work');
    await window.electronAPI.conversation.update(convId, binding);
  },

  ensureWorkFolder: async () => {
    const ws = useWorkspaceStore.getState();
    // A folder is already open — the Work view just needs the conversation
    // bound to it (the plain chat→work switch case).
    if (ws.rootPath) {
      await get().setConversationFolder(ws.rootPath);
      return ws.rootPath;
    }

    // A mode switch is not permission to create files or directories. Unlike
    // openFolder(), this binds the selected folder to the current conversation
    // instead of discarding its transcript in a newly-created conversation.
    const request = conversationLoadRequest;
    const activeId = get().activeConversationId;
    const dir = await window.electronAPI.dialog.openFolder();
    if (!dir || request !== conversationLoadRequest || get().activeConversationId !== activeId) return null;

    if (activeId) {
      const snapshot = await ws.loadSnapshot(dir);
      if (!snapshot || request !== conversationLoadRequest || get().activeConversationId !== activeId) return null;
      ws.restoreSnapshot(snapshot);
      await get().setConversationFolder(dir);
    } else {
      const { useModelStore } = await import('./model.store');
      if (request !== conversationLoadRequest || get().activeConversationId !== activeId) return null;
      const sel = useModelStore.getState().getSelectedModel();
      const id = await get().newConversation(sel?.providerId || '', sel?.id || '', dir);
      if (get().activeConversationId !== id || useWorkspaceStore.getState().rootPath !== dir) return null;
    }
    return dir;
  },

  closeFolderGroup: async (folderKey) => {
    // The "no folder" group has nothing to close.
    if (!folderKey) return;
    conversationLoadRequest++;
    // Detach the folder from the workspace (blank project if it was the last
    // one). Memory-only: files on disk and conversation bindings are untouched,
    // so reopening any of this folder's chats brings it straight back.
    const workspaceSnapshots = snapshotLeavingConversation(get());
    useWorkspaceStore.getState().closeRoot(folderKey, false);
    // Back to the home default: no active chat, empty transcript. The next
    // chat inherits the (now blank) workspace, so it starts folder-less too.
    useTodosStore.getState().clearTodos();
    set({ activeConversationId: null, messages: [], workspaceSnapshots });
  },

  setConversationArchived: async (id, archived) => {
    const updated = await window.electronAPI.conversation.setArchived(id, archived);
    if (!updated) return;
    const state = get();
    const conversations = state.conversations.map((c) =>
      c.id === id ? { ...c, archivedAt: updated.archivedAt } : c,
    );
    if (!archived || state.activeConversationId !== id) {
      set({ conversations });
      return;
    }

    if (isMemoryV2Active() && !state.streamingRuns[id]) {
      const transcript = state.messages
        .filter((m) => !m.isLocalNotice && !m.isToolResult && m.role !== 'tool')
        .map((m) => ({ role: m.role, content: m.content }));
      if (transcript.length) void useMemoryV2Store.getState().endSession(id, transcript);
    }
    const workspaceSnapshots = new Map(state.workspaceSnapshots);
    workspaceSnapshots.set(id, useWorkspaceStore.getState().saveSnapshot());
    useTodosStore.getState().clearTodos();
    set({
      conversations,
      workspaceSnapshots,
      activeConversationId: null,
      messages: [],
      error: null,
      errorConversationId: null,
      continuableConvId: state.continuableConvId === id ? null : state.continuableConvId,
    });
  },

  deleteConversation: async (id) => {    const deletingActive = get().activeConversationId === id;
    const deletingRunning = !!get().streamingRuns[id];
    if (deletingActive && !deletingRunning && isMemoryV2Active()) {
      const left = get().messages
        .filter((m) => !m.isLocalNotice && !m.isToolResult && m.role !== 'tool')
        .map((m) => ({ role: m.role, content: m.content }));
      if (left.length) void useMemoryV2Store.getState().endSession(id, left);
    }
    if (deletingActive) conversationLoadRequest++;
    if (deletingRunning || get().conversations.find((conversation) => conversation.id === id)?.backgroundTask) get().stopGeneration(id);
    await window.electronAPI.conversation.delete(id);
    rsiExecutionSessions.delete(id);
    rsiSpendBaselines.delete(id);
    taskMemoryByConversation.delete(id);
    autoEffortByConversation.delete(id);
    editorContextAnchors.delete(id);
    memoryAnchors.delete(id);
    const newSnapshots = new Map(get().workspaceSnapshots);
    newSnapshots.delete(id);
    set((s) => ({
      conversations: s.conversations.filter((c) => c.id !== id),
      activeConversationId: s.activeConversationId === id ? null : s.activeConversationId,
      messages: s.activeConversationId === id ? [] : s.messages,
      ...(s.errorConversationId === id ? { error: null, errorConversationId: null } : {}),
      workspaceSnapshots: newSnapshots,
    }));
    if (deletingActive) useTodosStore.getState().clearTodos();
  },

  renameConversation: async (id, title) => {
    await window.electronAPI.conversation.update(id, { title });
    set((s) => ({
      conversations: s.conversations.map((c) => c.id === id ? { ...c, title } : c),
    }));
  },

  createRsiConversation: (providerId, modelId, rootPath = useWorkspaceStore.getState().rootPath) =>
    createWorkspaceConversation({
      providerId, modelId, rootPath, isChatMode: false, agentMode: 'rsi', rsi: defaultRsiState(),
    }, ++conversationLoadRequest),

  updateRsiDirection: async (convId, patch) => {
    // Scoped to the given conversation: another session's direction config is
    // unreachable through this path, and mid-run edits stay inside it too.
    await applyRsiState(convId, (rsi) => ({
      ...rsi,
      directionConfig: { ...rsi.directionConfig, ...patch },
    }));
  },

  startBackgroundRun: (content, providerId, modelId, opts) => {
    return startDetachedRun(content, providerId, modelId, undefined, undefined, opts);
  },

  resumeBackgroundRun,

  resumeAfterBackground: async (parentConversationId, label, summary, reportId) => {
    const conv = get().conversations.find((c) => c.id === parentConversationId);
    if (!conv) return;
    const existing = reportId ? await window.electronAPI.message.list(parentConversationId) : [];
    const msg: Message = {
      id: reportId ?? uuidv4(),
      conversationId: parentConversationId,
      role: 'user',
      content: `[background task "${label}" finished]\n${summary}`,
      createdAt: Date.now(),
      isToolResult: true,
    };
    const previousIndex = existing.findIndex((message) => message.id === msg.id);
    if (previousIndex < 0) {
      await persistMessage(msg);
      set((s) => s.activeConversationId === parentConversationId && !s.messages.some((message) => message.id === msg.id)
        ? { messages: [...s.messages, msg] }
        : {});
    } else if (existing.slice(previousIndex + 1).some((message) => !message.isLocalNotice)) return;
    // A live run re-reads the transcript next turn; only a quiet parent needs
    // a fresh loop. Either way there is never a second concurrent run.
    if (get().streamingRuns[parentConversationId]) return;
    if (useGoalStore.getState().goals[parentConversationId]?.status === 'paused') return;
    const parent = get().conversations.find((c) => c.id === parentConversationId);
    const task = parent?.backgroundTask;
    if (task?.dismissed || task?.status === 'stopped' || task?.status === 'blocked'
      || (task?.status === 'waiting' && task.reason !== 'delegation')) return;
    const providerId = parent?.providerId;
    const modelId = parent?.modelId;
    if (!providerId || !modelId) return;
    void runAgentLoop(parentConversationId, providerId, modelId).catch((e) => {
      console.error(`[background] resume failed for ${parentConversationId}:`, e);
    });
  },

  sendMessage: async (content, providerId, modelId, options) => {    // Hold: do not start a new run while something is installing — the
    // auto-continue path is the only sender until the gate releases.
    if (isHolding(useInstallGateStore.getState().jobs)) return;
    let convId = get().activeConversationId;
    if (!convId) {
      convId = await get().newConversation(providerId, modelId);
    }
    // Only block when THIS conversation already has a run — other conversations
    // (even on the same model) may keep streaming concurrently. Mid-run typing
    // goes through enqueueMessage instead of being dropped here.
    if (get().streamingRuns[convId] || get().messageEdits[convId]) return;

    const goalState = useGoalStore.getState();
    if (get().agentMode === 'goal' && content.trim() && (!goalState.goals[convId] || goalState.goals[convId].status === 'completed')) {
      goalState.setGoal(convId, content);
    }

    // Task start: decide whether history is needed and retrieve it BEFORE the
    // system prompt is assembled. Bounded and failure-tolerant (see beginTask).
    // Wait for an in-flight Memory 2.0 init so the very first message after
    // launch does not silently fall back to the legacy flat memory.
    if (!useMemoryV2Store.getState().initialized) {
      await useMemoryV2Store.getState().init(useWorkspaceStore.getState().rootPath).catch(() => undefined);
    }
    const v2Active = isMemoryV2Active();
    const reviewRoot = useWorkspaceStore.getState().rootPath;
    await deliverToConversation(convId, content, providerId, modelId, options);

    // Task completion: sediment only at value nodes, or fall back to the legacy
    // fixed-cadence extractor when Memory 2.0 is not active.
    if (get().activeConversationId !== convId) return;
    const exchangeMessages = get().messages
      .filter((m) => !m.isLocalNotice && !m.isToolResult && m.role !== 'tool')
      .map((m) => ({ role: m.role, content: m.content }));
    if (v2Active) {
      const failed = !!selectConversationError(get(), convId);
      void useMemoryV2Store.getState().endTask({
        messages: exchangeMessages,
        sessionId: convId,
        taskText: content,
        reviewCurrent: () => get().activeConversationId === convId
          && useWorkspaceStore.getState().rootPath === reviewRoot,
        failed,
        // A chat turn finishing is not automatically a "task completed" value
        // node. Let the extractor detect decisions/solutions/completions from
        // the exchange; only a real failure is an explicit signal.
        event: failed ? 'task_failed' : undefined,
      });
      if (failed) {
        void useMemoryV2Store.getState().recordFailure({
          task: content, reason: String(selectConversationError(get(), convId) ?? '').slice(0, 600), sessionId: convId,
        });
      }
    } else {
      void useMemoryStore.getState().learnFromExchange({
        providerId,
        modelId,
        projectPath: useWorkspaceStore.getState().rootPath,
        messages: exchangeMessages,
      });
    }
  },

  enqueueMessage: (conversationId, content, providerId, modelId, attachments, previewContext) => {
    const conversation = get().conversations.find((c) => c.id === conversationId);
    if (!conversation || !providerId || !modelId) return 'dropped';
    const workspace = attachments === 'composer' ? visibleConversationWorkspace(conversationId, conversation) : undefined;
    if (attachments === 'composer' && !workspace) return 'dropped';
    const draft = attachments === 'composer'
      ? peekComposerDraft(workspace)
      : { images: Array.isArray(attachments) ? attachments : [], files: [] as ContextFile[] };
    const images = draft.images;
    const contextFiles = draft.files;
    if (!content.trim() && !images?.length && !contextFiles.length) return 'dropped';
    const alreadyIdle = !get().streamingRuns[conversationId];
    const item: QueuedMessage = {
      id: uuidv4(),
      content,
      providerId,
      modelId,
      createdAt: Date.now(),
      steer: false,
      steerError: null,
      ...(images?.length ? { images } : {}),
      ...(contextFiles.length ? { contextFiles } : {}),
      ...(previewContext ? { previewContext } : {}),
    };
    if (attachments === 'composer') removeConsumedComposerDraft(draft);
    set((s) => ({
      queuedMessages: {
        ...s.queuedMessages,
        [conversationId]: [...(s.queuedMessages[conversationId] || []), item],
      },
    }));
    if (alreadyIdle) {
      // The run ended between rendering the composer and clicking send.
      void get().flushQueue(conversationId);
      return 'sent';
    }
    return 'queued';
  },

  steerQueuedMessage: (conversationId, id) => {
    if (!get().streamingRuns[conversationId]) return;
    const queue = get().queuedMessages[conversationId];
    if (!queue?.some((item) => item.id === id && !item.steer)) return;
    set((s) => ({
      queuedMessages: {
        ...s.queuedMessages,
        [conversationId]: queue.map((item) => item.id === id ? { ...item, steer: true, steerError: null } : item),
      },
    }));
  },

  dequeueMessage: (conversationId, id) => {
    if (persistingSteers.get(conversationId) === id) return;
    set((s) => ({
      queuedMessages: {
        ...s.queuedMessages,
        [conversationId]: (s.queuedMessages[conversationId] || []).filter((m) => m.id !== id),
      },
    }));
  },

  flushQueue: async (conversationId) => {
    if (flushingQueues.has(conversationId) || persistingSteers.has(conversationId)) return;
    if (!get().queuedMessages[conversationId]?.length) return;
    if (get().streamingRuns[conversationId] || get().messageEdits[conversationId]) return;
    if (isHolding(useInstallGateStore.getState().jobs)) return;
    if (!get().conversations.some((c) => c.id === conversationId)) {
      // Conversation deleted with items still queued — drop them silently.
      set((s) => {
        const queuedMessages = { ...s.queuedMessages };
        delete queuedMessages[conversationId];
        return { queuedMessages };
      });
      return;
    }
    // Verify the transcript is readable before taking a message out of the queue.
    try {
      const { useCodeChangesStore } = await import('./codeChanges.store');
      const awaitingApproval = useCodeChangesStore.getState().changes.some(
        (c) => c.conversationId === conversationId && c.status === 'pending',
      );
      if (awaitingApproval) return;
      await window.electronAPI.message.list(conversationId);
    } catch (error) {
      setConversationError(conversationId, error instanceof Error ? error.message : String(error));
      return;
    }
    // Another flush may have acquired the delivery lock during these reads.
    if (flushingQueues.has(conversationId) || persistingSteers.has(conversationId)
      || get().streamingRuns[conversationId] || get().messageEdits[conversationId]) return;
    const queue = get().queuedMessages[conversationId];
    const head = queue?.find((item) => item.steer) ?? queue?.find((item) => item.steerError === null);
    if (!head) return;
    flushingQueues.add(conversationId);
    try {
      await deliverToConversation(conversationId, head.content, head.providerId, head.modelId, { keepComposerImages: true, images: head.images, contextFiles: head.contextFiles, previewContext: head.previewContext }, head.id);
      // A quota hold returns before the transcript write.
      if (get().queuedMessages[conversationId]?.some((item) => item.id === head.id)) return;
    } catch (error) {
      const deliveryError = error instanceof Error ? error.message : String(error);
      set((s) => ({
        error: deliveryError,
        errorConversationId: conversationId,
        ...(s.queuedMessages[conversationId]?.some((item) => item.id === head.id) ? {
          queuedMessages: { ...s.queuedMessages, [conversationId]: s.queuedMessages[conversationId].map((item) =>
            item.id === head.id ? { ...item, deliveryError } : item) },
        } : {}),
      }));
      return;
    } finally {
      flushingQueues.delete(conversationId);
    }
    // endRun fires before delivery resolves, while this flush still owns its
    // lock. Resume after releasing it so the next queued turn cannot get stuck.
    await get().flushQueue(conversationId);
  },

  feedToolResults: async (conversationId, providerId, modelId, content, evidence) => {
    const session = resumableRsiSession(conversationId);
    if (session && evidence) evidence.forEach((item) => session.monitor.observe(item));
    // ALWAYS persist the outcome first — dropping it (as an early isStreaming
    // return used to) breaks the loop: the model never learns what the command
    // it asked for actually did.
    const toolMsg: Message = {
      id: uuidv4(),
      conversationId,
      role: 'user',
      content,
      createdAt: Date.now(),
      isToolResult: true,
      ...(get().conversations.find((conversation) => conversation.id === conversationId)?.backgroundTask
        ? { backgroundApprovalResult: true } : {}),
    };
    await window.electronAPI.message.create(toolMsg);

    // The live array is a view, not the run's state: only touch it when the
    // user is actually looking at this conversation.
    if (get().activeConversationId === conversationId) {
      set((s) => ({ messages: [...s.messages, toolMsg] }));
    }

    // Continue the turn for `conversationId` even when another chat (or a
    // freshly created one) is on screen. Returning early on that condition
    // used to abandon the approval permanently: the outcome was persisted but
    // nothing ever resumed the loop, so switching conversations mid-approval
    // left the task stopped for good. Background runs are supported end to
    // end, so the only thing the active view decides is where tokens render.

    // A stream is already in flight for THIS conversation (e.g. the user
    // approved a command while the loop kept going on info actions). The
    // running loop re-reads get().messages every iteration, so the appended
    // result reaches the model — starting a second concurrent loop here would
    // double-stream this conversation.
    if (get().streamingRuns[conversationId]) return;
    const task = get().conversations.find((conversation) => conversation.id === conversationId)?.backgroundTask;
    if (task?.dismissed || task?.status === 'stopped') return;
    if (task && isHolding(useInstallGateStore.getState().jobs)) {
      await updateBackgroundTask(conversationId, { status: 'running', reason: undefined, reported: undefined });
      return;
    }
    await runAgentLoop(conversationId, providerId, modelId, { rsiExecution: resumeRsiExecution(conversationId), rsiResume: true });
  },

  editMessage: async (messageId, content, providerId, modelId) => {
    if (isHolding(useInstallGateStore.getState().jobs)) return;
    const { messages, activeConversationId: convId } = get();
    const index = messages.findIndex((m) => m.id === messageId && m.conversationId === convId);
    const original = messages[index];
    if (!convId || !original || original.role !== 'user' || original.isToolResult || original.isLocalNotice ||
        (!content.trim() && !original.images?.length) || !providerId || !modelId || get().messageEdits[convId]) return;

    clearConversationError(convId);
    set((s) => ({ messageEdits: { ...s.messageEdits, [convId]: true } }));
    // Invalidate the old run before replacing history; late chunks cannot own
    // or overwrite the new run. Other conversations keep running.
    get().stopGeneration(convId);
    try {
      const { useCodeChangesStore } = await import('./codeChanges.store');
      // Everything after the edited prompt is about to disappear. Undo its
      // applied file changes FIRST, so the workspace matches the new history.
      // If a file can't be restored safely, abort the edit entirely rather than
      // leaving code that no message describes (or losing the user's own edits).
      const removedIds = new Set(messages.slice(index + 1).map((m) => m.id));
      const rollback = await useCodeChangesStore
        .getState()
        .revertChangesForMessages(convId, removedIds);
      if (!rollback.success) {
        setConversationError(
          convId,
          `Could not roll back the code from this part of the conversation. The edit was cancelled before changing anything; resolve these files first:\n${rollback.error ?? ''}`,
        );
        return;
      }
      const replacement = await window.electronAPI.message.editAndTruncate(convId, messageId, content);
      useCodeChangesStore.getState().discardMessageApprovals(convId, removedIds);
      set((s) => s.activeConversationId === convId
        ? { messages: [...messages.slice(0, index), replacement] }
        : {});
      // A user who switched chats while saving must never send the edited
      // prompt with the newly active chat's workspace or model context.
      if (get().activeConversationId !== convId) return;
      useTodosStore.getState().clearTodos();
      await window.electronAPI.conversation.update(convId, { providerId, modelId });
      set((s) => ({ conversations: s.conversations.map((c) => c.id === convId
        ? { ...c, providerId, modelId, updatedAt: Date.now() } : c) }));
      if (get().activeConversationId !== convId) return;
      const taskMemory = await recallTaskMemory(convId, content);
      if (get().activeConversationId !== convId) return;
      if (!get().streamingRuns[convId]) {
        await runAgentLoop(convId, providerId, modelId, { taskMemory });
      }
    } catch (error) {
      setConversationError(convId, String(error));
    } finally {
      set((s) => {
        const messageEdits = { ...s.messageEdits };
        delete messageEdits[convId];
        return { messageEdits };
      });
    }
  },

  resendMessage: async (messageId) => {
    if (isHolding(useInstallGateStore.getState().jobs)) return;
    const { messages } = get();
    const msgIndex = messages.findIndex((m) => m.id === messageId);
    if (msgIndex === -1) return;

    const msg = messages[msgIndex];
    if (msg.role !== 'user') return;

    let providerId = '';
    let modelId = '';
    for (let i = msgIndex + 1; i < messages.length; i++) {
      if (messages[i].role === 'assistant' && messages[i].providerId && messages[i].modelId) {
        providerId = messages[i].providerId!;
        modelId = messages[i].modelId!;
        break;
      }
    }

    if (!providerId || !modelId) {
      const { useModelStore } = await import('./model.store');
      const selectedModel = useModelStore.getState().getSelectedModel();
      if (!selectedModel) return;
      providerId = selectedModel.providerId;
      modelId = selectedModel.id;
    }

    await get().editMessage(messageId, msg.content, providerId, modelId);
  },

  holdModelForInstall: (label, id = `ui-${Date.now()}`, kind = 'tool') => {
    const gate = useInstallGateStore.getState();
    gate.begin(id, label, kind);
    const convId = get().activeConversationId;
    if (convId && get().streamingRuns[convId]) {
      const task = get().conversations.find((conversation) => conversation.id === convId)?.backgroundTask;
      get().stopGeneration(convId, !!task);
      if (!task) gate.markResume(convId);
    }
  },

  continueAfterInstall: async () => {
    await maybeResumeAfterInstall();
  },

  stopGeneration: (conversationId, forInstall) => {
    const convId = conversationId ?? get().activeConversationId;
    if (!convId) return;
    const task = get().conversations.find((conversation) => conversation.id === convId)?.backgroundTask;
    if (!forInstall && task && !task.dismissed && (task.status === 'running' || task.status === 'waiting')) {
      void updateBackgroundTask(convId, {
        status: 'stopped', reason: undefined, retryAt: undefined, retryCount: undefined, reported: undefined,
      }).catch((error) => console.error('[background] Could not save stop:', error));
    }
    if (useGoalStore.getState().goals[convId]?.status === 'running') useGoalStore.getState().setStatus(convId, 'paused');
    runControllers.get(convId)?.abort();
    window.electronAPI.chat.stop?.(convId);
    endRun(convId);
  },

  clearError: () => set((s) => s.errorConversationId === null || s.errorConversationId === s.activeConversationId
    ? { error: null, errorConversationId: null }
    : {}),

  continueGeneration: async (conversationId, model) => {
    const convId = conversationId ?? get().activeConversationId;
    if (!convId) return;
    if (get().streamingRuns[convId] || get().messageEdits[convId]) return;
    if (isHolding(useInstallGateStore.getState().jobs)) return;
    const conv = get().conversations.find((c) => c.id === convId);
    if (!conv) return;
    let providerId = model?.providerId ?? conv.providerId;
    let modelId = model?.id ?? conv.modelId;
    if (!providerId || !modelId) {
      const { useModelStore } = await import('./model.store');
      const sel = useModelStore.getState().getSelectedModel();
      if (!sel) {
        set({ error: useLanguageStore.getState().t('selectModelHint'), errorConversationId: convId });
        return;
      }
      providerId = sel.providerId;
      modelId = sel.id;
    }
    clearConversationError(convId);
    const recoveringApproval = conv.backgroundTask?.status === 'waiting' && conv.backgroundTask.reason === 'approval';
    if (recoveringApproval) {
      const { useCodeChangesStore } = await import('./codeChanges.store');
      if (useCodeChangesStore.getState().changes.some((change) => change.conversationId === convId && change.status === 'pending')) return;
    }
    const prompt = useLanguageStore.getState().t(recoveringApproval ? 'restoreBackgroundApprovalPrompt' : 'continuePrompt');
    await deliverToConversation(convId, prompt, providerId, modelId, {
      rsiExecution: resumeRsiExecution(convId), rsiResume: true, keepComposerImages: true, reuseTaskMemory: true, recoveringApproval,
    });
  },

  // Drop the tail of the transcript, in storage as well as in memory, so a
  // rolled-back turn doesn't come back on reload — and so the model is never
  // re-sent messages describing changes that no longer exist on disk.
  truncateFrom: async (messageId, snapshot = get().messages) => {
    const idx = snapshot.findIndex((m) => m.id === messageId);
    if (idx === -1) return;
    const conversationId = snapshot[idx].conversationId;
    const doomed = new Set(snapshot.slice(idx).map((m) => m.id));
    for (const id of doomed) {
      try { await window.electronAPI.message.delete(id); } catch {}
    }
    // Remove exactly the doomed ids rather than slicing the snapshot: a stream
    // that was still unwinding can append while those deletes are in flight, and
    // restoring the sliced array would silently drop whatever arrived.
    set((s) => s.activeConversationId === conversationId
      ? { messages: s.messages.filter((m) => !doomed.has(m.id)), ...(s.errorConversationId === null || s.errorConversationId === conversationId ? { error: null, errorConversationId: null } : {}) }
      : {});
  },

  // Append a UI-only notice to the transcript (e.g. /help output). Not sent back
  // to the model. Creates a conversation first if none is active.
  pushNotice: async (markdown, providerId, modelId) => {
    let convId = get().activeConversationId;
    if (!convId) {
      if (!providerId || !modelId) return;
      convId = await get().newConversation(providerId, modelId);
    }
    const msg: Message = {
      id: uuidv4(),
      conversationId: convId,
      role: 'assistant',
      content: markdown,
      createdAt: Date.now(),
      isLocalNotice: true,
    };
    await window.electronAPI.message.create(msg);
    set((s) => ({ messages: [...s.messages, msg] }));
  },

  // /compact — fold the conversation so far into one handoff summary, freeing
  // the context window while keeping the thread of work. The transcript itself
  // is NOT deleted: the summary replaces those messages only in what is sent to
  // the model, so the conversation continues to read as one piece.
  compactConversation: async (providerId, modelId) => {
    const convId = get().activeConversationId;
    if (!convId || get().streamingRuns[convId]) return;
    // Re-summarizing text an earlier summary already covers would compound the
    // lossiness, so only the messages still being sent are compacted.
    const msgs = contextMessagesForUsage(get().messages);
    if (msgs.length < 2) return;
    const row = createSummaryRow(convId, providerId, modelId, msgs[msgs.length - 1].id, 'manual');
    const abortController = startRun(convId, row);
    clearConversationError(convId);
    try {
      const { useModelStore } = await import('./model.store');
      if (abortController.signal.aborted || runControllers.get(convId) !== abortController) return;
      const model = useModelStore.getState().models.get(providerId)?.find((item) => item.id === modelId);
      const contextWindow = effectiveContextWindow(model?.contextWindow, useSettingsStore.getState().fullContext, model?.hasContextWindowOverride);
      const summary = await compactRunHistory(row, msgs, contextWindow, model?.maxOutputTokens, abortController);
      if (abortController.signal.aborted || runControllers.get(convId) !== abortController) return;
      if (!summary) {
        setConversationError(convId, useLanguageStore.getState().t('compactFailed'));
        return;
      }
    } catch (e: any) {
      if (!abortController.signal.aborted) setConversationError(convId, e?.message || String(e));
    } finally {
      if (runControllers.get(convId) === abortController) {
        endRun(convId);
      }
    }
  },
}));

// Register exactly ONE chunk listener for the lifetime of the renderer. The
// previous implementation registered a new listener on every sendMessage call
// (and never removed them), which caused every streamed token to be appended
// multiple times — corrupting output and breaking JSON action parsing.
//
// Each chunk carries the conversation id of the run that produced it, so
// concurrent conversations (even on the same model) stream into their own
// buffers instead of one shared global one.
if (typeof window !== 'undefined' && (window as any).electronAPI?.chat?.onChunk) {
  (window as any).electronAPI.chat.onChunk((chunk: any) => {
    const convId: string | undefined = chunk?.conversationId;
    if (!convId) return;
    const run = useChatStore.getState().streamingRuns[convId];
    // A chunk for a run that already ended must not resurrect stale state.
    if (!run) return;
    if (chunk?.type === 'thinking') {
      queueRunDelta(convId, { status: 'thinking' });
    } else if (chunk?.type === 'reasoning') {
      const piece = typeof chunk.content === 'string' ? chunk.content : '';
      queueRunDelta(convId, { reasoning: piece, status: 'thinking', addedTokens: estimateTokens(piece) });
    } else if (chunk?.type === 'text') {
      const piece = typeof chunk.content === 'string' ? chunk.content : '';
      queueRunDelta(convId, { text: piece, status: 'writing', addedTokens: estimateTokens(piece) });
    } else if (chunk?.type === 'tool_call') {
      // The model started a native tool call — its arguments stream in next, so
      // show which tool rather than an anonymous spinner.
      queueRunDelta(convId, { toolName: chunk.toolName || null, status: 'writing' });
    } else if (chunk?.type === 'done') {
      runFinishReasons.set(convId, chunk.finishReason ?? runFinishReasons.get(convId) ?? null);
      if (chunk.reasoning_content) {
        queueRunDelta(convId, { reasoning: chunk.reasoning_content, addedTokens: estimateTokens(chunk.reasoning_content) });
      }
      // Apply anything still buffered before the run is torn down by endRun.
      flushRunDeltas();
    }
  });
}
