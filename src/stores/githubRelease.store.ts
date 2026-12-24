import { create } from 'zustand';
import { hasGithubCredentials, loadGithubToken, useMarketStore } from './market.store';
import { useLanguageStore } from './language.store';

export interface GithubReleaseRequest {
  /** Normalized owner/repo. */
  repo: string;
  tag: string;
  name: string;
  notes: string;
  target: string;
  /** Absolute attachment paths (the built installers). */
  files: string[];
  draft: boolean;
  prerelease: boolean;
}

export interface ReleaseOutcome {
  ok: boolean;
  message: string;
  url?: string;
}

export interface GithubReleaseProgress {
  percent: number;
  stage: string;
  status: 'running' | 'done' | 'error';
  message: string;
  fileName?: string;
  fileIndex?: number;
  fileCount?: number;
  doneFiles?: number;
  repo: string;
  tag: string;
  conversationId?: string;
  url?: string;
  startedAt: number;
  updatedAt: number;
}

/** What the caller supplies; the store fills the defaults on admission. */
export interface GithubReleaseInput {
  repo: string;
  tag: string;
  name?: string;
  notes?: string;
  target?: string;
  files: string[];
  draft?: boolean;
  prerelease?: boolean;
}

interface ReleaseState {
  pending: GithubReleaseRequest | null;
  busy: boolean;
  progress: GithubReleaseProgress | null;
  publish: (partial: GithubReleaseInput, options?: { conversationId?: string }) => Promise<ReleaseOutcome>;
  dismissProgress: () => void;
  request: (partial: GithubReleaseInput) => Promise<ReleaseOutcome>;
  confirm: () => void;
  cancel: () => void;
}

function releaseRequest(partial: GithubReleaseInput): GithubReleaseRequest {
  return {
    repo: partial.repo,
    tag: partial.tag,
    name: partial.name?.trim() || partial.tag,
    notes: partial.notes || '',
    target: partial.target || 'main',
    files: partial.files,
    draft: !!partial.draft,
    prerelease: !!partial.prerelease,
  };
}

async function publishRelease(
  request: GithubReleaseRequest,
  setProgress: (patch: Partial<GithubReleaseProgress>) => void,
): Promise<ReleaseOutcome> {
  try {
    const token = loadGithubToken();
    const repo = request.repo || useMarketStore.getState().repo;
    if (!token && !await hasGithubCredentials()) {
      return { ok: false, message: useLanguageStore.getState().t('releaseTokenRequired') };
    }
    const { notes, ...release } = request;
    return await window.electronAPI.git.publishRelease({ ...release, body: notes || undefined, token: token || undefined, repo });
  } catch {
    return { ok: false, message: useLanguageStore.getState().t('releaseFailed') };
  }
}

let settle: ((result: ReleaseOutcome) => void) | null = null;

export const useGithubReleaseStore = create<ReleaseState>((set, get) => ({
  pending: null,
  busy: false,
  progress: null,
  dismissProgress: () => {
    if (get().progress?.status !== 'running') set({ progress: null });
  },
  publish: async (partial, options) => {
    if (get().pending || get().busy || settle) return { ok: false, message: 'Error: another GitHub release is in progress.' };
    const request = releaseRequest(partial);
    const startedAt = Date.now();
    const base = {
      repo: request.repo,
      tag: request.tag,
      ...(options?.conversationId ? { conversationId: options.conversationId } : {}),
      startedAt,
    };
    const setProgress = (patch: Partial<GithubReleaseProgress>) => {
      const current = get().progress;
      const next: GithubReleaseProgress = {
        percent: current?.percent ?? 0,
        stage: current?.stage ?? 'prepare',
        status: 'running',
        message: current?.message ?? '',
        ...base,
        ...(current?.fileName ? { fileName: current.fileName } : {}),
        ...(current?.fileCount !== undefined ? { fileCount: current.fileCount } : {}),
        ...(current?.doneFiles !== undefined ? { doneFiles: current.doneFiles } : {}),
        ...patch,
        repo: request.repo,
        tag: request.tag,
        updatedAt: Date.now(),
      };
      set({ progress: next });
    };
    set({
      busy: true,
      progress: {
        percent: 1, stage: 'prepare', status: 'running', message: 'Starting release upload…',
        ...base, updatedAt: startedAt,
      },
    });
    const unsubscribe = window.electronAPI?.git?.onReleaseProgress?.((event) => {
      setProgress({
        percent: event.percent,
        stage: event.stage,
        status: event.status,
        message: event.message,
        ...(event.fileName !== undefined ? { fileName: event.fileName } : {}),
        ...(event.fileIndex !== undefined ? { fileIndex: event.fileIndex } : {}),
        ...(event.fileCount !== undefined ? { fileCount: event.fileCount } : {}),
        ...(event.doneFiles !== undefined ? { doneFiles: event.doneFiles } : {}),
      });
    });
    try {
      const outcome = await publishRelease(request, setProgress);
      const last = get().progress;
      set({
        progress: {
          percent: outcome.ok ? 100 : (last?.percent ?? 0),
          stage: outcome.ok ? 'done' : (last?.stage ?? 'upload'),
          status: outcome.ok ? 'done' : 'error',
          message: outcome.message,
          ...(last?.fileCount !== undefined ? { fileCount: last.fileCount } : {}),
          ...(outcome.ok ? { doneFiles: request.files.length } : {}),
          ...base,
          ...(outcome.url ? { url: outcome.url } : {}),
          updatedAt: Date.now(),
        },
      });
      return outcome;
    } finally {
      unsubscribe?.();
      set({ busy: false });
    }
  },
  request: async (partial) => {
    if (get().pending || get().busy || settle) {
      return { ok: false, message: 'Error: another GitHub release is awaiting confirmation. Finish or cancel it first.' };
    }
    return new Promise((resolve) => {
      settle = resolve;
      set({
        pending: releaseRequest(partial),
      });
    });
  },
  confirm: () => {
    const request = get().pending;
    if (!request || !settle) return;
    const resolve = settle;
    settle = null;
    set({ pending: null });
    void get().publish(request).then(resolve, (error) => resolve({ ok: false, message: `Error: ${String(error)}` }));
  },
  cancel: () => {
    const resolve = settle;
    settle = null;
    set({ pending: null });
    resolve?.({ ok: false, message: 'GitHub release cancelled by the user. Do not retry without a new request.' });
  },
}));
