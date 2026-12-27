import { create } from 'zustand';
import {
  BRIEF_CEILING_OUTPUT_TOKENS, BRIEF_FLOOR_OUTPUT_TOKENS, PROJECT_BRIEF_SYSTEM_PROMPT,
  briefFinishReason, briefHasText, briefMaxTokens, briefSystemPrompt, briefUserContent,
  parseProjectBrief, projectExecutionPrompt,
  type ProjectBrief,
} from '../core/agenda/projectBrief';
import { formatProjectSnapshot, readProjectSnapshot, type ProjectSnapshotFs } from '../core/agenda/projectSnapshot';
import { createProjectDir } from './autopilot.store';
import { useChatStore } from './chat.store';
import { useWorkspaceStore } from './workspace.store';
import { usePromptStore } from './prompt.store';
import { cachedSystemMessage, stablePromptCacheKey } from '../core/providers/promptCache';

let generation = 0;

export type BriefGenerationStage = 'idle' | 'reading' | 'preparing' | 'generating' | 'retrying' | 'parsing' | 'done' | 'error';

export interface BriefGenerationProgress {
  stage: BriefGenerationStage;
  percent: number;
  detail: string;
  startedAt: number;
  updatedAt: number;
  attempt: number;
}

interface SnapshotCacheEntry {
  snapshotText: string;
  context: BriefProjectContext;
  expiresAt: number;
}

interface BriefCacheEntry {
  brief: ProjectBrief;
  generatedAt: number;
  expiresAt: number;
}

// Project snapshots are bounded and read-only. A short-lived in-memory cache
// avoids walking the same tree twice when the user regenerates a prompt.
const SNAPSHOT_CACHE_TTL = 5 * 60 * 1000;
const BRIEF_CACHE_TTL = 10 * 60 * 1000;
const snapshotCache = new Map<string, SnapshotCacheEntry>();
const briefCache = new Map<string, BriefCacheEntry>();

/** Turn a provider/stream failure into a message the user can act on. */
function briefErrorKey(error: any): string {
  const code = String(error?.message || error || '');
  if (code === 'EMPTY_TRUNCATED') return 'briefErrorTruncated';
  if (code === 'EMPTY_REPLY') return 'briefErrorEmpty';
  if (/Incomplete model stream|No response body/i.test(code)) return 'briefErrorInterrupted';
  if (/timed out|timeout/i.test(code)) return 'briefErrorTimeout';
  if (/401|invalid api key|unauthorized/i.test(code)) return 'briefErrorAuth';
  if (/429|rate limit|quota/i.test(code)) return 'briefErrorRate';
  if (/404|model not found/i.test(code)) return 'briefErrorModel';
  return 'briefGenerateFailed';
}

export interface BriefProjectContext {
  name: string;
  fileCount: number;
  stack: string[];
  truncated: boolean;
}

interface ProjectBriefStore {
  idea: string;
  brief: ProjectBrief | null;
  prompt: string;
  generating: boolean;
  starting: boolean;
  projectContext: BriefProjectContext | null;
  projectReadError: boolean;
  error: string | null;
  /** Raw failure text, shown under the friendly message so it is diagnosable. */
  errorDetail: string | null;
  directory: string | null;
  generationProgress: BriefGenerationProgress | null;
  setIdea: (idea: string) => void;
  setPrompt: (prompt: string) => void;
  cancel: () => void;
  generate: (providerId: string, modelId: string, locale: string, force?: boolean) => Promise<void>;
  start: (providerId: string, modelId: string) => Promise<void>;
}

