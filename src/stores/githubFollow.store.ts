import { create } from 'zustand';
import { buildReplyDraft, sanitizeReply } from '../core/githubReply/replyText';
import { buildAiReplyMessages, decideFollowUp, extractChatText, type HandledThread } from '../core/githubReply/autoReply';
import type { ReplyLanguage, ReplyThreadContext } from '../types/githubReply.types';
import { hasGithubCredentials, loadGithubToken, normalizeRepo, useMarketStore } from './market.store';
import { useModelStore } from './model.store';

export interface GithubFollowConfig {
  /** owner/repo; empty falls back to the GitHub plugin's configured repo. */
  repo: string;
  enabled: boolean;
  intervalSec: number;
  includeIssues: boolean;
  useAi: boolean;
  language: ReplyLanguage;
}

export interface FollowLogEntry {
  id: string;
  time: number;
  number: number;
  title: string;
  kind: 'replied' | 'skipped' | 'error';
  message: string;
  url?: string;
}

export interface FollowRunSummary {
  ok: boolean;
  checked: number;
  replied: number;
  skipped: number;
  failed: number;
  text: string;
}

export interface AutoReplyOptions {
  repo?: string;
  number?: number;
  body?: string;
  language?: ReplyLanguage;
  instructions?: string;
}

interface GithubFollowState {
  config: GithubFollowConfig;
  running: boolean;
  checking: boolean;
  lastCheckAt: number | null;
  lastError: string | null;
  stats: { checked: number; replied: number };
  handled: Record<string, HandledThread>;
  logs: FollowLogEntry[];
  setConfig: (partial: Partial<GithubFollowConfig>) => void;
  start: (partial?: Partial<GithubFollowConfig>) => Promise<FollowRunSummary>;
  stop: () => void;
  runOnce: () => Promise<FollowRunSummary>;
  replyNow: (options?: AutoReplyOptions) => Promise<FollowRunSummary>;
  clearLogs: () => void;
}

const CONFIG_KEY = 'conecode.githubFollow.config';
const HANDLED_KEY = 'conecode.githubFollow.handled';
const MIN_INTERVAL_SEC = 20;

function loadConfig(): GithubFollowConfig {
  const fallback: GithubFollowConfig = {
    repo: '', enabled: false, intervalSec: 120, includeIssues: false, useAi: true, language: 'auto',
  };
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    return {
      repo: typeof raw.repo === 'string' ? raw.repo : fallback.repo,
      enabled: raw.enabled === true,
      intervalSec: Number.isFinite(raw.intervalSec) ? Math.max(MIN_INTERVAL_SEC, Math.round(raw.intervalSec)) : fallback.intervalSec,
      includeIssues: raw.includeIssues === true,
      useAi: raw.useAi !== false,
      language: raw.language === 'zh' || raw.language === 'en' || raw.language === 'auto' ? raw.language : 'auto',
    };
  } catch {
    return fallback;
  }
}

