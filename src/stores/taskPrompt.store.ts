import { create } from 'zustand';
import {
  briefFinishReason,
  briefHasText,
  parseProjectBrief,
  normalizePlainTextPrompt,
  type ProjectBrief,
} from '../core/agenda/projectBrief';
import { formatProjectSnapshot, readProjectSnapshot, type ProjectSnapshotFs } from '../core/agenda/projectSnapshot';
import { cachedSystemMessage, stablePromptCacheKey } from '../core/providers/promptCache';
import { useModelStore } from './model.store';
import { usePromptStore } from './prompt.store';
import { useWorkspaceStore } from './workspace.store';

export type TaskPromptGenerationStage = 'idle' | 'reading' | 'preparing' | 'generating' | 'retrying' | 'parsing' | 'done' | 'error';

export interface TaskPromptGenerationProgress {
  stage: TaskPromptGenerationStage;
  percent: number;
  detail: string;
  startedAt: number;
  updatedAt: number;
  attempt: number;
}

export interface TaskPromptInput {
  title: string;
  prompt: string;
  functionName?: string;
  note?: string;
}

interface TaskPromptStore {
  generating: boolean;
  progress: TaskPromptGenerationProgress | null;
  error: string | null;
  result: ProjectBrief | null;
  generate: (input: TaskPromptInput, providerId: string, modelId: string, locale: string, force?: boolean) => Promise<ProjectBrief | null>;
  cancel: () => void;
  reset: () => void;
}

const SNAPSHOT_TTL = 5 * 60 * 1000;
const RESULT_TTL = 10 * 60 * 1000;
const TASK_PROMPT_FLOOR = 4096;
const TASK_PROMPT_CEILING = 12000;

const snapshotCache = new Map<string, { text: string; expiresAt: number }>();
const resultCache = new Map<string, { value: ProjectBrief; expiresAt: number }>();
let requestCounter = 0;

const TASK_PROMPT_SYSTEM_PROMPT = `You are the requirements analyst for a coding task in an existing project. Turn the user's rough task into a concise, self-contained implementation instruction that can be sent directly to a coding agent.
Return one JSON object only: {"title":"short task title","prompt":"plain-text implementation instruction"}.
The prompt field must contain ordinary text only. Do not use Markdown headings, bullet markers, code fences, tables, bold or italic markers, horizontal rules, or link syntax. Use short paragraphs and numbered sentences.
First tell the coding agent to read the named project files and relevant tests before editing. Ground every recommendation in the supplied project snapshot and the user's request. Preserve existing behavior and uncommitted work, avoid unrelated refactors, state assumptions separately from confirmed requirements, include concrete implementation steps, edge cases, acceptance criteria, and the real verification commands available in the project. Do not claim that any work has already been performed. Keep the result focused enough to execute in one task.`;

function maxTokensForTask(model: { maxOutputTokens?: number; supportsReasoning?: boolean } | null): number {
  const declared = Number(model?.maxOutputTokens);
  const floor = model?.supportsReasoning ? 8192 : TASK_PROMPT_FLOOR;
  if (Number.isFinite(declared) && declared > 0) return Math.min(Math.floor(declared), TASK_PROMPT_CEILING);
  return floor;
}

function taskPromptKey(input: TaskPromptInput, providerId: string, modelId: string, locale: string, rootPath: string | null): string {
  return stablePromptCacheKey(
    'task-prompt-result',
    providerId,
    modelId,
    locale,
    rootPath || '',
    input.title.trim(),
    input.prompt.trim(),
    input.functionName?.trim() || '',
    input.note?.trim() || '',
  );
}

function localeName(locale: string): string {
  return locale === 'zh' ? 'Simplified Chinese' : locale === 'zhHant' ? 'Traditional Chinese' : locale === 'ja' ? 'Japanese' : 'English';
}

