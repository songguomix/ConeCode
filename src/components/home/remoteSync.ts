import type {
  CloudWorkspace, EnterpriseTask, GroupJoinRequest, GroupMessage, GroupResourceRef, GroupSharedModel, GroupSharedSkill, RemoteSnapshot, TaskStatus,
} from './enterpriseStore';
import type { StorageLike } from './enterpriseStore';
import { decryptJson, encryptJson } from '../../core/enterprise/e2e';

export interface RemoteConfig {
  baseUrl: string;
  email: string;
  token: string;
  userName?: string;
  userId?: string;
  /** Stable account identifier returned by the remote account service. */
  accountId?: string;
  role?: string;
  encryption?: 'plain' | 'e2e';
  /** Kept in memory only. saveRemoteConfig deliberately strips it. */
  e2ePassphrase?: string;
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
        ...(typeof parsed.accountId === 'string' ? { accountId: parsed.accountId } : {}),
        ...(typeof parsed.role === 'string' ? { role: parsed.role } : {}),
        encryption: parsed.encryption === 'e2e' ? 'e2e' : 'plain',
      };
    }
  } catch {
    // Ignore corrupted config.
  }
  return { baseUrl: DEFAULT_REMOTE_URL, email: '', token: '', encryption: 'plain' };
}

export function saveRemoteConfig(config: RemoteConfig, storage: StorageLike | null = defaultStorage()): void {
  try {
    // Keep the bearer token in Electron safeStorage. Renderer storage only
    // keeps account metadata, while loadRemoteConfig still accepts a legacy
    // token so an existing session can be migrated once.
    const { token: _token, e2ePassphrase: _passphrase, ...metadata } = config;
    storage?.setItem(REMOTE_CONFIG_KEY, JSON.stringify(metadata));
  } catch {}
}

export interface SyncPayloadResponse extends RemoteSnapshot {
  ok: boolean;
  revision?: number;
  serverTime?: number;
  board?: { revision: number; changed: boolean; refreshedAt: number; pollAfterMs: number };
  error?: string;
  applied?: number;
  user?: { id: string; email: string; name: string; accountId?: string; role?: string };
}

/** Merge the account metadata returned by a sync response. Avatar rendering in
 * the desktop app is derived from userName, so that field is the avatar input.
 * The remote service currently has no avatar URL or avatarId field.
 */
export function applyRemoteAccountMetadata(config: RemoteConfig, user: SyncPayloadResponse['user']): RemoteConfig {
  if (!user) return config;
  if (!user.id && !user.email && !user.name && typeof user.accountId !== 'string' && !user.role) return config;
  const next = {
    ...config,
    ...(user.id ? { userId: user.id } : {}),
    ...(user.email ? { email: user.email } : {}),
    ...(user.name ? { userName: user.name } : {}),
    ...(typeof user.accountId === 'string' ? { accountId: user.accountId } : {}),
    ...(user.role ? { role: user.role } : {}),
  };
  return next.userId === config.userId
    && next.email === config.email
    && next.userName === config.userName
    && next.accountId === config.accountId
    && next.role === config.role
    ? config
    : next;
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
  workspaceId?: string;
  name: string;
  provider: string;
  providerType?: string;
  model: string;
  endpoint?: string;
  apiKey?: string;
  enabled: boolean;
  assignedUserIds: string[];
  createdBy?: string;
  createdByName?: string;
  updatedAt: number;
}

export interface RemoteTeamSkill {
  id: string;
  workspaceId?: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  assignedUserIds: string[];
  createdBy?: string;
  createdByName?: string;
  updatedAt: number;
}

type RawTransport = (url: string, method: 'GET' | 'POST', token: string, body?: unknown) => Promise<{ ok: boolean; status: number; data?: unknown; error?: string }>;

type EncryptedWorkspaceWire = {
  id: string;
  ownerId?: string;
  memberIds?: string[];
  adminIds?: string[];
  isPersonal?: boolean;
  updatedAt: number;
  routes: Array<{
    id: string;
    status?: string;
    priority?: string;
    assigneeId?: string;
    claimedAt?: number;
    updatedAt: number;
  }>;
  ciphertext: string;
};

type EncryptedSyncResponse = {
  ok: boolean;
  encrypted?: boolean;
  revision?: number;
  serverTime?: number;
  workspaces?: EncryptedWorkspaceWire[];
  deletedIds?: Record<string, number>;
  deletedWorkspaceIds?: Record<string, number>;
  user?: { id: string; email: string; name: string; accountId?: string; role?: string };
  board?: { revision: number; changed: boolean; refreshedAt: number; pollAfterMs: number };
  error?: string;
};

type EncryptedWorkspacePayload = {
  workspace: CloudWorkspace;
  tasks: EnterpriseTask[];
  messages: GroupMessage[];
  models: GroupSharedModel[];
  skills: GroupSharedSkill[];
};

