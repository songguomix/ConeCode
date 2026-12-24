import type { CloudWorkspace, EnterpriseTask, RemoteSnapshot } from './enterpriseStore';
import type { StorageLike } from './enterpriseStore';

export interface RemoteConfig {
  baseUrl: string;
  email: string;
  token: string;
  userName?: string;
  userId?: string;
  role?: string;
}

export const REMOTE_CONFIG_KEY = ['conecode', 'enterprise', 'remote', 'v1'].join('.');
export const DEFAULT_REMOTE_URL = 'https://account.agibase.dev';
const LEGACY_REMOTE_HOST = 'teams.agibase.dev';

function migrateLegacyRemoteUrl(raw: string): string {
  const trimmed = (raw || DEFAULT_REMOTE_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === LEGACY_REMOTE_HOST) {
      parsed.hostname = new URL(DEFAULT_REMOTE_URL).hostname;
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Let normalizeBaseUrl report malformed input later.
  }
  return trimmed;
}

type StorageGetter = () => StorageLike | null;
const defaultStorage: StorageGetter = () => {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
};

export function normalizeBaseUrl(raw: string): string {
  const trimmed = migrateLegacyRemoteUrl(raw);
  const parsed = new URL(trimmed);
  const loopbackHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !loopbackHttp) throw new Error('远端地址必须使用 HTTPS');
  return trimmed;
}

export function loadRemoteConfig(storage: StorageLike | null = defaultStorage()): RemoteConfig {
  try {
    const raw = storage?.getItem(REMOTE_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<RemoteConfig>;
      return {
        baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl ? migrateLegacyRemoteUrl(parsed.baseUrl) : DEFAULT_REMOTE_URL,
        email: typeof parsed.email === 'string' ? parsed.email : '',
        token: typeof parsed.token === 'string' ? parsed.token : '',
        ...(typeof parsed.userName === 'string' ? { userName: parsed.userName } : {}),
        ...(typeof parsed.userId === 'string' ? { userId: parsed.userId } : {}),
        ...(typeof parsed.role === 'string' ? { role: parsed.role } : {}),
      };
    }
  } catch {
    // Ignore corrupted config.
  }
  return { baseUrl: DEFAULT_REMOTE_URL, email: '', token: '' };
}

export function saveRemoteConfig(config: RemoteConfig, storage: StorageLike | null = defaultStorage()): void {
  try { storage?.setItem(REMOTE_CONFIG_KEY, JSON.stringify(config)); } catch {}
}

export interface SyncPayloadResponse extends RemoteSnapshot {
  ok: boolean;
  revision?: number;
  serverTime?: number;
  error?: string;
  applied?: number;
  user?: { id: string; email: string; name: string; role?: string };
}

export interface RemoteConnectorRecord {
  id: string;
  provider: 'google-drive' | 'github';
  scope: 'user' | 'team';
  workspaceId?: string;
  target: string;
  label?: string;
  status: string;
  updatedAt: number;
}

export interface RemoteTeamModel {
  id: string;
  name: string;
  provider: string;
  model: string;
  endpoint?: string;
  enabled: boolean;
  assignedUserIds: string[];
  updatedAt: number;
}

type RawTransport = (url: string, method: 'GET' | 'POST', token: string, body?: unknown) => Promise<{ ok: boolean; status: number; data?: unknown; error?: string }>;

async function defaultTransport(url: string, method: 'GET' | 'POST', token: string, body?: unknown): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
  const ipc = typeof window !== 'undefined' ? window.electronAPI?.enterprise?.remoteRequest : undefined;
  if (ipc) return ipc({ url, method, token: token || undefined, body });
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    const data = await response.json().catch(() => undefined);
    return { ok: response.ok, status: response.status, data, ...(data === undefined ? { error: '服务器未返回 JSON' } : {}) };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : '网络连接失败' };
  }
}

function extractErrorMessage(result: { status: number; data?: unknown; error?: string }): string {
  const serverMsg = result.data && typeof result.data === 'object' ? (result.data as { error?: unknown }).error : undefined;
  if (typeof serverMsg === 'string' && serverMsg) {
    if (result.status === 401 && serverMsg.includes('未授权')) return '登录已过期，请重新连接远端账号';
    return serverMsg;
  }
  if (result.status === 401) return '邮箱或密码不正确，或登录已过期';
  if (result.status === 0) return result.error || '无法连接远端服务器';
  return result.error || `远端请求失败（HTTP ${result.status}）`;
}

export async function loginRemote(
  baseUrlInput: string,
  email: string,
  password: string,
  transport: RawTransport = defaultTransport,
): Promise<RemoteConfig> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) throw new Error('请输入远端账号邮箱和密码');
  const result = await transport(`${baseUrl}/api/auth/login`, 'POST', '', { email: cleanEmail, password });
  const data = result.data as { ok?: boolean; token?: unknown; email?: unknown; user?: { id?: string; name?: string; role?: string } } | undefined;
  if (!result.ok || !data || data.ok !== true || typeof data.token !== 'string') {
    throw new Error(extractErrorMessage(result));
  }
  return { baseUrl, email: cleanEmail, token: data.token, userName: typeof data.user?.name === 'string' ? data.user.name : undefined, userId: data.user?.id, role: data.user?.role };
}

function parseSyncPayload(result: { ok: boolean; status: number; data?: unknown; error?: string }): SyncPayloadResponse {
  const data = result.data as Partial<SyncPayloadResponse> | undefined;
  if (!result.ok || !data || data.ok !== true || !Array.isArray(data.tasks) || !Array.isArray(data.workspaces)) {
    throw new Error(extractErrorMessage(result));
  }
  return data as SyncPayloadResponse;
}

