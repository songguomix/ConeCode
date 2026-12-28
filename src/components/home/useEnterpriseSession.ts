import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useWorkspaceStore } from '../../stores/workspace.store';
import { useProviderStore } from '../../stores/provider.store';
import type { ProviderType } from '../../types/provider.types';
import {
  ENTERPRISE_STORAGE_KEY,
  applyRemoteSync,
  buildLocalWorkspace,
  loadEnterpriseState,
  saveEnterpriseState,
  clearAccountScopedEnterpriseState,
  type EnterpriseState,
} from './enterpriseStore';
import {
  DEFAULT_REMOTE_URL,
  REMOTE_CONFIG_KEY,
  loadRemoteConfig,
  pullRemoteSync,
  pushRemoteSync,
  saveRemoteConfig,
  applyRemoteAccountMetadata,
  type RemoteConfig,
  type RemoteTeamModel,
} from './remoteSync';

const SESSION_EVENT = 'conecode:enterprise-session-sync';
export const OPEN_GROUP_EVENT = 'conecode:enterprise-open-group';
/** The group whose resources are active in the composer. Kept outside the
 * dashboard so the model picker remains scoped after the dashboard unmounts. */
export const ACTIVE_GROUP_KEY = 'conecode.enterprise.activeGroup';
export const ACTIVE_GROUP_EVENT = 'conecode.enterprise-active-group';
const OWNER_KEY = 'conecode.enterprise.remote.owner';

interface SessionBroadcast {
  source: string;
  state?: EnterpriseState;
  remote?: RemoteConfig;
}

let instanceSeq = 0;
let secureReadPromise: Promise<{ token: string; e2ePassphrase: string }> | null = null;

function readSecureCredentials(): Promise<{ token: string; e2ePassphrase: string }> {
  if (!secureReadPromise) {
    secureReadPromise = (async () => {
      try {
        const token = (await window.electronAPI?.account?.getToken?.()) || '';
        const e2ePassphrase = (await window.electronAPI?.account?.getE2EPassphrase?.()) || '';
        return { token, e2ePassphrase };
      } catch {
        return { token: '', e2ePassphrase: '' };
      }
    })().finally(() => { secureReadPromise = null; });
  }
  return secureReadPromise;
}

const SHARED_PROVIDER_TYPES = new Set<ProviderType>(['openai', 'anthropic', 'gemini', 'deepseek', 'openrouter', 'custom']);
const SHARED_PROVIDER_DEFAULT_URLS: Partial<Record<ProviderType, string>> = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  deepseek: 'https://api.deepseek.com',
  openrouter: 'https://openrouter.ai/api',
};

function providerTypeForSharedModel(provider: string): ProviderType {
  const normalized = provider.trim().toLowerCase() as ProviderType;
  return SHARED_PROVIDER_TYPES.has(normalized) ? normalized : 'custom';
}

function visibleModelsForRemoteUser(
  models: RemoteTeamModel[],
  payload: { workspaces?: Array<{ id: string; ownerId?: string; adminIds?: string[] }>; user?: { id?: string; role?: string } },
  config: RemoteConfig,
): RemoteTeamModel[] {
  const userId = payload.user?.id || config.userId || '';
  const role = payload.user?.role || config.role || '';
  const workspaces = new Map((payload.workspaces || []).map((workspace) => [workspace.id, workspace]));
  return models.filter((model) => {
    const assigned = Array.isArray(model.assignedUserIds) ? model.assignedUserIds : [];
    if (!model.workspaceId) return model.enabled !== false && (!assigned.length || (!!userId && assigned.includes(userId)));
    const workspace = workspaces.get(model.workspaceId);
    if (!workspace) return false;
    const manager = role === 'admin' || workspace.ownerId === userId || workspace.adminIds?.includes(userId);
    if (manager) return true;
    return model.enabled !== false && (!assigned.length || (!!userId && assigned.includes(userId)));
  });
}

/** Hydrate visible distributed models into the local provider vault. */
let distributedProviderSyncQueue: Promise<void> = Promise.resolve();

