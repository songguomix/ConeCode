import { create } from 'zustand';
import type { PrCheckSummary, PrMergeMethod, PrMergeResult, ReplyLanguage } from '../types/githubReply.types';
import { buildTaskPrompt, mergePulledTasks, type GithubBotTask } from '../core/githubBot/botTasks';
import { loadGithubToken, normalizeRepo, useMarketStore } from './market.store';
import { useModelStore } from './model.store';
import { useGithubFollowStore } from './githubFollow.store';

export interface GithubBotConfig {
  /** owner/repo; empty falls back to the GitHub plugin's selected repo. */
  repo: string;
  enabled: boolean;
  intervalSec: number;
  autoCheckPrs: boolean;
  autoPullTasks: boolean;
  /** Opt-in: posting comments automatically is off unless explicitly enabled. */
  autoReply: boolean;
  replyIncludeIssues: boolean;
  replyUseAi: boolean;
  replyLanguage: ReplyLanguage;
  /** Match ANY label (case-insensitive); empty pulls all open issues. */
  taskLabels: string[];
  taskAssignee: string;
  taskIncludePrs: boolean;
  /** Off by default: only launch pulled tasks into background agents when enabled. */
  taskAutoRun: boolean;
  prLimit: number;
  taskLimit: number;
}

export interface BotLogEntry {
  id: string;
  time: number;
  kind: 'pr' | 'task' | 'reply' | 'error';
  message: string;
  url?: string;
}

export interface BotCycleSummary {
  ok: boolean;
  text: string;
}

interface GithubBotState {
  config: GithubBotConfig;
  running: boolean;
  checking: boolean;
  prChecking: boolean;
  taskPulling: boolean;
  lastCheckAt: number | null;
  prCheckedAt: number | null;
  lastPullAt: number | null;
  lastError: string | null;
  prError: string | null;
  taskError: string | null;
  prChecks: PrCheckSummary[];
  tasks: GithubBotTask[];
  logs: BotLogEntry[];
  stats: { prRuns: number; taskRuns: number; tasksPulled: number; tasksLaunched: number };
  setConfig: (partial: Partial<GithubBotConfig>) => void;
  start: (partial?: Partial<GithubBotConfig>) => Promise<BotCycleSummary>;
  stop: () => void;
  runOnce: () => Promise<BotCycleSummary>;
  runPrChecks: () => Promise<{ ok: boolean; items: PrCheckSummary[]; message?: string }>;
  mergePr: (number: number, method?: PrMergeMethod, sha?: string) => Promise<PrMergeResult>;
  pullTasksNow: () => Promise<{ ok: boolean; pulled: number; added: number; launched: number; message?: string }>;
  runTask: (id: string, opts?: { auto?: boolean }) => Promise<boolean>;
  dismissTask: (id: string) => void;
  retryTask: (id: string) => void;
  clearTasks: () => void;
  clearLogs: () => void;
}

const CONFIG_KEY = 'conecode.githubBot.config';
const TASKS_KEY = 'conecode.githubBot.tasks';
const MIN_INTERVAL_SEC = 20;
const TASK_STATUSES = new Set(['pending', 'running', 'done', 'dismissed']);

function clampInterval(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(MIN_INTERVAL_SEC, Math.round(value)) : 120;
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}

function cleanLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))].slice(0, 20);
}

