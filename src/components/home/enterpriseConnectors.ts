import type { CloudWorkspace, EnterpriseState, EnterpriseTask } from './enterpriseStore';

export type ConnectorProvider = 'google-drive' | 'github';

export interface EnterpriseConnectorSettings {
  googleDrive: { enabled: boolean };
  github: { enabled: boolean; repo: string; path: string; branch: string };
}

export interface EnterpriseConnectorSnapshot {
  schema: 1;
  savedAt: number;
  owner: { email: string; name: string };
  tasks: EnterpriseTask[];
  workspaces: CloudWorkspace[];
  members: EnterpriseState['members'];
  profile: EnterpriseState['profile'];
  sharedModels: EnterpriseState['sharedModels'];
  deletedTasks: EnterpriseState['deletedTasks'];
  deletedWorkspaceIds: EnterpriseState['deletedWorkspaceIds'];
  autoPull: boolean;
  activity: EnterpriseState['activity'];
}

export interface ConnectorStatus {
  state: 'connected' | 'configured' | 'signed-out' | 'unavailable' | 'error';
  account?: string;
  detail?: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ENTERPRISE_CONNECTOR_KEY = 'conecode.enterprise.connectors.v1';
export const DEFAULT_GITHUB_PATH = '.agibase/conecode-enterprise.json';
export const DEFAULT_CONNECTOR_SETTINGS: EnterpriseConnectorSettings = {
  googleDrive: { enabled: false },
  github: { enabled: false, repo: '', path: DEFAULT_GITHUB_PATH, branch: '' },
};

function storage(): StorageLike | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

export function loadConnectorSettings(source: StorageLike | null = storage()): EnterpriseConnectorSettings {
  try {
    const parsed = JSON.parse(source?.getItem(ENTERPRISE_CONNECTOR_KEY) || 'null') as Partial<EnterpriseConnectorSettings> | null;
    return {
      googleDrive: { ...DEFAULT_CONNECTOR_SETTINGS.googleDrive, ...(parsed?.googleDrive || {}) },
      github: { ...DEFAULT_CONNECTOR_SETTINGS.github, ...(parsed?.github || {}) },
    };
  } catch {
    return DEFAULT_CONNECTOR_SETTINGS;
  }
}

export function saveConnectorSettings(settings: EnterpriseConnectorSettings, target: StorageLike | null = storage()): void {
  try { target?.setItem(ENTERPRISE_CONNECTOR_KEY, JSON.stringify(settings)); } catch { /* private mode or storage quota */ }
}

export function buildEnterpriseSnapshot(state: EnterpriseState, ownerEmail: string, now = Date.now()): EnterpriseConnectorSnapshot {
  return {
    schema: 1,
    savedAt: now,
    owner: { email: ownerEmail, name: state.profile.name },
    tasks: state.tasks,
    workspaces: state.cloudWorkspaces,
    members: state.members,
    profile: state.profile,
    sharedModels: state.sharedModels,
    deletedTasks: state.deletedTasks,
    deletedWorkspaceIds: state.deletedWorkspaceIds,
    autoPull: state.autoPull,
    activity: state.activity,
  };
}

export function serializeEnterpriseSnapshot(snapshot: EnterpriseConnectorSnapshot): string {
  return JSON.stringify(snapshot, null, 2);
}

export function parseEnterpriseSnapshot(raw: string): EnterpriseConnectorSnapshot {
  const parsed = JSON.parse(raw) as Partial<EnterpriseConnectorSnapshot>;
  if (!parsed || parsed.schema !== 1 || !Array.isArray(parsed.tasks) || !Array.isArray(parsed.workspaces)) throw new Error('连接器快照格式无效');
  return {
    schema: 1,
    savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
    owner: parsed.owner && typeof parsed.owner === 'object'
      ? { email: typeof parsed.owner.email === 'string' ? parsed.owner.email : '', name: typeof parsed.owner.name === 'string' ? parsed.owner.name : '' }
      : { email: '', name: '' },
    tasks: parsed.tasks as EnterpriseTask[],
    workspaces: parsed.workspaces as CloudWorkspace[],
    members: Array.isArray(parsed.members) ? parsed.members as EnterpriseState['members'] : [],
    profile: parsed.profile && typeof parsed.profile === 'object' ? parsed.profile as EnterpriseState['profile'] : { name: '', email: '', role: '' },
    sharedModels: parsed.sharedModels && typeof parsed.sharedModels === 'object' ? parsed.sharedModels as EnterpriseState['sharedModels'] : {},
    deletedTasks: parsed.deletedTasks && typeof parsed.deletedTasks === 'object' ? parsed.deletedTasks as EnterpriseState['deletedTasks'] : {},
    deletedWorkspaceIds: parsed.deletedWorkspaceIds && typeof parsed.deletedWorkspaceIds === 'object' ? parsed.deletedWorkspaceIds as EnterpriseState['deletedWorkspaceIds'] : {},
    autoPull: parsed.autoPull === true,
    activity: Array.isArray(parsed.activity) ? parsed.activity as EnterpriseState['activity'] : [],
  };
}

export function tenantIdForEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  if (!clean) return 'enterprise_local';
  // Keep email addresses out of Drive file names while retaining a stable
  // per-account namespace across devices.
  let hash = 2166136261;
  for (let index = 0; index < clean.length; index += 1) {
    hash ^= clean.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `enterprise_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function driveBridge() { return typeof window !== 'undefined' ? window.electronAPI?.memoryDrive : undefined; }

export async function getGoogleDriveConnectorStatus(): Promise<ConnectorStatus> {
  const bridge = driveBridge();
  if (!bridge) return { state: 'unavailable', detail: '仅桌面端支持 Google Drive 连接' };
  try {
    const status = await bridge.status();
    if (status.connected) return { state: 'connected', account: status.email, detail: '个人数据保存在 Google Drive appDataFolder' };
    if (status.configured) return { state: 'configured', detail: '已配置 OAuth，等待连接' };
    return { state: 'signed-out', detail: '需要配置 Google OAuth client id' };
  } catch (error) { return { state: 'error', detail: error instanceof Error ? error.message : '无法读取 Google Drive 状态' }; }
}

export async function connectGoogleDrive(): Promise<ConnectorStatus> {
  const bridge = driveBridge();
  if (!bridge) return { state: 'unavailable', detail: '仅桌面端支持 Google Drive 连接' };
  const result = await bridge.connect();
  if (!result.ok) return { state: 'error', detail: result.error || 'Google Drive 连接失败' };
  return getGoogleDriveConnectorStatus();
}

export async function disconnectGoogleDrive(): Promise<void> { await driveBridge()?.disconnect(); }

export async function pushGoogleDriveSnapshot(email: string, snapshot: EnterpriseConnectorSnapshot): Promise<void> {
  const bridge = driveBridge();
  if (!bridge) throw new Error('仅桌面端支持 Google Drive 连接');
  if (!(await bridge.status()).connected) throw new Error('请先连接 Google Drive');
  if (!await bridge.putObject(tenantIdForEmail(email), 'enterprise-snapshot', serializeEnterpriseSnapshot(snapshot))) throw new Error('Google Drive 快照写入失败');
}

export async function pullGoogleDriveSnapshot(email: string): Promise<EnterpriseConnectorSnapshot | null> {
  const bridge = driveBridge();
  if (!bridge) throw new Error('仅桌面端支持 Google Drive 连接');
  const raw = await bridge.getObject(tenantIdForEmail(email), 'enterprise-snapshot');
  return raw ? parseEnterpriseSnapshot(raw) : null;
}

function githubBridge() { return typeof window !== 'undefined' ? window.electronAPI?.enterprise : undefined; }

export async function getGithubConnectorStatus(repo?: string): Promise<ConnectorStatus> {
  const bridge = githubBridge();
  if (!bridge?.githubStatus) return { state: 'unavailable', detail: '当前运行环境没有 GitHub 数据连接器' };
  try {
    const status = await bridge.githubStatus(repo);
    if (status.state === 'signed-in') return { state: 'connected', account: status.login, detail: repo ? `将写入 ${repo}` : '已连接 GitHub，等待设置仓库' };
    if (status.state === 'error') return { state: 'error', detail: 'GitHub 账号状态读取失败' };
    if (status.state === 'unavailable') return { state: 'unavailable', detail: '未找到 GitHub CLI' };
    return { state: 'signed-out', detail: '请先登录 GitHub 账号' };
  } catch (error) { return { state: 'error', detail: error instanceof Error ? error.message : '无法读取 GitHub 状态' }; }
}

export async function pushGithubSnapshot(settings: EnterpriseConnectorSettings['github'], snapshot: EnterpriseConnectorSnapshot): Promise<{ url?: string }> {
  const bridge = githubBridge();
  if (!bridge?.githubPush) throw new Error('当前运行环境没有 GitHub 数据连接器');
  if (!settings.repo.trim()) throw new Error('请先填写 GitHub owner/repository');
  const result = await bridge.githubPush({ repo: settings.repo.trim(), path: settings.path.trim() || DEFAULT_GITHUB_PATH, branch: settings.branch.trim() || undefined, content: serializeEnterpriseSnapshot(snapshot), message: `Update ConeCode enterprise snapshot (${new Date(snapshot.savedAt).toISOString()})` });
  if (!result.ok) throw new Error(result.error || 'GitHub 快照写入失败');
  return { url: result.url };
}

export async function pullGithubSnapshot(settings: EnterpriseConnectorSettings['github']): Promise<EnterpriseConnectorSnapshot | null> {
  const bridge = githubBridge();
  if (!bridge?.githubPull) throw new Error('当前运行环境没有 GitHub 数据连接器');
  if (!settings.repo.trim()) throw new Error('请先填写 GitHub owner/repository');
  const result = await bridge.githubPull({ repo: settings.repo.trim(), path: settings.path.trim() || DEFAULT_GITHUB_PATH, branch: settings.branch.trim() || undefined });
  if (!result.ok) { if (result.error?.includes('不存在')) return null; throw new Error(result.error || 'GitHub 快照读取失败'); }
  return result.content ? parseEnterpriseSnapshot(result.content) : null;
}