async function hydrateDistributedModelsToProviders(models: RemoteTeamModel[]): Promise<void> {
  if (typeof window === 'undefined') return;
  const providerApi = window.electronAPI?.provider;
  if (!providerApi?.list || !providerApi.create || !providerApi.update) return;
  try {
    let providers = await providerApi.list();
    const seen = new Set<string>();
    for (const model of models) {
      if (!model || typeof model.id !== 'string' || !model.id.trim()) continue;
      // Group resources are scoped by workspace, while platform distributions
      // are global. Keep the marker unique in both cases.
      const sharedModelId = model.workspaceId ? `${model.workspaceId}:${model.id}` : model.id;
      seen.add(sharedModelId);
      const endpoint = typeof model.endpoint === 'string' ? model.endpoint.trim() : '';
      const existing = providers.find((provider) => provider.sharedModelId === sharedModelId);
      // Group resources may carry the sender's provider UUID. Preserve the
      // original adapter type when that provider already exists locally.
      const inferredType = providerTypeForSharedModel(model.providerType || model.provider || '');
      const type = inferredType === 'custom' && existing?.type && existing.type !== 'conecode-free'
        ? existing.type
        : inferredType;
      const baseUrl = endpoint || SHARED_PROVIDER_DEFAULT_URLS[type] || '';
      // Custom providers have no safe default endpoint. Keep metadata-only
      // shared resources out of the local provider list until a URL is shared.
      if (!baseUrl && !existing) continue;
      const config = {
        name: model.name?.trim() || model.provider?.trim() || model.model,
        type,
        baseUrl,
        apiKey: typeof model.apiKey === 'string' ? model.apiKey : (existing?.apiKey || ''),
        defaultModel: model.model,
        timeout: 60000,
        enabled: model.enabled !== false && !!baseUrl,
        sharedModelId,
        sharedProviderKey: model.provider?.trim() || undefined,
      };
      if (existing) {
        const updated = await providerApi.update(existing.id, config);
        if (updated) providers = providers.map((provider) => provider.id === existing.id ? updated : provider);
      } else {
        const created = await providerApi.create(config);
        if (created) providers = [...providers, created];
      }
    }
    // The authenticated collection is authoritative, so revoke providers that
    // disappeared from distribution and remove their stored credentials.
    for (const provider of providers) {
      if (provider.sharedModelId && !seen.has(provider.sharedModelId)) await providerApi.delete?.(provider.id);
    }
    await useProviderStore.getState().fetchProviders();
    const { useModelStore } = await import('../../stores/model.store');
    for (const provider of providers.filter((item) => item.sharedModelId && seen.has(item.sharedModelId) && item.enabled !== false)) {
      await useModelStore.getState().fetchModels(provider.id);
    }
  } catch (error) {
    // Provider hydration is best effort. A transient IPC failure must not log
    // the user out or make an otherwise valid remote sync fail.
    console.warn('Failed to hydrate shared model providers:', error);
  }
}

/** Serialize hydration and cleanup so an account switch cannot race a new login. */
export function syncDistributedModelsToProviders(models: RemoteTeamModel[]): Promise<void> {
  distributedProviderSyncQueue = distributedProviderSyncQueue
    .catch(() => {})
    .then(() => hydrateDistributedModelsToProviders(models));
  return distributedProviderSyncQueue;
}

function broadcast(detail: SessionBroadcast): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<SessionBroadcast>(SESSION_EVENT, { detail }));
  }
}

export type EnterpriseGroupTab = 'chat' | 'tasks' | 'models' | 'skills';

export function openGroupInWorkspace(groupId: string, targetTab: EnterpriseGroupTab = 'chat'): void {
  const ui = window;
  setActiveGroupId(groupId);
  try { ui.localStorage.setItem('conecode.enterprise.pendingGroup', JSON.stringify({ groupId, targetTab })); } catch {}
  ui.dispatchEvent(new CustomEvent<{ groupId: string; targetTab: EnterpriseGroupTab }>(OPEN_GROUP_EVENT, { detail: { groupId, targetTab } }));
}

function readActiveGroupId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(ACTIVE_GROUP_KEY)?.trim();
    return value || null;
  } catch {
    return null;
  }
}

/** Publish the selected organization group to lightweight consumers such as
 * the composer model selector. A null value clears the scope. */
export function setActiveGroupId(groupId: string | null): void {
  if (typeof window === 'undefined') return;
  const value = groupId?.trim() || null;
  try {
    if (value) window.localStorage.setItem(ACTIVE_GROUP_KEY, value);
    else window.localStorage.removeItem(ACTIVE_GROUP_KEY);
  } catch {}
  window.dispatchEvent(new CustomEvent<{ groupId: string | null }>(ACTIVE_GROUP_EVENT, { detail: { groupId: value } }));
}