function isE2E(config: RemoteConfig): boolean {
  return config.encryption === 'e2e';
}

function requireE2EPassphrase(config: RemoteConfig): string {
  if (!isE2E(config) || !config.e2ePassphrase) throw new Error('端到端加密已开启，请先设置团队加密口令');
  return config.e2ePassphrase;
}

function workspaceForTask(task: EnterpriseTask, workspaces: CloudWorkspace[]): CloudWorkspace | undefined {
  return workspaces.find((workspace) => workspace.id === task.workspaceId)
    || workspaces.find((workspace) => workspace.isPersonal)
    || workspaces[0];
}

function groupByWorkspace<T extends { workspaceId?: string }>(items: T[] | undefined, workspaceId: string): T[] {
  return (items || []).filter((item) => (item.workspaceId || '') === workspaceId);
}

async function encryptWorkspaceSnapshot(
  input: { tasks: EnterpriseTask[]; workspaces: CloudWorkspace[]; messages?: GroupMessage[]; models?: GroupSharedModel[]; skills?: GroupSharedSkill[] },
  passphrase: string,
): Promise<EncryptedWorkspaceWire[]> {
  return Promise.all(input.workspaces.map(async (workspace) => {
    const tasks = input.tasks.filter((task) => workspaceForTask(task, input.workspaces)?.id === workspace.id);
    const payload: EncryptedWorkspacePayload = {
      workspace,
      tasks,
      messages: groupByWorkspace(input.messages, workspace.id),
      models: groupByWorkspace(input.models, workspace.id) as GroupSharedModel[],
      skills: groupByWorkspace(input.skills, workspace.id) as GroupSharedSkill[],
    };
    return {
      id: workspace.id,
      ...(workspace.ownerId ? { ownerId: workspace.ownerId } : {}),
      ...(workspace.memberIds ? { memberIds: workspace.memberIds } : {}),
      ...(workspace.adminIds ? { adminIds: workspace.adminIds } : {}),
      isPersonal: Boolean(workspace.isPersonal),
      updatedAt: workspace.updatedAt || Date.now(),
      routes: tasks.map((task) => ({
        id: task.id,
        status: task.status,
        priority: task.priority,
        ...(task.assigneeId ? { assigneeId: task.assigneeId } : {}),
        ...(task.claimedAt ? { claimedAt: task.claimedAt } : {}),
        updatedAt: task.updatedAt,
      })),
      ciphertext: await encryptJson(payload, passphrase, `workspace:${workspace.id}`),
    };
  }));
}

async function decryptWorkspaceSnapshot(data: EncryptedSyncResponse, config: RemoteConfig): Promise<SyncPayloadResponse> {
  const passphrase = requireE2EPassphrase(config);
  const workspaces: CloudWorkspace[] = [];
  const tasks: EnterpriseTask[] = [];
  const messages: GroupMessage[] = [];
  const models: GroupSharedModel[] = [];
  const skills: GroupSharedSkill[] = [];
  for (const wire of data.workspaces || []) {
    const payload = await decryptJson<EncryptedWorkspacePayload>(wire.ciphertext, passphrase, `workspace:${wire.id}`);
    const workspace = {
      ...payload.workspace,
      id: wire.id,
      ...(wire.ownerId ? { ownerId: wire.ownerId } : {}),
      ...(wire.memberIds ? { memberIds: wire.memberIds } : {}),
      ...(wire.adminIds ? { adminIds: wire.adminIds } : {}),
      isPersonal: Boolean(wire.isPersonal),
      updatedAt: wire.updatedAt || payload.workspace.updatedAt,
    };
    const routes = new Map((wire.routes || []).map((route) => [route.id, route]));
    for (const task of payload.tasks || []) {
      const route = routes.get(task.id);
      tasks.push(route ? {
        ...task,
        ...(route.status ? { status: route.status as EnterpriseTask['status'] } : {}),
        ...(route.priority ? { priority: route.priority as EnterpriseTask['priority'] } : {}),
        ...(route.assigneeId ? { assigneeId: route.assigneeId } : {}),
        ...(route.claimedAt ? { claimedAt: route.claimedAt } : {}),
        updatedAt: Math.max(task.updatedAt || 0, route.updatedAt || 0),
      } : task);
    }
    workspaces.push(workspace);
    messages.push(...(payload.messages || []));
    models.push(...(payload.models || []));
    skills.push(...(payload.skills || []));
  }
  return {
    ok: true,
    tasks,
    workspaces,
    messages,
    models,
    skills,
    deletedIds: data.deletedIds || {},
    deletedWorkspaceIds: data.deletedWorkspaceIds || {},
    revision: data.revision,
    serverTime: data.serverTime,
    board: data.board,
    user: data.user,
  };
}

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
  const data = result.data as { ok?: boolean; token?: unknown; email?: unknown; user?: { id?: string; email?: string; name?: string; accountId?: string; role?: string } } | undefined;
  if (!result.ok || !data || data.ok !== true || typeof data.token !== 'string') {
    throw new Error(extractErrorMessage(result));
  }
  return {
    baseUrl,
    email: typeof data.user?.email === 'string' && data.user.email ? data.user.email : cleanEmail,
    token: data.token,
    userName: typeof data.user?.name === 'string' ? data.user.name : undefined,
    userId: data.user?.id,
    accountId: typeof data.user?.accountId === 'string' ? data.user.accountId : undefined,
    role: data.user?.role,
  };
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
  if (isE2E(config)) {
    const result = await transport(`${config.baseUrl}/api/e2e/sync`, 'GET', config.token);
    const data = result.data as EncryptedSyncResponse | undefined;
    if (!result.ok || !data?.ok || data.encrypted !== true || !Array.isArray(data.workspaces)) throw new Error(extractErrorMessage(result));
    return decryptWorkspaceSnapshot(data, config);
  }
  const result = await transport(`${config.baseUrl}/api/sync`, 'GET', config.token);
  return parseSyncPayload(result);
}