function normalizeConfig(raw: Partial<GithubBotConfig>, prev: GithubBotConfig): GithubBotConfig {
  const language = raw.replyLanguage ?? prev.replyLanguage;
  return {
    repo: typeof raw.repo === 'string' ? raw.repo.trim() : prev.repo,
    enabled: raw.enabled ?? prev.enabled,
    intervalSec: clampInterval(raw.intervalSec ?? prev.intervalSec),
    autoCheckPrs: raw.autoCheckPrs ?? prev.autoCheckPrs,
    autoPullTasks: raw.autoPullTasks ?? prev.autoPullTasks,
    autoReply: raw.autoReply ?? prev.autoReply,
    replyIncludeIssues: raw.replyIncludeIssues ?? prev.replyIncludeIssues,
    replyUseAi: raw.replyUseAi ?? prev.replyUseAi,
    replyLanguage: language === 'zh' || language === 'en' || language === 'auto' ? language : 'auto',
    taskLabels: raw.taskLabels !== undefined ? cleanLabels(raw.taskLabels) : prev.taskLabels,
    taskAssignee: typeof raw.taskAssignee === 'string' ? raw.taskAssignee.trim() : prev.taskAssignee,
    taskIncludePrs: raw.taskIncludePrs ?? prev.taskIncludePrs,
    taskAutoRun: raw.taskAutoRun ?? prev.taskAutoRun,
    prLimit: clampLimit(raw.prLimit ?? prev.prLimit, 10, 30),
    taskLimit: clampLimit(raw.taskLimit ?? prev.taskLimit, 20, 50),
  };
}

const DEFAULT_CONFIG: GithubBotConfig = {
  repo: '',
  enabled: false,
  intervalSec: 120,
  autoCheckPrs: true,
  autoPullTasks: true,
  autoReply: false,
  replyIncludeIssues: false,
  replyUseAi: true,
  replyLanguage: 'auto',
  taskLabels: [],
  taskAssignee: '',
  taskIncludePrs: false,
  taskAutoRun: false,
  prLimit: 10,
  taskLimit: 20,
};

function loadConfig(): GithubBotConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    return normalizeConfig(raw && typeof raw === 'object' ? raw : {}, DEFAULT_CONFIG);
  } catch {
    return DEFAULT_CONFIG;
  }
}

function loadTasks(): GithubBotTask[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TASKS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && typeof item === 'object' && typeof item.id === 'string'
      && Number.isInteger(item.number) && typeof item.title === 'string' && TASK_STATUSES.has(item.status)).slice(0, 200);
  } catch {
    return [];
  }
}

function persist(config: GithubBotConfig, tasks?: GithubBotTask[]) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    if (tasks) localStorage.setItem(TASKS_KEY, JSON.stringify(tasks));
  } catch { /* in-memory state still works */ }
}

function bridge() {
  const api = typeof window !== 'undefined' ? window.electronAPI?.githubReply : undefined;
  if (!api) throw new Error('GitHub bridge is unavailable (desktop app only).');
  return api;
}

let timer: ReturnType<typeof setInterval> | null = null;
let bootTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightCycle: Promise<BotCycleSummary> | null = null;

function clearTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}

/**
 * The Bot owns the timer. Keep the legacy follow store's options in sync and its
 * own timer disabled so replies run exactly once per Bot cycle.
 */
function syncFollowOptions(config: GithubBotConfig) {
  useGithubFollowStore.getState().setConfig({
    enabled: false,
    repo: config.repo,
    intervalSec: config.intervalSec,
    includeIssues: config.replyIncludeIssues,
    useAi: config.replyUseAi,
    language: config.replyLanguage,
  });
}

function makeLog(kind: BotLogEntry['kind'], message: string, url?: string): BotLogEntry {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    time: Date.now(),
    kind,
    message: message.slice(0, 300),
    ...(url ? { url } : {}),
  };
}