export async function pullRemoteSync(config: RemoteConfig, transport: RawTransport = defaultTransport): Promise<SyncPayloadResponse> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/sync`, 'GET', config.token);
  return parseSyncPayload(result);
}

export async function pushRemoteSync(
  config: RemoteConfig,
  payload: { tasks: EnterpriseTask[]; workspaces: CloudWorkspace[]; deletedIds: Record<string, number>; deletedWorkspaceIds?: Record<string, number> },
  transport: RawTransport = defaultTransport,
): Promise<SyncPayloadResponse> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/sync`, 'POST', config.token, payload);
  return parseSyncPayload(result);
}

export async function listRemoteTeamModels(
  config: RemoteConfig,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamModel[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/team/models`, 'GET', config.token);
  const data = result.data as { ok?: boolean; models?: unknown } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.models)) throw new Error(extractErrorMessage(result));
  return data.models as RemoteTeamModel[];
}

export async function saveRemoteAdminModel(
  config: RemoteConfig,
  model: Pick<RemoteTeamModel, 'id' | 'name' | 'provider' | 'model'> & Partial<Pick<RemoteTeamModel, 'endpoint' | 'enabled' | 'assignedUserIds'>>,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamModel> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/admin/models`, 'POST', config.token, model);
  const data = result.data as { ok?: boolean; model?: RemoteTeamModel } | undefined;
  if (!result.ok || !data?.ok || !data.model) throw new Error(extractErrorMessage(result));
  return data.model;
}

export async function assignRemoteTask(
  config: RemoteConfig,
  taskId: string,
  assigneeId: string,
  assignmentPrompt: string,
  transport: RawTransport = defaultTransport,
): Promise<EnterpriseTask> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/admin/tasks/assign`, 'POST', config.token, { taskId, assigneeId, assignmentPrompt });
  const data = result.data as { ok?: boolean; task?: EnterpriseTask } | undefined;
  if (!result.ok || !data?.ok || !data.task) throw new Error(extractErrorMessage(result));
  return data.task;
}

export async function claimRemoteTask(
  config: RemoteConfig,
  taskId: string,
  transport: RawTransport = defaultTransport,
): Promise<EnterpriseTask> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/tasks/claim`, 'POST', config.token, { taskId });
  const data = result.data as { ok?: boolean; task?: EnterpriseTask } | undefined;
  if (!result.ok || !data?.ok || !data.task) throw new Error(extractErrorMessage(result));
  return data.task;
}

export async function registerRemote(
  baseUrlInput: string,
  email: string,
  password: string,
  name: string,
  transport: RawTransport = defaultTransport,
): Promise<RemoteConfig> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !name.trim()) throw new Error('请输入姓名、邮箱和密码');
  const result = await transport(`${baseUrl}/api/auth/register`, 'POST', '', { email: cleanEmail, password, name: name.trim() });
  const data = result.data as { ok?: boolean; token?: unknown; user?: { id?: string; name?: string; role?: string }; error?: string } | undefined;
  if (!result.ok || !data || data.ok !== true || typeof data.token !== 'string') {
    throw new Error(extractErrorMessage(result));
  }
  return { baseUrl, email: cleanEmail, token: data.token, userName: typeof data.user?.name === 'string' ? data.user.name : name.trim(), userId: data.user?.id, role: data.user?.role };
}

export async function checkRemoteHealth(baseUrlInput: string, transport: RawTransport = defaultTransport): Promise<{ reachable: boolean; authenticated: boolean; user?: { name: string; email: string } }> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const result = await transport(`${baseUrl}/api/auth/me`, 'GET', '');
  return { reachable: result.status !== 0, authenticated: result.status === 200 && !!(result.data as any)?.ok, user: (result.data as any)?.user };
}

export async function createRemoteWorkspace(
  config: RemoteConfig,
  name: string,
  transport: RawTransport = defaultTransport,
): Promise<void> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/workspaces`, 'POST', config.token, { name });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) {
    throw new Error(extractErrorMessage(result));
  }
}

export async function inviteRemoteWorkspace(
  config: RemoteConfig,
  workspaceId: string,
  email: string,
  transport: RawTransport = defaultTransport,
): Promise<string> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/workspaces/invite`, 'POST', config.token, { workspaceId, email });
  const data = result.data as { ok?: boolean; message?: string; error?: string } | undefined;
  if (!result.ok || !data?.ok) throw new Error(extractErrorMessage(result));
  return data.message || '邀请已发送';
}

export async function listRemoteConnectors(
  config: RemoteConfig,
  transport: RawTransport = defaultTransport,
): Promise<RemoteConnectorRecord[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/connectors`, 'GET', config.token);
  const data = result.data as { ok?: boolean; connectors?: unknown } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.connectors)) throw new Error(extractErrorMessage(result));
  return data.connectors as RemoteConnectorRecord[];
}

export async function saveRemoteConnector(
  config: RemoteConfig,
  connector: { provider: 'google-drive' | 'github'; target: string; scope?: 'user' | 'team'; workspaceId?: string; label?: string },
  transport: RawTransport = defaultTransport,
): Promise<RemoteConnectorRecord> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/connectors`, 'POST', config.token, connector);
  const data = result.data as { ok?: boolean; connector?: RemoteConnectorRecord } | undefined;
  if (!result.ok || !data?.ok || !data.connector) throw new Error(extractErrorMessage(result));
  return data.connector;
}

export async function disconnectRemoteConnector(
  config: RemoteConfig,
  id: string,
  transport: RawTransport = defaultTransport,
): Promise<void> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/connectors/disconnect`, 'POST', config.token, { id });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(result));
}