export async function pullRemoteBoard(config: RemoteConfig, since = 0, transport: RawTransport = defaultTransport): Promise<SyncPayloadResponse> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const result = await transport(`${config.baseUrl}/api/e2e/sync?since=${encodeURIComponent(String(since))}`, 'GET', config.token);
    const data = result.data as EncryptedSyncResponse | undefined;
    if (!result.ok || !data?.ok || data.encrypted !== true || !Array.isArray(data.workspaces)) throw new Error(extractErrorMessage(result));
    return decryptWorkspaceSnapshot(data, config);
  }
  const result = await transport(`${config.baseUrl}/api/team/board?since=${encodeURIComponent(String(since))}`, 'GET', config.token);
  return parseSyncPayload(result);
}

export async function pushRemoteSync(
  config: RemoteConfig,
  payload: { tasks: EnterpriseTask[]; workspaces: CloudWorkspace[]; deletedIds: Record<string, number>; deletedWorkspaceIds?: Record<string, number>; messages?: GroupMessage[]; models?: GroupSharedModel[]; skills?: GroupSharedSkill[] },
  transport: RawTransport = defaultTransport,
): Promise<SyncPayloadResponse> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const passphrase = requireE2EPassphrase(config);
    const workspaces = await encryptWorkspaceSnapshot(payload, passphrase);
    const result = await transport(`${config.baseUrl}/api/e2e/sync`, 'POST', config.token, {
      version: 1,
      workspaces,
      deletedIds: payload.deletedIds || {},
      deletedWorkspaceIds: payload.deletedWorkspaceIds || {},
    });
    const data = result.data as EncryptedSyncResponse | undefined;
    if (!result.ok || !data?.ok || data.encrypted !== true || !Array.isArray(data.workspaces)) throw new Error(extractErrorMessage(result));
    return decryptWorkspaceSnapshot(data, config);
  }
  const result = await transport(`${config.baseUrl}/api/sync`, 'POST', config.token, payload);
  return parseSyncPayload(result);
}

async function mutateE2ESnapshot<T>(
  config: RemoteConfig,
  mutate: (snapshot: SyncPayloadResponse) => T,
  transport: RawTransport,
): Promise<{ value: T; snapshot: SyncPayloadResponse }> {
  const current = await pullRemoteSync(config, transport);
  const value = mutate(current);
  const snapshot = await pushRemoteSync(config, {
    tasks: current.tasks,
    workspaces: current.workspaces,
    deletedIds: current.deletedIds || {},
    deletedWorkspaceIds: current.deletedWorkspaceIds || {},
    messages: current.messages,
    models: current.models as GroupSharedModel[] | undefined,
    skills: current.skills,
  }, transport);
  return { value, snapshot };
}

export async function listRemoteTeamModels(
  config: RemoteConfig,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamModel[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) return ((await pullRemoteSync(config, transport)).models || []) as RemoteTeamModel[];
  const result = await transport(`${config.baseUrl}/api/team/models`, 'GET', config.token);
  const data = result.data as { ok?: boolean; models?: unknown } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.models)) throw new Error(extractErrorMessage(result));
  return data.models as RemoteTeamModel[];
}