export const useProjectBriefStore = create<ProjectBriefStore>((set, get) => ({
  idea: '', brief: null, prompt: '', generating: false, starting: false, projectContext: null, projectReadError: false,
  error: null, errorDetail: null, directory: null, generationProgress: null,
  setIdea: (idea) => {
    if (get().starting) return;
    generation++;
    set({
      idea, brief: null, prompt: '', generating: false, error: null, errorDetail: null,
      projectContext: null, projectReadError: false,
      generationProgress: null,
    });
  },
  setPrompt: (prompt) => { if (!get().starting) set({ prompt }); },
  cancel: () => { generation++; set({ generating: false, generationProgress: null }); },
  generate: async (providerId, modelId, locale, force = false) => {
    const idea = get().idea.trim();
    if (!idea || !providerId || !modelId || get().generating || get().starting) return;
    const request = ++generation;
    const startedAt = Date.now();
    const progress = (stage: BriefGenerationStage, percent: number, detail: string, attempt = 1) => {
      if (request !== generation) return;
      const now = Date.now();
      set({ generationProgress: { stage, percent, detail, startedAt, updatedAt: now, attempt } });
    };
    const rootPath = useWorkspaceStore.getState().rootPath;
    const briefCacheKey = rootPath ? stablePromptCacheKey('project-brief-result', rootPath, providerId, modelId, locale, idea) : '';
    const cachedBrief = !force && briefCacheKey ? briefCache.get(briefCacheKey) : undefined;
    if (cachedBrief && cachedBrief.expiresAt > Date.now()) {
      set({ brief: cachedBrief.brief, prompt: cachedBrief.brief.prompt, generating: false, error: null, errorDetail: null });
      progress('done', 100, '提示词已从本地缓存即时恢复。');
      return;
    }
    progress('reading', 10, '正在读取项目快照…');
    set({ generating: true, error: null, errorDetail: null, projectContext: null, projectReadError: false });
    try {
      // Existing folder: read the real project before the model designs the prompt,
      // so the brief is grounded in the current code instead of new-project boilerplate.
      let snapshotText = '';
      if (rootPath) {
        try {
          const cached = snapshotCache.get(rootPath);
          if (cached && cached.expiresAt > Date.now()) {
            snapshotText = cached.snapshotText;
            set({ projectContext: cached.context });
          } else {
            const fsAdapter: ProjectSnapshotFs = {
              readDir: (dirPath) => window.electronAPI.fs.readDir(dirPath),
              readFile: (filePath) => window.electronAPI.fs.readFile(filePath),
              join: (dirPath, name) => `${dirPath.replace(/[\\/]+$/, '')}/${name}`,
            };
            const snapshot = await readProjectSnapshot(rootPath, fsAdapter);
            snapshotText = formatProjectSnapshot(snapshot);
            const context = {
              name: snapshot.name,
              fileCount: snapshot.fileCount,
              stack: snapshot.stack,
              truncated: snapshot.truncated,
            };
            snapshotCache.set(rootPath, { snapshotText, context, expiresAt: Date.now() + SNAPSHOT_CACHE_TTL });
            set({ projectContext: context });
          }
          if (request !== generation) return;
          progress('preparing', 32, '项目已读取，正在整理需求上下文…');
        } catch (snapshotError) {
          console.warn('[brief] project snapshot failed:', snapshotError);
          if (request !== generation) return;
          set({ projectReadError: true });
          progress('preparing', 32, '项目读取失败，继续使用当前需求生成…');
        }
      } else {
        progress('preparing', 30, '正在整理需求上下文…');
      }
      let model: { maxOutputTokens?: number } | null = null;
      try {
        const { useModelStore } = await import('./model.store');
        model = useModelStore.getState().models.get(providerId)?.find((x) => x.id === modelId) || null;
      } catch {}
      // Reasoning models spend output tokens thinking before they answer. A
      // fixed 4096 cap let DeepSeek Flash burn the whole budget mid-thought and
      // return nothing, which surfaced as the misleading "check your model
      // connection" message. Size the budget from the model itself.
      let maxTokens = briefMaxTokens(model);
      const systemPrompt = briefSystemPrompt(
        usePromptStore.getState().getPrompt('project_brief'),
        Boolean(snapshotText)
      );
      const call = (tokens: number) => window.electronAPI.chat.stream({
        providerId, modelId, silent: true, maxTokens: tokens,
        conversationId: stablePromptCacheKey('project-brief', providerId, modelId, systemPrompt, locale),
        messages: [
          cachedSystemMessage(`${systemPrompt}\nWrite the title and prompt in ${locale === 'zh' ? 'Simplified Chinese' : locale === 'zhHant' ? 'Traditional Chinese' : locale === 'ja' ? 'Japanese' : 'English'}, unless the user explicitly requests another language.`),
          { role: 'user', content: briefUserContent(idea, snapshotText) },
        ],
      });
      progress('generating', 52, '正在生成纯文本开发提示词…');
      let result = await call(maxTokens);
      if (request !== generation) return;
      let finishReason = briefFinishReason(result);
      // A truncated reply or an empty one is usually the reasoning budget
      // running out, not a dead connection: climb towards the ceiling before
      // giving up, then keep whatever usable text came back.
      for (let retry = 0; retry < 2; retry++) {
        if (finishReason !== 'length' && briefHasText(result)) break;
        if (maxTokens >= BRIEF_CEILING_OUTPUT_TOKENS) break;
        maxTokens = Math.min(Math.max(maxTokens * 2, BRIEF_FLOOR_OUTPUT_TOKENS), BRIEF_CEILING_OUTPUT_TOKENS);
        progress('retrying', Math.min(84, 64 + retry * 10), '模型输出未完成，正在用更大预算重试…', retry + 2);
        result = await call(maxTokens);
        if (request !== generation) return;
        finishReason = briefFinishReason(result);
      }
      // parseProjectBrief never throws on non-empty output: even a non-JSON
      // reply becomes an editable prompt, so step 2 always has something to
      // review before step 3 starts the work.
      progress('parsing', 92, '正在校验并清理提示词格式…');
      const brief = parseProjectBrief(result, { finishReason });
      if (briefCacheKey) briefCache.set(briefCacheKey, { brief, generatedAt: Date.now(), expiresAt: Date.now() + BRIEF_CACHE_TTL });
      set({ brief, prompt: brief.prompt, generating: false });
      progress('done', 100, '提示词已生成，可以编辑或发送给 AI。');
    } catch (e: any) {
      // Keep the i18n key (the UI renders t(error)) but log the real cause —
      // previously every failure (timeout, 401, empty reply) collapsed into one
      // opaque key with nothing in the console to diagnose.
      console.warn('[brief] generate failed:', e?.message || String(e));
      if (request === generation) {
        set({
          generating: false,
          error: briefErrorKey(e),
          errorDetail: String(e?.message || e || '').slice(0, 500) || null,
        });
        progress('error', 0, '提示词生成失败，请重试。');
      }
    }
  },
  start: async (providerId, modelId) => {
    const { brief, prompt, generating, starting } = get();
    if (!brief || !prompt.trim() || !providerId || !modelId || generating || starting) return;
    const initialConversation = useChatStore.getState().activeConversationId;
    const checkConversation = (id: string | null) => {
      if (useChatStore.getState().activeConversationId !== id) throw new Error('briefConversationChanged');
    };
    set({ starting: true, error: null, directory: null });
    try {
      // If a folder is already open, continue in it ("顺下来") instead of
      // forcing a new one. Only create ~/ConeCode Projects/<slug> when there
      // is nothing open — describing an idea never requires opening a folder.
      const existing = useWorkspaceStore.getState().rootPath;
      const isNewDir = !existing;
      const directory = existing ?? await createProjectDir(brief.title);
      if (!directory) throw new Error('briefFolderFailed');
      set({ directory });
      checkConversation(initialConversation);
      const chat = useChatStore.getState();
      const id = await chat.createConversation(providerId, modelId, directory);
      checkConversation(id);
      if (useWorkspaceStore.getState().rootPath !== directory) throw new Error('briefFolderFailed');
      await chat.renameConversation(id, brief.title);
      checkConversation(id);
      await chat.sendMessage(projectExecutionPrompt(prompt, directory, isNewDir), providerId, modelId);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      set({ error: ['briefFolderFailed', 'briefConversationChanged'].includes(code) ? code : 'briefStartFailed' });
    } finally {
      set({ starting: false });
    }
  },
}));