export const useGithubBotStore = create<GithubBotState>((set, get) => {
  const restartTimer = () => {
    clearTimer();
    const { config } = get();
    set({ running: config.enabled });
    syncFollowOptions(config);
    if (!config.enabled || typeof window === 'undefined' || !window.electronAPI?.githubReply) return;
    timer = setInterval(() => { void get().runOnce(); }, config.intervalSec * 1000);
  };

  const resolveRepo = (): string | null => {
    const cfg = get().config;
    const repo = normalizeRepo(cfg.repo || useMarketStore.getState().repo || '');
    return repo;
  };

  const pushLogs = (entries: BotLogEntry[]) => {
    if (!entries.length) return;
    set((s) => ({ logs: [...entries.reverse(), ...s.logs].slice(0, 80) }));
  };

  const syncFinishedTasks = async () => {
    const running = get().tasks.filter((task) => task.status === 'running' && task.conversationId);
    if (!running.length) return;
    try {
      const { useBackgroundStore } = await import('./background.store');
      const bg = useBackgroundStore.getState().tasks;
      const next = get().tasks.map((task) => {
        if (task.status !== 'running' || !task.conversationId) return task;
        const entry = bg[task.conversationId];
        return entry?.status === 'done' ? { ...task, status: 'done' as const } : task;
      });
      if (next.some((task, index) => task.status !== get().tasks[index].status)) {
        persist(get().config, next);
        set({ tasks: next });
      }
    } catch { /* status sync is best-effort */ }
  };

  return {
    config: loadConfig(),
    running: false,
    checking: false,
    prChecking: false,
    taskPulling: false,
    lastCheckAt: null,
    prCheckedAt: null,
    lastPullAt: null,
    lastError: null,
    prError: null,
    taskError: null,
    prChecks: [],
    tasks: loadTasks(),
    logs: [],
    stats: { prRuns: 0, taskRuns: 0, tasksPulled: 0, tasksLaunched: 0 },

    setConfig: (partial) => {
      const next = normalizeConfig(partial, get().config);
      persist(next);
      set({ config: next });
      restartTimer();
    },

    start: async (partial) => {
      const next = normalizeConfig({ ...partial, enabled: true }, get().config);
      persist(next);
      set({ config: next });
      restartTimer();
      return get().runOnce();
    },

    stop: () => {
      clearTimer();
      if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
      const next = { ...get().config, enabled: false };
      persist(next);
      set({ config: next, running: false });
    },

    runPrChecks: async () => {
      if (get().prChecking) return { ok: false, items: get().prChecks, message: 'PR check already running.' };
      const repo = resolveRepo();
      if (!repo) {
        const message = '请先在 GitHub 插件中选择或填写仓库（owner/repo）。';
        set({ prError: message });
        return { ok: false, items: [], message };
      }
      set({ prChecking: true, prError: null });
      try {
        const result = await bridge().checkPrs({
          repo,
          token: loadGithubToken() || '',
          limit: get().config.prLimit,
        });
        if (!result.ok) {
          set({ prError: result.message || 'PR 检查失败' });
          return { ok: false, items: get().prChecks, message: result.message };
        }
        const failures = result.items.filter((item) => item.checkState === 'failure').length;
        const conflicts = result.items.filter((item) => item.mergeable === false || item.mergeableState === 'dirty').length;
        const alert = failures || conflicts ? `${repo} PR 异常：${failures} 个 CI 失败，${conflicts} 个合并冲突` : null;
        if (alert && get().logs[0]?.message !== alert) pushLogs([makeLog('pr', alert)]);
        set((s) => ({
          prChecks: result.items,
          prCheckedAt: Date.now(),
          prError: null,
          stats: { ...s.stats, prRuns: s.stats.prRuns + 1 },
        }));
        return { ok: true, items: result.items };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set({ prError: message });
        return { ok: false, items: get().prChecks, message };
      } finally {
        set({ prChecking: false });
      }
    },

    mergePr: async (number, method = 'squash', sha) => {
      const repo = resolveRepo();
      if (!repo) return { ok: false, message: '请先在 GitHub 插件中选择或填写仓库（owner/repo）。' };
      if (!Number.isSafeInteger(number) || number < 1) return { ok: false, message: '请选择有效的 Pull Request。' };
      try {
        const result = await bridge().mergePr({
          repo,
          token: loadGithubToken() || '',
          number,
          method,
          ...(sha ? { sha } : {}),
        });
        if (result.ok) {
          pushLogs([makeLog('pr', `已合并 ${repo}#${number}。`)]);
          set((s) => ({ prChecks: s.prChecks.filter((pr) => pr.number !== number) }));
        }
        return result;
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },

    pullTasksNow: async () => {
      if (get().taskPulling) return { ok: false, pulled: 0, added: 0, launched: 0, message: 'Task pull already running.' };
      const repo = resolveRepo();
      if (!repo) {
        const message = '请先在 GitHub 插件中选择或填写仓库（owner/repo）。';
        set({ taskError: message });
        return { ok: false, pulled: 0, added: 0, launched: 0, message };
      }
      set({ taskPulling: true, taskError: null });
      let added = 0;
      try {
        const cfg = get().config;
        const result = await bridge().pullTasks({
          repo,
          token: loadGithubToken() || '',
          labels: cfg.taskLabels,
          ...(cfg.taskAssignee ? { assignee: cfg.taskAssignee } : {}),
          includePrs: cfg.taskIncludePrs,
          limit: cfg.taskLimit,
        });
        if (!result.ok) {
          const message = result.message || '任务拉取失败';
          set({ taskError: message });
          return { ok: false, pulled: 0, added: 0, launched: 0, message };
        }
        const merged = mergePulledTasks(get().tasks, result.items, repo);
        added = merged.added;
        persist(cfg, merged.tasks);
        set((s) => ({
          tasks: merged.tasks,
          lastPullAt: Date.now(),
          taskError: null,
          stats: { ...s.stats, taskRuns: s.stats.taskRuns + 1, tasksPulled: s.stats.tasksPulled + added },
        }));
        if (added > 0) pushLogs([makeLog('task', `从 ${repo} 拉取了 ${result.items.length} 个任务，新增 ${added} 个。`)]);

        let launched = 0;
        if (get().config.taskAutoRun) {
          const runningCount = get().tasks.filter((task) => task.status === 'running').length;
          const budget = Math.max(0, Math.min(2, 3 - runningCount));
          const pending = get().tasks
            .filter((task) => task.status === 'pending')
            .sort((a, b) => a.pulledAt - b.pulledAt || a.number - b.number)
            .slice(0, budget);
          for (const task of pending) {
            if (await get().runTask(task.id, { auto: true })) launched += 1;
          }
        }
        return { ok: true, pulled: result.items.length, added, launched };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        set({ taskError: message });
        return { ok: false, pulled: 0, added, launched: 0, message };
      } finally {
        set({ taskPulling: false });
      }
    },

    runTask: async (id, opts = {}) => {
      const task = get().tasks.find((item) => item.id === id);
      if (!task || task.status === 'running') return false;
      const model = useModelStore.getState().getSelectedModel();
      if (!model) {
        const message = '请先在模型选择器中选择模型，Bot 才能启动后台任务。';
        const tasks = get().tasks.map((item) => item.id === id ? { ...item, lastError: message } : item);
        persist(get().config, tasks);
        set({ tasks, taskError: message });
        if (!opts.auto) pushLogs([makeLog('error', message)]);
        return false;
      }
      try {
        const { useBackgroundStore } = await import('./background.store');
        const conversationId = await useBackgroundStore.getState().launch(buildTaskPrompt(task), {
          title: `GitHub #${task.number}: ${task.title}`.slice(0, 60),
          source: 'github-bot',
        });
        if (!conversationId) {
          const message = '后台任务未能启动（应用可能正在安装更新或模型不可用）。';
          const tasks = get().tasks.map((item) => item.id === id ? { ...item, lastError: message } : item);
          persist(get().config, tasks);
          set({ tasks, ...(opts.auto ? {} : { taskError: message }) });
          if (!opts.auto) pushLogs([makeLog('error', message)]);
          return false;
        }
        const tasks = get().tasks.map((item) => item.id === id
          ? { ...item, status: 'running' as const, conversationId, launchedAt: Date.now(), lastError: undefined }
          : item);
        persist(get().config, tasks);
        set((s) => ({
          tasks,
          taskError: null,
          stats: { ...s.stats, tasksLaunched: s.stats.tasksLaunched + 1 },
        }));
        pushLogs([makeLog('task', `已启动后台任务处理 ${task.repo}#${task.number}：${task.title}`, task.url)]);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const tasks = get().tasks.map((item) => item.id === id ? { ...item, lastError: message } : item);
        persist(get().config, tasks);
        set({ tasks });
        if (!opts.auto) pushLogs([makeLog('error', message)]);
        return false;
      }
    },

    dismissTask: (id) => {
      const tasks = get().tasks.map((task) => task.id === id ? { ...task, status: 'dismissed' as const } : task);
      persist(get().config, tasks);
      set({ tasks });
    },

    retryTask: (id) => {
      const tasks = get().tasks.map((task) => task.id === id ? { ...task, status: 'pending' as const, lastError: undefined } : task);
      persist(get().config, tasks);
      set({ tasks });
    },

    clearTasks: () => {
      const tasks = get().tasks.filter((task) => task.status === 'pending' || task.status === 'running');
      persist(get().config, tasks);
      set({ tasks });
    },

    clearLogs: () => set({ logs: [] }),

    runOnce: () => {
      if (inFlightCycle) return inFlightCycle;
      const run = (async (): Promise<BotCycleSummary> => {
        const cfg = get().config;
        const repo = resolveRepo();
        if (!repo) {
          const message = '请先在 GitHub 插件中设置有效的仓库（owner/repo）。';
          set({ lastError: message });
          return { ok: false, text: message };
        }
        set({ checking: true, lastError: null });
        try {
          syncFollowOptions(cfg);
          await syncFinishedTasks();
          const [prResult, taskResult, replyResult] = await Promise.all([
            cfg.autoCheckPrs ? get().runPrChecks() : Promise.resolve(null),
            cfg.autoPullTasks ? get().pullTasksNow() : Promise.resolve(null),
            cfg.autoReply ? useGithubFollowStore.getState().runOnce() : Promise.resolve(null),
          ]);
          const parts: string[] = [];
          if (prResult?.items !== undefined && prResult.ok) {
            const failed = prResult.items.filter((item) => item.checkState === 'failure').length;
            const conflicts = prResult.items.filter((item) => item.mergeable === false).length;
            parts.push(`PR 检查 ${prResult.items.length} 个（CI 失败 ${failed}、冲突 ${conflicts}）`);
          } else if (cfg.autoCheckPrs) parts.push(`PR 检查失败：${get().prError || prResult?.message || ''}`);
          if (taskResult) parts.push(`任务拉取 ${taskResult.pulled} 个（新增 ${taskResult.added}，启动 ${taskResult.launched}）`);
          if (replyResult) parts.push(`自动回复 ${replyResult.replied} 条（跳过 ${replyResult.skipped}，失败 ${replyResult.failed}）`);
          const ok = (!prResult || prResult.ok) && (!taskResult || taskResult.ok) && (!replyResult || replyResult.ok);
          if (replyResult?.replied) pushLogs([makeLog('reply', `自动回复了 ${replyResult.replied} 个 Issue/PR。`)]);
          set({ lastCheckAt: Date.now(), lastError: ok ? null : (get().prError || get().taskError || get().lastError) });
          return { ok, text: parts.join('；') || '没有启用的自动功能。' };
        } finally {
          set({ checking: false });
          inFlightCycle = null;
        }
      })();
      inFlightCycle = run;
      return run;
    },
  };
});

// Resume a previously enabled Bot after the Electron bridge becomes available.
if (typeof window !== 'undefined' && window.electronAPI?.githubReply && useGithubBotStore.getState().config.enabled) {
  useGithubBotStore.setState({ running: true });
  bootTimer = setTimeout(() => {
    bootTimer = null;
    const store = useGithubBotStore.getState();
    if (!store.config.enabled) return;
    clearTimer();
    timer = setInterval(() => { void store.runOnce(); }, store.config.intervalSec * 1000);
    void store.runOnce();
  }, 5000);
}