export async function saveRemoteAdminModel(
  config: RemoteConfig,
  model: Pick<RemoteTeamModel, 'id' | 'name' | 'provider' | 'model'> & Partial<Pick<RemoteTeamModel, 'endpoint' | 'apiKey' | 'enabled' | 'assignedUserIds'>>,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamModel> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const current = ((snapshot.models || []) as RemoteTeamModel[]).find((item) => item.id === model.id);
      const next: RemoteTeamModel = {
        ...(current || {}),
        ...model,
        id: model.id || current?.id || `model-${Date.now().toString(36)}`,
        enabled: model.enabled !== false,
        assignedUserIds: model.assignedUserIds || current?.assignedUserIds || [],
        updatedAt: Date.now(),
      } as RemoteTeamModel;
      snapshot.models = [...((snapshot.models || []) as RemoteTeamModel[]).filter((item) => item.id !== next.id), next];
      return next;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/admin/models`, 'POST', config.token, model);
  const data = result.data as { ok?: boolean; model?: RemoteTeamModel } | undefined;
  if (!result.ok || !data?.ok || !data.model) throw new Error(extractErrorMessage(result));
  return data.model;
}

export async function listRemoteTeamSkills(
  config: RemoteConfig,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamSkill[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) return ((await pullRemoteSync(config, transport)).skills || []) as RemoteTeamSkill[];
  const result = await transport(`${config.baseUrl}/api/team/skills`, 'GET', config.token);
  const data = result.data as { ok?: boolean; skills?: unknown } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.skills)) throw new Error(extractErrorMessage(result));
  return data.skills as RemoteTeamSkill[];
}

export async function saveRemoteAdminSkill(
  config: RemoteConfig,
  skill: Pick<RemoteTeamSkill, 'id' | 'name' | 'description' | 'content'> & Partial<Pick<RemoteTeamSkill, 'enabled' | 'assignedUserIds'>>,
  transport: RawTransport = defaultTransport,
): Promise<RemoteTeamSkill> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const current = ((snapshot.skills || []) as RemoteTeamSkill[]).find((item) => item.id === skill.id);
      const next: RemoteTeamSkill = {
        ...(current || {}),
        ...skill,
        id: skill.id || current?.id || `skill-${Date.now().toString(36)}`,
        description: skill.description || current?.description || '',
        enabled: skill.enabled !== false,
        assignedUserIds: skill.assignedUserIds || current?.assignedUserIds || [],
        updatedAt: Date.now(),
      } as RemoteTeamSkill;
      // The legacy team-level endpoint allows skills without a workspace ID,
      // while the encrypted snapshot uses the stricter group skill shape.
      // Keep the wire-compatible value here and convert it at the snapshot
      // boundary instead of weakening the shared group model everywhere.
      snapshot.skills = [
        ...((snapshot.skills || []) as GroupSharedSkill[]).filter((item) => item.id !== next.id),
        next as GroupSharedSkill,
      ];
      return next;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/admin/skills`, 'POST', config.token, skill);
  const data = result.data as { ok?: boolean; skill?: RemoteTeamSkill } | undefined;
  if (!result.ok || !data?.ok || !data.skill) throw new Error(extractErrorMessage(result));
  return data.skill;
}

export async function addRemoteTaskNote(
  config: RemoteConfig,
  taskId: string,
  note: string,
  transport: RawTransport = defaultTransport,
): Promise<EnterpriseTask> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const task = snapshot.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error('待办不存在或你没有访问权限');
      const noteRecord = { id: `note-${Date.now().toString(36)}`, body: note, authorId: config.userId, authorName: config.userName, createdAt: Date.now() };
      task.notes = [...(task.notes || []), noteRecord].slice(-200);
      task.updatedAt = Date.now();
      return task;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/tasks/note`, 'POST', config.token, { taskId, note });
  const data = result.data as { ok?: boolean; task?: EnterpriseTask } | undefined;
  if (!result.ok || !data?.ok || !data.task) throw new Error(extractErrorMessage(result));
  return data.task;
}

export async function assignRemoteTask(
  config: RemoteConfig,
  taskId: string,
  assigneeId: string,
  assignmentPrompt: string,
  transportOrOptions: RawTransport | { status?: TaskStatus; transport?: RawTransport } = defaultTransport,
): Promise<EnterpriseTask> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const options = typeof transportOrOptions === 'function'
    ? { status: undefined, transport: transportOrOptions as RawTransport }
    : { status: transportOrOptions.status, transport: transportOrOptions.transport || defaultTransport };
  const transport = options.transport;
  const status = options.status;
  if (isE2E(config)) {
    const routeResult = await transport(`${config.baseUrl}/api/e2e/tasks/assign`, 'POST', config.token, { taskId, assigneeId, ...(status ? { status } : {}) });
    if (!routeResult.ok || !(routeResult.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(routeResult));
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const task = snapshot.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error('待办不存在或你没有访问权限');
      const targetWorkspace = snapshot.workspaces.find((ws) => ws.id === task.workspaceId);
      task.assigneeId = assigneeId;
      task.assignee = (targetWorkspace?.members || []).find((member) => member.id === assigneeId)?.name
        || (targetWorkspace?.ownerId === assigneeId ? targetWorkspace.owner : '')
        || snapshot.workspaces.flatMap((workspace) => workspace.members || []).find((member) => member.id === assigneeId)?.name
        || task.assignee;
      if (status) task.status = status;
      task.assignmentPrompt = assignmentPrompt;
      task.claimedAt = 0;
      task.updatedAt = Date.now();
      return task;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/admin/tasks/assign`, 'POST', config.token, { taskId, assigneeId, assignmentPrompt, ...(status ? { status } : {}) });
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
  if (isE2E(config)) {
    const routeResult = await transport(`${config.baseUrl}/api/e2e/tasks/claim`, 'POST', config.token, { taskId });
    if (!routeResult.ok || !(routeResult.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(routeResult));
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const task = snapshot.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error('待办不存在或你没有访问权限');
      task.assigneeId = config.userId || task.assigneeId;
      task.assignee = config.userName || task.assignee;
      task.claimedAt = Date.now();
      task.updatedAt = Date.now();
      return task;
    }, transport);
    return value;
  }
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
  const data = result.data as { ok?: boolean; token?: unknown; user?: { id?: string; email?: string; name?: string; accountId?: string; role?: string }; error?: string } | undefined;
  if (!result.ok || !data || data.ok !== true || typeof data.token !== 'string') {
    throw new Error(extractErrorMessage(result));
  }
  return {
    baseUrl,
    email: typeof data.user?.email === 'string' && data.user.email ? data.user.email : cleanEmail,
    token: data.token,
    userName: typeof data.user?.name === 'string' ? data.user.name : name.trim(),
    userId: data.user?.id,
    accountId: typeof data.user?.accountId === 'string' ? data.user.accountId : undefined,
    role: data.user?.role,
  };
}