function loadHandled(): Record<string, HandledThread> {
  try {
    const parsed = JSON.parse(localStorage.getItem(HANDLED_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function persist(config: GithubFollowConfig, handled?: Record<string, HandledThread>) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    if (handled) localStorage.setItem(HANDLED_KEY, JSON.stringify(handled));
  } catch { /* non-fatal: in-memory state still works */ }
}

function clampInterval(value: number): number {
  return Number.isFinite(value) ? Math.max(MIN_INTERVAL_SEC, Math.round(value)) : 120;
}

function bridge() {
  const api = window.electronAPI?.githubReply;
  if (!api) throw new Error('GitHub reply bridge is unavailable (desktop app only).');
  return api;
}

async function resolveSelfLogin(): Promise<string | undefined> {
  const cached = useMarketStore.getState().account;
  if (cached?.state === 'signed-in' && cached.login) return cached.login;
  try {
    const status = await window.electronAPI.githubAccount?.status?.();
    return status?.state === 'signed-in' ? status.login : undefined;
  } catch {
    return undefined;
  }
}

async function composeReplyBody(context: ReplyThreadContext, language: ReplyLanguage, useAi: boolean, customBody?: string, instructions?: string): Promise<string> {
  const cleanCustom = customBody?.trim();
  if (cleanCustom) return cleanCustom;
  const fallback = buildReplyDraft(context, { language });
  if (!useAi) return fallback;
  const model = useModelStore.getState().getSelectedModel();
  if (!model || !window.electronAPI?.chat?.stream) return fallback;
  try {
    const response = await window.electronAPI.chat.stream({
      providerId: model.providerId,
      modelId: model.id,
      silent: true,
      emitChunks: false,
      maxTokens: 700,
      conversationId: `github-follow:${Math.random().toString(36).slice(2)}`,
      messages: buildAiReplyMessages(context, { language, ...(instructions ? { customInstruction: instructions } : {}) }),
    });
    const text = extractChatText(response).trim();
    return text.length >= 2 ? text : fallback;
  } catch {
    return fallback;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let bootTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers() {
  if (timer) { clearInterval(timer); timer = null; }
  if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
}

export const useGithubFollowStore = create<GithubFollowState>((set, get) => {
  const syncTimer = () => {
    clearTimers();
    const { config } = get();
    set({ running: config.enabled });
    if (!config.enabled || typeof window === 'undefined' || !window.electronAPI?.githubReply) return;
    timer = setInterval(() => { void get().runOnce(); }, config.intervalSec * 1000);
  };

  const execute = async (options: AutoReplyOptions & { force?: boolean; followConfig?: boolean } = {}): Promise<FollowRunSummary> => {
    if (get().checking) {
      return { ok: false, checked: 0, replied: 0, skipped: 0, failed: 0, text: 'Another GitHub follow-up check is already running. Try again shortly.' };
    }
    const cfg = get().config;
    const rawRepo = (options.repo?.trim() || cfg.repo.trim() || useMarketStore.getState().repo).trim();
    const repo = normalizeRepo(rawRepo);
    if (!repo) {
      const message = 'Error: set a valid GitHub repository (owner/repo) first.';
      set({ lastError: message });
      return { ok: false, checked: 0, replied: 0, skipped: 0, failed: 1, text: message };
    }
    set({ checking: true, lastError: null });
    const newLogs: FollowLogEntry[] = [];
    const pushLog = (entry: Omit<FollowLogEntry, 'id' | 'time'>) => {
      newLogs.unshift({ ...entry, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, time: Date.now() });
    };
    let checked = 0;
    let replied = 0;
    let skipped = 0;
    let failed = 0;
    try {
      const api = bridge();
      const token = loadGithubToken() || '';
      const authenticated = await hasGithubCredentials();
      const selfLogin = await resolveSelfLogin();
      let contexts: ReplyThreadContext[] = [];

      if (options.number !== undefined) {
        if (!Number.isInteger(options.number) || options.number < 1) throw new Error('Expected a positive PR/issue number.');
        const response = await api.context({ repo, token, number: options.number });
        if (!response.ok || !response.context) throw new Error(response.message || `Could not load #${options.number}.`);
        contexts = [response.context];
      } else {
        const list = await api.list({ repo, token });
        if (!list.ok) throw new Error(list.message || 'Could not list open threads.');
        const targets = list.items
          .filter(item => item.isPullRequest || cfg.includeIssues)
          .slice(0, 12);
        for (const item of targets) {
          const response = await api.context({ repo, token, number: item.number });
          if (response.ok && response.context) contexts.push(response.context);
          else {
            failed += 1;
            pushLog({ number: item.number, title: item.title, kind: 'error', message: response.message || 'Could not load thread context.' });
          }
        }
      }

      const handled = { ...get().handled };
      for (const context of contexts) {
        checked += 1;
        const key = `${repo.toLowerCase()}#${context.number}`;
        const previous = handled[key];
        const decision = decideFollowUp(context, selfLogin, previous, {
          force: options.force ?? false,
        });
        if (!decision.shouldReply) {
          skipped += 1;
          // Advance the seen marker on our own latest comment so we never spin on it.
          if (!previous || decision.marker !== previous.lastMarker) {
            handled[key] = { lastMarker: decision.marker, lastReplyAt: previous?.lastReplyAt ?? 0 };
          }
          if (decision.reason !== 'no-new-activity') {
            pushLog({ number: context.number, title: context.title, kind: 'skipped', message: decision.reason });
          }
          continue;
        }
        if (!authenticated) {
          failed += 1;
          pushLog({ number: context.number, title: context.title, kind: 'error', message: 'Sign in to GitHub or save a GitHub token before auto-replying.' });
          continue;
        }
        const rawBody = await composeReplyBody(
          context,
          options.language ?? cfg.language,
          cfg.useAi,
          options.body,
          options.instructions,
        );
        const clean = sanitizeReply(rawBody);
        if (!clean.ok) {
          failed += 1;
          pushLog({ number: context.number, title: context.title, kind: 'error', message: clean.message });
          continue;
        }
        try {
          const result = await api.post({ repo, token, number: context.number, body: clean.body });
          if (result.ok) {
            replied += 1;
            handled[key] = {
              lastMarker: typeof result.id === 'number' ? result.id : decision.marker,
              lastReplyAt: Date.now(),
            };
            pushLog({ number: context.number, title: context.title, kind: 'replied', message: clean.body.slice(0, 180), ...(result.url ? { url: result.url } : {}) });
          } else {
            failed += 1;
            pushLog({ number: context.number, title: context.title, kind: 'error', message: result.message || 'Failed to post reply.' });
          }
        } catch (error) {
          failed += 1;
          pushLog({ number: context.number, title: context.title, kind: 'error', message: String(error) });
        }
      }
      const nextHandled = pruneHandled(handled);
      const now = Date.now();
      set(s => ({
        lastCheckAt: now,
        lastError: failed && !replied ? (newLogs.find(l => l.kind === 'error')?.message ?? 'Follow-up failed') : null,
        stats: { checked: s.stats.checked + checked, replied: s.stats.replied + replied },
        handled: nextHandled,
        logs: [...newLogs, ...s.logs].slice(0, 30),
      }));
      persist(cfg, nextHandled);
      const scope = options.number !== undefined ? `${repo}#${options.number}` : repo;
      const text = `${replied ? 'Replied' : 'Checked'} ${scope}: ${replied} replied, ${skipped} skipped (no new activity / already handled), ${failed} failed (checked ${checked} threads).` +
        (failed && newLogs[0]?.message ? `\nLast issue: ${newLogs.find(l => l.kind === 'error')?.message || ''}` : '') +
        (replied ? `\nPosted replies:\n${newLogs.filter(l => l.kind === 'replied').map(l => `- ${repo}#${l.number}: ${l.url || l.message}`).join('\n')}` : '');
      return { ok: failed === 0, checked, replied, skipped, failed, text };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set(s => ({
        lastCheckAt: Date.now(),
        lastError: message,
        logs: [{ id: `${Date.now()}`, time: Date.now(), number: options.number ?? 0, title: repo, kind: 'error' as const, message }, ...s.logs].slice(0, 30),
      }));
      return { ok: false, checked, replied, skipped, failed: failed + 1, text: `Error: ${message}` };
    } finally {
      set({ checking: false });
    }
  };

  return {
    config: loadConfig(),
    running: false,
    checking: false,
    lastCheckAt: null,
    lastError: null,
    stats: { checked: 0, replied: 0 },
    handled: loadHandled(),
    logs: [],
    setConfig: (partial) => {
      const prev = get().config;
      const next: GithubFollowConfig = {
        ...prev,
        ...partial,
        ...(partial.repo !== undefined ? { repo: partial.repo.trim() } : {}),
        ...(partial.intervalSec !== undefined ? { intervalSec: clampInterval(partial.intervalSec) } : {}),
      };
      persist(next);
      set({ config: next });
      if (next.enabled !== prev.enabled || next.intervalSec !== prev.intervalSec) syncTimer();
    },
    start: async (partial) => {
      const next = { ...get().config, ...partial, enabled: true, intervalSec: clampInterval(partial?.intervalSec ?? get().config.intervalSec) };
      persist(next);
      set({ config: next });
      syncTimer();
      return get().runOnce();
    },
    stop: () => {
      const next = { ...get().config, enabled: false };
      persist(next);
      clearTimers();
      set({ config: next, running: false });
    },
    runOnce: () => execute({ followConfig: true }),
    replyNow: (options = {}) => execute({ ...options, force: options.number !== undefined }),
    clearLogs: () => set({ logs: [] }),
  };
});

function pruneHandled(handled: Record<string, HandledThread>): Record<string, HandledThread> {
  const entries = Object.entries(handled);
  if (entries.length <= 600) return handled;
  entries.sort((a, b) => (b[1].lastReplyAt || 0) - (a[1].lastReplyAt || 0));
  return Object.fromEntries(entries.slice(0, 600));
}

// Resume a previously enabled full-auto follow-up once the app bridge is ready.
if (typeof window !== 'undefined' && window.electronAPI?.githubReply && useGithubFollowStore.getState().config.enabled) {
  useGithubFollowStore.setState({ running: true });
  bootTimer = setTimeout(() => {
    bootTimer = null;
    const store = useGithubFollowStore.getState();
    if (!store.config.enabled) return;
    timer = setInterval(() => { void store.runOnce(); }, store.config.intervalSec * 1000);
    void store.runOnce();
  }, 5000);
}