/** Read the active group without mounting the full enterprise dashboard. */
export function useActiveGroupId(): string | null {
  const [groupId, setGroupId] = useState<string | null>(readActiveGroupId);
  useEffect(() => {
    const update = (next?: string | null) => setGroupId(next === undefined ? readActiveGroupId() : next);
    const onActiveGroup = (event: Event) => {
      const value = (event as CustomEvent<{ groupId?: unknown }>).detail?.groupId;
      update(typeof value === 'string' ? value : null);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === ACTIVE_GROUP_KEY) update();
    };
    window.addEventListener(ACTIVE_GROUP_EVENT, onActiveGroup);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ACTIVE_GROUP_EVENT, onActiveGroup);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return groupId;
}

/**
 * Shared enterprise workspace + remote session state. Any mounted consumer
 * (Workbench dashboard or Settings → Account & Team) receives live updates when
 * another consumer changes tasks, profile, organizations or the cloud session,
 * while the secure bearer token and E2E passphrase stay in memory only.
 */
export function useEnterpriseSession() {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const [state, setRawState] = useState<EnterpriseState>(loadEnterpriseState);
  const [remote, setRawRemote] = useState<RemoteConfig>(loadRemoteConfig);
  const stateRef = useRef(state);
  const remoteRef = useRef(remote);
  stateRef.current = state;
  remoteRef.current = remote;

  const instanceIdRef = useRef('');
  if (!instanceIdRef.current) instanceIdRef.current = `es-${Date.now().toString(36)}-${++instanceSeq}`;
  // Hydration reads safeStorage asynchronously. A user can start a new browser
  // authorization before that read finishes, so invalidate any older hydration
  // when the active session changes.
  const sessionRevisionRef = useRef(0);

  const [remoteBusy, setRemoteBusy] = useState(false);
  const [cloudProbeState, setCloudProbeState] = useState<'checking' | 'reachable' | 'offline'>('checking');
  const [remoteModels, setRemoteModels] = useState<RemoteTeamModel[]>([]);
  const remoteRevisionRef = useRef(0);

  const setState = useCallback<Dispatch<SetStateAction<EnterpriseState>>>((action) => {
    const prev = stateRef.current;
    const next = typeof action === 'function' ? action(prev) : action;
    if (Object.is(prev, next)) return;
    stateRef.current = next;
    saveEnterpriseState(next);
    setRawState(next);
    broadcast({ source: instanceIdRef.current, state: next });
  }, []);

  const setRemote = useCallback<Dispatch<SetStateAction<RemoteConfig>>>((action) => {
    const prev = remoteRef.current;
    const next = typeof action === 'function' ? action(prev) : action;
    if (Object.is(prev, next)) return;
    remoteRef.current = next;
    saveRemoteConfig(next);
    setRawRemote(next);
    broadcast({ source: instanceIdRef.current, remote: next });
  }, []);

  useEffect(() => {
    const onSession = (event: Event) => {
      const detail = (event as CustomEvent<SessionBroadcast>).detail;
      if (!detail || detail.source === instanceIdRef.current) return;
      if (detail.state) {
        stateRef.current = detail.state;
        setRawState(detail.state);
      }
      if (detail.remote) {
        remoteRef.current = detail.remote;
        setRawRemote(detail.remote);
        if (!detail.remote.token) {
          setState((current) => clearAccountScopedEnterpriseState(current));
        }
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === ENTERPRISE_STORAGE_KEY) {
        const next = loadEnterpriseState();
        if (JSON.stringify(next) !== JSON.stringify(stateRef.current)) {
          stateRef.current = next;
          setRawState(next);
        }
      } else if (event.key === REMOTE_CONFIG_KEY) {
        const metadata = loadRemoteConfig();
        const prev = remoteRef.current;
        const merged: RemoteConfig = {
          ...metadata,
          token: prev.email === metadata.email ? prev.token : '',
          ...(prev.email === metadata.email && prev.e2ePassphrase ? { e2ePassphrase: prev.e2ePassphrase } : {}),
        };
        remoteRef.current = merged;
        setRawRemote(merged);
      }
    };
    window.addEventListener(SESSION_EVENT, onSession);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SESSION_EVENT, onSession);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const runRemoteSync = useCallback(async (
    direction: 'both' | 'pull',
    cfgOverride?: RemoteConfig,
    opts?: { silent?: boolean },
  ): Promise<boolean> => {
    const cfg = cfgOverride || remoteRef.current;
    const syncRevision = sessionRevisionRef.current;
    if (!cfg.token) return false;
    if (!opts?.silent) setRemoteBusy(true);
    try {
      const current = stateRef.current;
      const localWs = rootPath ? buildLocalWorkspace(rootPath, current.profile.name, Date.now()) : null;
      const payload = direction === 'both'
        ? await pushRemoteSync(cfg, {
            tasks: current.tasks,
            workspaces: localWs ? [localWs, ...current.cloudWorkspaces.filter((ws) => ws.id !== localWs.id)] : current.cloudWorkspaces,
            deletedIds: current.deletedTasks,
            deletedWorkspaceIds: current.deletedWorkspaceIds,
            messages: Object.values(current.groupMessages).flat(),
            models: Object.values(current.groupModels).flat(),
            skills: Object.values(current.groupSkills).flat(),
          })
        : await pullRemoteSync(cfg);
      if (syncRevision !== sessionRevisionRef.current) return false;
      remoteRevisionRef.current = payload.revision || remoteRevisionRef.current;
      if (Array.isArray(payload.models)) {
        const remoteModelsPayload = payload.models as RemoteTeamModel[];
        setRemoteModels(remoteModelsPayload.filter((model) => !model.workspaceId));
        await syncDistributedModelsToProviders(visibleModelsForRemoteUser(remoteModelsPayload, payload, cfg));
      }
      if (payload.user) {
        const nextConfig = applyRemoteAccountMetadata(cfg, payload.user);
        if (nextConfig !== cfg) {
          remoteRef.current = nextConfig;
          saveRemoteConfig(nextConfig);
          setRawRemote(nextConfig);
          broadcast({ source: instanceIdRef.current, remote: nextConfig });
        }
      }
      setState((prev) => applyRemoteSync(prev, payload, Date.now(), {
        silent: opts?.silent,
        authoritativeWorkspaces: true,
      }));
      setCloudProbeState('reachable');
      return true;
    } catch (error) {
      // An older synchronization request may fail after a newer login has
      // already replaced its session. Its error must not clear the new token
      // or mark the active session offline.
      if (syncRevision !== sessionRevisionRef.current) return false;
      const message = error instanceof Error ? error.message : '云端同步失败';
      if (message.includes('重新连接') || message.includes('邮箱或密码')) {
        const cleared: RemoteConfig = { ...cfg, token: '' };
        void syncDistributedModelsToProviders([]);
        void window.electronAPI?.account?.clearToken?.();
        saveRemoteConfig(cleared);
        remoteRef.current = cleared;
        setRawRemote(cleared);
        broadcast({ source: instanceIdRef.current, remote: cleared });
        setState((current) => clearAccountScopedEnterpriseState(current));
      }
      setCloudProbeState('offline');
      return false;
    } finally {
      if (!opts?.silent) setRemoteBusy(false);
    }
  }, [rootPath, setState]);

  const connectRemote = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const sessionRevision = ++sessionRevisionRef.current;
    setRemoteBusy(true);
    try {
      if (!window.electronAPI?.account?.beginAuth) {
        throw new Error('请在 ConeCode 桌面软件中完成账号授权');
      }
      const result = await window.electronAPI.account.beginAuth();
      if (sessionRevision !== sessionRevisionRef.current) return { ok: false, message: '账号连接已被新的登录操作替代' };
      if (!result.ok || !result.token) throw new Error(result.error || '账号授权未完成');
      const cfg: RemoteConfig = {
        baseUrl: DEFAULT_REMOTE_URL,
        email: result.user?.email || '',
        token: result.token,
        userName: result.user?.name,
        userId: result.user?.id,
        accountId: result.user?.accountId,
        role: result.user?.role,
      };
      const savedPassphrase = await window.electronAPI.account.getE2EPassphrase?.();
      if (savedPassphrase) {
        cfg.encryption = 'e2e';
        cfg.e2ePassphrase = savedPassphrase;
      }
      const persistedSecurely = await window.electronAPI.account.setToken(result.token);
      saveRemoteConfig(cfg);
      remoteRef.current = cfg;
      setRawRemote(cfg);
      broadcast({ source: instanceIdRef.current, remote: cfg });
      setCloudProbeState('reachable');

      let previousOwner = '';
      try { previousOwner = window.localStorage.getItem(OWNER_KEY) || ''; window.localStorage.setItem(OWNER_KEY, cfg.email); } catch {}
      if (previousOwner && previousOwner !== cfg.email) {
        // Shared provider records contain credentials from the previous
        // account. Remove them before the new account starts syncing.
        void syncDistributedModelsToProviders([]);
        // Never carry the previous account's local profile, members or tasks
        // into another account session.
        setState((prev) => ({
          ...prev,
          tasks: [],
          cloudTasks: [],
          cloudWorkspaces: [],
          deletedTasks: {},
          deletedWorkspaceIds: {},
          members: [{ id: 'm-self', name: cfg.userName || cfg.email, role: '工作区管理员', color: '#99442E' }],
          profile: { name: cfg.userName || cfg.email, email: cfg.email, role: '工作区管理员' },
          sharedModels: {},
          groupMessages: {},
          groupModels: {},
          groupSkills: {},
          activity: [{ id: `act-account-${Date.now()}`, text: `已切换到 ${cfg.email} 的企业账号`, time: Date.now() }],
        }));
      }
      // Authorization is complete as soon as the desktop exchange returns a
      // token. Keep the account button from appearing stuck while the initial
      // workspace pull and push run in the background.
      void (async () => {
        const pullOk = await runRemoteSync('pull', cfg, { silent: true });
        if (pullOk) await runRemoteSync('both', cfg, { silent: true });
      })();
      return {
        ok: true,
        message: persistedSecurely
          ? `已登录 ${cfg.email || '云端账号'}，云端同步正在后台完成`
          : '账号已登录，但系统安全存储不可用；云端同步正在后台完成',
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '连接远端失败' };
    } finally {
      setRemoteBusy(false);
    }
  }, [runRemoteSync, setState]);

  const disconnectRemote = useCallback((): void => {
    sessionRevisionRef.current += 1;
    void syncDistributedModelsToProviders([]);
    setState((current) => clearAccountScopedEnterpriseState(current));
    const cleared: RemoteConfig = { ...remoteRef.current, token: '' };
    void window.electronAPI?.account?.clearToken?.();
    saveRemoteConfig(cleared);
    remoteRef.current = cleared;
    setRawRemote(cleared);
    broadcast({ source: instanceIdRef.current, remote: cleared });
  }, [setState]);

  // Restore secure token + E2E passphrase on mount so Settings works standalone
  // even when the Workbench dashboard is not mounted.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    let active = true;
    const hydrate = async () => {
      const hydrationRevision = sessionRevisionRef.current;
      const metadataBeforeHydration = remoteRef.current;
      const creds = await readSecureCredentials();
      if (!active) return;
      // Do not let a slow read of the previous account overwrite a login that
      // completed while the app was starting or while another settings panel
      // was mounted.
      if (hydrationRevision !== sessionRevisionRef.current) return;
      const metadata = remoteRef.current;
      if (metadata.token && metadata.token !== metadataBeforeHydration.token) return;
      const token = creds.token || metadata.token || '';
      if (token && !creds.token && window.electronAPI?.account?.setToken) {
        await window.electronAPI.account.setToken(token);
      }
      const saved: RemoteConfig = {
        ...metadata,
        token,
        ...(creds.e2ePassphrase ? { e2ePassphrase: creds.e2ePassphrase, encryption: 'e2e' as const } : {}),
      };
      remoteRef.current = saved;
      setRawRemote(saved);
      if (token) {
        saveRemoteConfig(saved);
        await runRemoteSync('pull', saved, { silent: true });
        return;
      }
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      fetch(`${saved.baseUrl}/api/auth/me`, { signal: controller.signal, headers: { Accept: 'application/json' } })
        .then((res) => { if (active) setCloudProbeState(res.status > 0 && res.status < 500 ? 'reachable' : 'offline'); })
        .catch(() => { if (active) setCloudProbeState('offline'); })
        .finally(() => window.clearTimeout(timer));
    };
    void hydrate();
    return () => { active = false; };
  }, [runRemoteSync]);

  return {
    state,
    setState,
    stateRef,
    remote,
    setRemote,
    remoteRef,
    isRemoteConnected: !!remote.token,
    remoteBusy,
    setRemoteBusy,
    cloudProbeState,
    setCloudProbeState,
    remoteModels,
    setRemoteModels,
    remoteRevisionRef,
    runRemoteSync,
    connectRemote,
    disconnectRemote,
  };
}