export async function checkRemoteHealth(baseUrlInput: string, transport: RawTransport = defaultTransport): Promise<{ reachable: boolean; authenticated: boolean; user?: { name: string; email: string; accountId?: string } }> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const result = await transport(`${baseUrl}/api/auth/me`, 'GET', '');
  return { reachable: result.status !== 0, authenticated: result.status === 200 && !!(result.data as any)?.ok, user: (result.data as any)?.user };
}

export async function createRemoteWorkspace(
  config: RemoteConfig,
  name: string,
  announcement = '',
  transport: RawTransport = defaultTransport,
): Promise<CloudWorkspace> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const now = Date.now();
    const workspace: CloudWorkspace = {
      id: `ws-group-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 12) : now.toString(36)}`,
      name: name.trim(),
      rootPath: '',
      owner: config.userName || config.email,
      deviceLabel: '组织群聊',
      lastSyncedAt: now,
      updatedAt: now,
      ownerId: config.userId,
      memberIds: config.userId ? [config.userId] : [],
      adminIds: [],
      isPersonal: false,
      role: 'owner',
      announcement,
      createdAt: now,
      members: config.userId ? [{ id: config.userId, name: config.userName || config.email, email: config.email }] : [],
    };
    const result = await pushRemoteSync(config, { tasks: [], workspaces: [workspace], deletedIds: {} }, transport);
    return result.workspaces.find((item) => item.id === workspace.id) || workspace;
  }
  const result = await transport(`${config.baseUrl}/api/workspaces`, 'POST', config.token, { name, announcement });
  const data = result.data as { ok?: boolean; workspace?: CloudWorkspace } | undefined;
  if (!result.ok || !data?.ok || !data.workspace) {
    throw new Error(extractErrorMessage(result));
  }
  return data.workspace;
}

export async function inviteRemoteWorkspace(
  config: RemoteConfig,
  workspaceId: string,
  identifier: string,
  transport: RawTransport = defaultTransport,
): Promise<string> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const trimmed = identifier.trim();
  const result = await transport(`${config.baseUrl}/api/workspaces/invite`, 'POST', config.token, {
    workspaceId,
    identifier: trimmed,
    ...(trimmed.includes('@') ? { email: trimmed.toLowerCase() } : { accountId: trimmed }),
  });
  const data = result.data as { ok?: boolean; message?: string; error?: string } | undefined;
  if (!result.ok || !data?.ok) throw new Error(extractErrorMessage(result));
  return data.message || '邀请已发送';
}

/** Fetch pending membership requests for a group. Group managers only. */
export async function listRemoteGroupJoinRequests(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<GroupJoinRequest[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) return [];
  const result = await transport(
    `${config.baseUrl}/api/groups/join-requests?workspaceId=${encodeURIComponent(workspaceId)}`,
    'GET',
    config.token,
  );
  const data = result.data as { ok?: boolean; requests?: GroupJoinRequest[] } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.requests)) throw new Error(extractErrorMessage(result));
  return data.requests;
}

/** Approve or reject a pending membership request. */
export async function reviewRemoteGroupJoinRequest(
  config: RemoteConfig,
  requestId: string,
  decision: 'approve' | 'reject',
  transport: RawTransport = defaultTransport,
): Promise<{ request: GroupJoinRequest; workspace?: CloudWorkspace }> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) throw new Error('端到端加密群暂不支持云端入群审核');
  const result = await transport(`${config.baseUrl}/api/groups/join-requests/review`, 'POST', config.token, { requestId, decision });
  const data = result.data as { ok?: boolean; request?: GroupJoinRequest; workspace?: CloudWorkspace } | undefined;
  if (!result.ok || !data?.ok || !data.request) throw new Error(extractErrorMessage(result));
  return { request: data.request, ...(data.workspace ? { workspace: data.workspace } : {}) };
}