export const useTaskPromptStore = create<TaskPromptStore>((set, get) => ({
  generating: false,
  progress: null,
  error: null,
  result: null,

  reset: () => set({ generating: false, progress: null, error: null, result: null }),
  cancel: () => {
    requestCounter += 1;
    set({ generating: false, progress: null });
  },

  generate: async (input, providerId, modelId, locale, force = false) => {
    const roughPrompt = input.prompt.trim();
    if (!roughPrompt || !providerId || !modelId || get().generating) return null;
    const request = ++requestCounter;
    const startedAt = Date.now();
    const setProgress = (stage: TaskPromptGenerationStage, percent: number, detail: string, attempt = 1) => {
      if (request !== requestCounter) return;
      set({ progress: { stage, percent, detail, startedAt, updatedAt: Date.now(), attempt } });
    };
    const rootPath = useWorkspaceStore.getState().rootPath;
    const cacheKey = taskPromptKey(input, providerId, modelId, locale, rootPath);
    const cachedResult = !force ? resultCache.get(cacheKey) : undefined;
    if (cachedResult && cachedResult.expiresAt > Date.now()) {
      setProgress('done', 100, '提示词已从本地缓存即时恢复。');
      set({ result: cachedResult.value, generating: false, error: null });
      return cachedResult.value;
    }

    set({ generating: true, error: null, result: null });
    setProgress('reading', 10, '正在读取项目快照…');
    try {
      let snapshotText = '';
      if (rootPath) {
        const cachedSnapshot = snapshotCache.get(rootPath);
        if (cachedSnapshot && cachedSnapshot.expiresAt > Date.now()) {
          snapshotText = cachedSnapshot.text;
        } else {
          const fsAdapter: ProjectSnapshotFs = {
            readDir: (dirPath) => window.electronAPI.fs.readDir(dirPath),
            readFile: (filePath) => window.electronAPI.fs.readFile(filePath),
            join: (dirPath, name) => `${dirPath.replace(/[\\/]+$/, '')}/${name}`,
          };
          const snapshot = await readProjectSnapshot(rootPath, fsAdapter);
          snapshotText = formatProjectSnapshot(snapshot);
          snapshotCache.set(rootPath, { text: snapshotText, expiresAt: Date.now() + SNAPSHOT_TTL });
        }
      }
      if (request !== requestCounter) return null;
      setProgress('preparing', 30, '项目已读取，正在整理任务约束…');

      const model = useModelStore.getState().models.get(providerId)?.find((item) => item.id === modelId) || null;
      const systemPrompt = `${usePromptStore.getState().getPrompt('project_brief')}

${TASK_PROMPT_SYSTEM_PROMPT}
Output language: ${localeName(locale)}.`;
      const userContent = [
        snapshotText,
        snapshotText ? '' : 'No project folder is open. Use only the task information below and ask the implementation agent to inspect the project before editing.',
        `Task title: ${input.title.trim() || 'Current task'}`,
        `Function or area: ${input.functionName?.trim() || 'General development'}`,
        input.note?.trim() ? `Additional context: ${input.note.trim()}` : '',
        `User task request: ${roughPrompt}`,
      ].filter(Boolean).join('\n');
      const maxTokens = maxTokensForTask(model as any);
      const call = (tokens: number) => window.electronAPI.chat.stream({
        providerId,
        modelId,
        silent: true,
        maxTokens: tokens,
        conversationId: stablePromptCacheKey('task-prompt', cacheKey),
        messages: [
          cachedSystemMessage(systemPrompt),
          { role: 'user', content: userContent },
        ],
      });

      setProgress('generating', 52, '正在生成纯文本任务提示词…');
      let result = await call(maxTokens);
      if (request !== requestCounter) return null;
      let finishReason = briefFinishReason(result);
      // One bounded retry covers truncated reasoning responses without making
      // every request wait through the old two-retry 8k→16k→32k ladder.
      if ((finishReason === 'length' || !briefHasText(result)) && maxTokens < TASK_PROMPT_CEILING) {
        const retryTokens = Math.min(maxTokens * 2, TASK_PROMPT_CEILING);
        setProgress('retrying', 72, '模型输出未完成，正在快速重试…', 2);
        result = await call(retryTokens);
        if (request !== requestCounter) return null;
        finishReason = briefFinishReason(result);
      }
      setProgress('parsing', 92, '正在校验并清理纯文本提示词…');
      const parsed = parseProjectBrief(result, { finishReason });
      const value = { title: parsed.title, prompt: normalizePlainTextPrompt(parsed.prompt) };
      resultCache.set(cacheKey, { value, expiresAt: Date.now() + RESULT_TTL });
      set({ generating: false, result: value, error: null });
      setProgress('done', 100, '提示词已生成，可以继续编辑。');
      return value;
    } catch (error) {
      if (request !== requestCounter) return null;
      const message = error instanceof Error ? error.message : String(error);
      set({ generating: false, error: message.slice(0, 500) || '提示词生成失败' });
      setProgress('error', 0, '提示词生成失败，请重试。');
      return null;
    }
  },
}));