export interface RemoteJoinQrInvite {
  workspaceId: string;
  token: string;
  joinUrl: string;
  expiresAt: number;
}

/** Create a short-lived QR invitation token. The token itself grants no access. */
export async function createRemoteGroupJoinQr(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<RemoteJoinQrInvite> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) throw new Error('端到端加密群暂不支持二维码入群');
  const result = await transport(`${config.baseUrl}/api/groups/join-qr`, 'POST', config.token, { workspaceId, rotate: true });
  const data = result.data as { ok?: boolean; token?: string; joinUrl?: string; expiresAt?: number } | undefined;
  if (!result.ok || !data?.ok || !data.token || !data.joinUrl) throw new Error(extractErrorMessage(result));
  return {
    workspaceId,
    token: data.token,
    joinUrl: data.joinUrl,
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 24 * 60 * 60_000,
  };
}

/** Submit the currently signed-in user through a QR invite. Approval is still required. */
export async function requestRemoteGroupJoinByQr(
  config: RemoteConfig,
  token: string,
  transport: RawTransport = defaultTransport,
): Promise<string> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/groups/join-qr`, 'POST', config.token, { token: token.trim() });
  const data = result.data as { ok?: boolean; message?: string } | undefined;
  if (!result.ok || !data?.ok) throw new Error(extractErrorMessage(result));
  return data.message || '已提交入群申请，等待群主或管理员审核';
}

export async function listRemoteConnectors(
  config: RemoteConfig,
  transport: RawTransport = defaultTransport,
): Promise<RemoteConnectorRecord[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) return [];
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
  if (isE2E(config)) {
    return {
      id: `local-${connector.provider}`,
      provider: connector.provider,
      scope: connector.scope || 'user',
      ...(connector.workspaceId ? { workspaceId: connector.workspaceId } : {}),
      target: connector.target,
      label: connector.label || connector.target,
      status: 'local-only',
      updatedAt: Date.now(),
    };
  }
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
  if (isE2E(config)) return;
  const result = await transport(`${config.baseUrl}/api/connectors/disconnect`, 'POST', config.token, { id });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(result));
}

export async function listRemoteGroupMessages(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<GroupMessage[]> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) return (await pullRemoteSync(config, transport)).messages?.filter((message) => message.workspaceId === workspaceId) || [];
  const result = await transport(`${config.baseUrl}/api/groups/messages?workspaceId=${encodeURIComponent(workspaceId)}`, 'GET', config.token);
  const data = result.data as { ok?: boolean; messages?: GroupMessage[] } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.messages)) throw new Error(extractErrorMessage(result));
  return data.messages;
}

export async function sendRemoteGroupMessage(
  config: RemoteConfig,
  input: { workspaceId: string; body: string; kind?: 'text' | 'task'; taskId?: string; resourceRef?: GroupResourceRef; eventId?: string },
  transport: RawTransport = defaultTransport,
): Promise<GroupMessage> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const existing = input.eventId && snapshot.messages?.find((message) => (
        message.workspaceId === input.workspaceId && message.eventId === input.eventId
      ));
      if (existing) return existing;
      const message: GroupMessage = {
        id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        ...(input.eventId ? { eventId: input.eventId } : {}),
        workspaceId: input.workspaceId,
        senderId: config.userId || '',
        senderName: config.userName || config.email,
        body: input.body,
        kind: input.kind || 'text',
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.resourceRef ? { resourceRef: input.resourceRef } : {}),
        createdAt: Date.now(),
      };
      snapshot.messages = [...(snapshot.messages || []), message].slice(-2000);
      return message;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/groups/messages`, 'POST', config.token, input);
  const data = result.data as { ok?: boolean; message?: GroupMessage } | undefined;
  if (!result.ok || !data?.ok || !data.message) throw new Error(extractErrorMessage(result));
  return data.message;
}

export interface GroupResourceList<T> {
  items: T[];
  canManage: boolean;
}

export async function listRemoteGroupModels(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<GroupResourceList<GroupSharedModel>> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const snapshot = await pullRemoteSync(config, transport);
    const workspace = snapshot.workspaces.find((item) => item.id === workspaceId);
    const canManage = Boolean(workspace && (workspace.ownerId === config.userId || workspace.adminIds?.includes(config.userId || '') || config.role === 'admin'));
    const items = ((snapshot.models || []) as GroupSharedModel[])
      .filter((model) => model.workspaceId === workspaceId)
      .filter((model) => canManage || (model.enabled !== false && (!model.assignedUserIds?.length || model.assignedUserIds.includes(config.userId || ''))));
    return { items, canManage };
  }
  const result = await transport(`${config.baseUrl}/api/groups/models?workspaceId=${encodeURIComponent(workspaceId)}`, 'GET', config.token);
  const data = result.data as { ok?: boolean; models?: GroupSharedModel[]; canManage?: boolean } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.models)) throw new Error(extractErrorMessage(result));
  return { items: data.models, canManage: Boolean(data.canManage) };
}

export async function saveRemoteGroupModel(
  config: RemoteConfig,
  model: { workspaceId: string; id?: string; name: string; provider: string; providerType?: string; model: string; endpoint?: string; apiKey?: string; enabled?: boolean; assignedUserIds?: string[] },
  transport: RawTransport = defaultTransport,
): Promise<{ model: GroupSharedModel; message?: GroupMessage }> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const models = (snapshot.models || []) as GroupSharedModel[];
      // Resource IDs are scoped to a group. Keep an edit inside its own group
      // and generate a new ID when a caller accidentally reuses another
      // group's ID, matching the server-side plain-sync behavior.
      const current = models.find((item) => item.id === model.id && item.workspaceId === model.workspaceId);
      const collidingId = model.id && models.some((item) => item.id === model.id && item.workspaceId !== model.workspaceId);
      const nextId = collidingId ? `gmodel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` : (model.id || current?.id || `gmodel-${Date.now().toString(36)}`);
      const next: GroupSharedModel = {
        ...(current || {}),
        ...model,
        id: nextId,
        enabled: model.enabled === undefined ? current?.enabled !== false : model.enabled !== false,
        assignedUserIds: model.assignedUserIds || current?.assignedUserIds || [],
        updatedAt: Date.now(),
      } as GroupSharedModel;
      snapshot.models = [...models.filter((item) => !(item.id === next.id && item.workspaceId === next.workspaceId)), next];
      return { model: next };
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/groups/models`, 'POST', config.token, model);
  const data = result.data as { ok?: boolean; model?: GroupSharedModel; message?: GroupMessage } | undefined;
  if (!result.ok || !data?.ok || !data.model) throw new Error(extractErrorMessage(result));
  return { model: data.model, ...(data.message ? { message: data.message } : {}) };
}

export async function removeRemoteGroupModel(
  config: RemoteConfig,
  workspaceId: string,
  id: string,
  transport: RawTransport = defaultTransport,
): Promise<void> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    await mutateE2ESnapshot(config, (snapshot) => {
      snapshot.models = ((snapshot.models || []) as GroupSharedModel[]).filter((item) => !(item.workspaceId === workspaceId && item.id === id));
      return undefined;
    }, transport);
    return;
  }
  const result = await transport(`${config.baseUrl}/api/groups/models/remove`, 'POST', config.token, { workspaceId, id });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(result));
}

export async function listRemoteGroupSkills(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<GroupResourceList<GroupSharedSkill>> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const snapshot = await pullRemoteSync(config, transport);
    const workspace = snapshot.workspaces.find((item) => item.id === workspaceId);
    const canManage = Boolean(workspace && (workspace.ownerId === config.userId || workspace.adminIds?.includes(config.userId || '') || config.role === 'admin'));
    const items = (snapshot.skills || [])
      .filter((skill) => skill.workspaceId === workspaceId)
      .filter((skill) => canManage || (skill.enabled !== false && (!skill.assignedUserIds?.length || skill.assignedUserIds.includes(config.userId || ''))));
    return { items, canManage };
  }
  const result = await transport(`${config.baseUrl}/api/groups/skills?workspaceId=${encodeURIComponent(workspaceId)}`, 'GET', config.token);
  const data = result.data as { ok?: boolean; skills?: GroupSharedSkill[]; canManage?: boolean } | undefined;
  if (!result.ok || !data?.ok || !Array.isArray(data.skills)) throw new Error(extractErrorMessage(result));
  return { items: data.skills, canManage: Boolean(data.canManage) };
}

export async function saveRemoteGroupSkill(
  config: RemoteConfig,
  skill: { workspaceId: string; id?: string; name: string; description?: string; content: string; enabled?: boolean; assignedUserIds?: string[] },
  transport: RawTransport = defaultTransport,
): Promise<{ skill: GroupSharedSkill; message?: GroupMessage }> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      // Resource IDs are scoped to a group. Never hydrate or replace a skill
      // from another workspace when two clients happen to use the same ID.
      const skills = (snapshot.skills || []) as GroupSharedSkill[];
      const current = skills.find((item) => item.id === skill.id && item.workspaceId === skill.workspaceId);
      const collidingId = skill.id && skills.some((item) => item.id === skill.id && item.workspaceId !== skill.workspaceId);
      const nextId = collidingId
        ? `gskill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
        : (skill.id || current?.id || `gskill-${Date.now().toString(36)}`);
      const next: GroupSharedSkill = {
        ...(current || {}),
        ...skill,
        id: nextId,
        description: skill.description || current?.description || '',
        enabled: skill.enabled !== false,
        assignedUserIds: skill.assignedUserIds || current?.assignedUserIds || [],
        updatedAt: Date.now(),
      } as GroupSharedSkill;
      snapshot.skills = [
        ...(snapshot.skills || []).filter((item) => !(item.id === next.id && item.workspaceId === next.workspaceId)),
        next,
      ];
      return { skill: next };
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/groups/skills`, 'POST', config.token, skill);
  const data = result.data as { ok?: boolean; skill?: GroupSharedSkill; message?: GroupMessage } | undefined;
  if (!result.ok || !data?.ok || !data.skill) throw new Error(extractErrorMessage(result));
  return { skill: data.skill, ...(data.message ? { message: data.message } : {}) };
}

export async function removeRemoteGroupSkill(
  config: RemoteConfig,
  workspaceId: string,
  id: string,
  transport: RawTransport = defaultTransport,
): Promise<void> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    await mutateE2ESnapshot(config, (snapshot) => {
      snapshot.skills = (snapshot.skills || []).filter((item) => !(item.workspaceId === workspaceId && item.id === id));
      return undefined;
    }, transport);
    return;
  }
  const result = await transport(`${config.baseUrl}/api/groups/skills/remove`, 'POST', config.token, { workspaceId, id });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(result));
}

export async function updateRemoteGroup(
  config: RemoteConfig,
  input: { workspaceId: string; name?: string; announcement?: string; adminIds?: string[] },
  transport: RawTransport = defaultTransport,
): Promise<CloudWorkspace> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    const { value } = await mutateE2ESnapshot(config, (snapshot) => {
      const workspace = snapshot.workspaces.find((item) => item.id === input.workspaceId);
      if (!workspace) throw new Error('组织群不存在');
      if (input.name !== undefined) workspace.name = input.name;
      if (input.announcement !== undefined) workspace.announcement = input.announcement;
      if (input.adminIds !== undefined) workspace.adminIds = input.adminIds.filter((id) => id !== workspace.ownerId);
      workspace.updatedAt = Date.now();
      return workspace;
    }, transport);
    return value;
  }
  const result = await transport(`${config.baseUrl}/api/groups/update`, 'POST', config.token, input);
  const data = result.data as { ok?: boolean; workspace?: CloudWorkspace } | undefined;
  if (!result.ok || !data?.ok || !data.workspace) throw new Error(extractErrorMessage(result));
  return data.workspace;
}

/** Dissolve a group as its owner and remove all group-scoped remote data. */
export async function dissolveRemoteGroup(
  config: RemoteConfig,
  workspaceId: string,
  transport: RawTransport = defaultTransport,
): Promise<void> {
  if (!config.token) throw new Error('尚未登录远端账号');
  if (isE2E(config)) {
    await mutateE2ESnapshot(config, (snapshot) => {
      const workspace = snapshot.workspaces.find((item) => item.id === workspaceId);
      if (!workspace) throw new Error('组织群不存在');
      if (workspace.ownerId && workspace.ownerId !== config.userId) throw new Error('只有群主可以解散该群');
      const at = Date.now();
      const taskIds = snapshot.tasks.filter((task) => task.workspaceId === workspaceId).map((task) => task.id);
      snapshot.workspaces = snapshot.workspaces.filter((item) => item.id !== workspaceId);
      snapshot.tasks = snapshot.tasks.filter((task) => task.workspaceId !== workspaceId);
      snapshot.messages = (snapshot.messages || []).filter((message) => message.workspaceId !== workspaceId);
      snapshot.models = (snapshot.models || []).filter((model) => model.workspaceId !== workspaceId);
      snapshot.skills = (snapshot.skills || []).filter((skill) => skill.workspaceId !== workspaceId);
      snapshot.deletedWorkspaceIds = { ...(snapshot.deletedWorkspaceIds || {}), [workspaceId]: at };
      snapshot.deletedIds = {
        ...(snapshot.deletedIds || {}),
        ...Object.fromEntries(taskIds.map((taskId) => [taskId, at])),
      };
    }, transport);
    return;
  }
  const result = await transport(`${config.baseUrl}/api/workspaces/dissolve`, 'POST', config.token, { workspaceId });
  if (!result.ok || !(result.data as { ok?: boolean } | undefined)?.ok) throw new Error(extractErrorMessage(result));
}

export async function removeRemoteGroupMember(
  config: RemoteConfig,
  workspaceId: string,
  memberId: string,
  transport: RawTransport = defaultTransport,
): Promise<CloudWorkspace> {
  if (!config.token) throw new Error('尚未登录远端账号');
  const result = await transport(`${config.baseUrl}/api/groups/members/remove`, 'POST', config.token, { workspaceId, memberId });
  const data = result.data as { ok?: boolean; workspace?: CloudWorkspace } | undefined;
  if (!result.ok || !data?.ok || !data.workspace) throw new Error(extractErrorMessage(result));
  return data.workspace;
}
