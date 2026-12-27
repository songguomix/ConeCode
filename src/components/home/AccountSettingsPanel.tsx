import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Check,
  ChevronRight,
  Cloud,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import { FiGithub } from 'react-icons/fi';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../ui/empty';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '../ui/field';
import { Input } from '../ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Separator } from '../ui/separator';
import { Spinner } from '../ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { useUIStore, useWorkspaceStore } from '../../stores';
import {
  addMember,
  appendLocalGroupMessage,
  computeSyncDiff,
  createLocalGroup,
  importTasksBundle,
  pullFromCloud,
  pushToCloud,
  removeLocalGroupMember,
  removeMember,
  saveProfile,
  setAutoPull,
  setLocalGroupMemberRole,
  setTaskWorkflow,
  updateLocalGroup,
  type EnterpriseProfile,
  type EnterpriseState,
} from './enterpriseStore';
import { describeTaskWorkflowFlow } from './taskAutoRun';
import {
  inviteRemoteWorkspace,
  listRemoteTeamModels,
  removeRemoteGroupMember,
  saveRemoteAdminModel,
  updateRemoteGroup,
} from './remoteSync';
import {
  GROUP_ROLE_OPTIONS,
  canManageGroup,
  groupMemberRole,
  groupRoleBadgeLabel,
  parseGroupRoleInput,
  resolveGroupRoleTarget,
} from './teamPermissions';
import {
  buildEnterpriseSnapshot,
  connectGoogleDrive,
  disconnectGoogleDrive,
  getGithubConnectorStatus,
  getGoogleDriveConnectorStatus,
  loadConnectorSettings,
  pullGoogleDriveSnapshot,
  pushGoogleDriveSnapshot,
  saveConnectorSettings,
  type ConnectorStatus,
  type EnterpriseConnectorSettings,
  type EnterpriseConnectorSnapshot,
} from './enterpriseConnectors';
import { GroupAvatar, MemberAvatar, formatRelativeShort } from './groupUi';
import { openGroupInWorkspace, useEnterpriseSession } from './useEnterpriseSession';
import GithubAccountPanel from '../plugins/GithubAccountPanel';
import TeamSkillsPanel from './TeamSkillsPanel';

type AccountTab = 'overview' | 'orgs' | 'sync';
type AccountSubTab = AccountTab;

const ROLE_OPTIONS = ['工作区管理员', '项目负责人', '开发成员', '设计成员'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ACCOUNT_TAB_EVENT = 'conecode:account-settings-tab';
let pendingAccountTab: AccountTab | null = null;

/** Open Settings → Account & Team on a specific sub-tab, safely whether the modal is already open or just mounting. */
export function openAccountSettingsTab(tab: AccountTab): void {
  pendingAccountTab = tab;
  useUIStore.getState().openSettings('account');
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<AccountTab>(ACCOUNT_TAB_EVENT, { detail: tab }));
}

function spaceRoleLabel(role: string | undefined, ownerId: string | undefined, selfId: string, connected: boolean): string {
  if (!connected) return ownerId === 'local-self' || !ownerId ? '总管理员' : '普通成员';
  if (ownerId && ownerId === selfId) return '总管理员';
  if (role === 'owner') return '总管理员';
  if (role === 'admin') return '分管理员';
  return '普通成员';
}

export default function AccountSettingsPanel({ initialTab = 'overview' }: { initialTab?: AccountSubTab }) {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const openSettings = useUIStore((s) => s.openSettings);
  const {
    state, setState, remote, setRemote, remoteRef, isRemoteConnected,
    remoteBusy, setRemoteBusy, cloudProbeState, remoteModels, setRemoteModels,
    runRemoteSync, connectRemote, disconnectRemote,
  } = useEnterpriseSession();

  const [tab, setTab] = useState<AccountTab>(initialTab);
  useEffect(() => {
    if (pendingAccountTab) {
      setTab(pendingAccountTab);
      pendingAccountTab = null;
    }
    const onSelectTab = (event: Event) => {
      const next = (event as CustomEvent<AccountTab>).detail;
      if (next === 'overview' || next === 'orgs' || next === 'sync') setTab(next);
    };
    window.addEventListener(ACCOUNT_TAB_EVENT, onSelectTab);
    return () => window.removeEventListener(ACCOUNT_TAB_EVENT, onSelectTab);
  }, []);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  const noticeTimerRef = useRef<number | null>(null);

  const notify = useCallback((message: string, isError = false) => {
    setNotice(message);
    setNoticeIsError(isError);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 4200);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);

  const hasElectron = typeof window !== 'undefined' && !!window.electronAPI;
  const selfId = remote.userId || 'local-self';
  const selfName = state.profile.name;
  const lastSyncAt = state.lastSyncAt;

  const groups = useMemo(
    () => state.cloudWorkspaces.filter((ws) => !ws.isPersonal && !state.deletedWorkspaceIds[ws.id] && (!ws.rootPath || ws.deviceLabel === '组织群聊')),
    [state.cloudWorkspaces, state.deletedWorkspaceIds],
  );
  const personalWorkspace = useMemo(() => state.cloudWorkspaces.find((ws) => ws.isPersonal), [state.cloudWorkspaces]);

  const remoteMembers = useMemo(() => {
    const members = new Map<string, { id: string; name: string; email?: string }>();
    for (const workspace of state.cloudWorkspaces) {
      for (const member of workspace.members || []) members.set(member.id, member);
    }
    if (remote.userId && remote.email) members.set(remote.userId, { id: remote.userId, name: remote.userName || remote.email, email: remote.email });
    return [...members.values()];
  }, [remote.email, remote.userId, remote.userName, state.cloudWorkspaces]);

  // ---- Profile & member directory ----
  const [profileDraft, setProfileDraft] = useState<EnterpriseProfile>(state.profile);
  const [profileError, setProfileError] = useState('');
  useEffect(() => {
    setProfileDraft(state.profile);
    setProfileError('');
  }, [state.profile]);

  const profileEmailInvalid = !!profileDraft.email.trim() && !EMAIL_RE.test(profileDraft.email.trim());
  const profileDirty = profileDraft.name.trim() !== state.profile.name
    || profileDraft.email.trim() !== state.profile.email
    || profileDraft.role !== state.profile.role;

  const handleSaveProfile = () => {
    if (!profileDraft.name.trim()) {
      setProfileError('请填写显示姓名');
      return;
    }
    if (profileEmailInvalid) return;
    setProfileError('');
    setState((current) => saveProfile(current, profileDraft));
    notify('个人资料已保存');
  };

  const [memberDraft, setMemberDraft] = useState({ name: '', role: '' });
  const [confirmDirectoryId, setConfirmDirectoryId] = useState<string | null>(null);

  // ---- Organization invites & creation ----
  const [inviteOpenId, setInviteOpenId] = useState<string | null>(null);
  const [inviteValue, setInviteValue] = useState('');
  const [inviting, setInviting] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, { member: string; role: string; error: string }>>({});
  const [roleBusyKey, setRoleBusyKey] = useState<string | null>(null);
  const [confirmGroupMemberKey, setConfirmGroupMemberKey] = useState<string | null>(null);

  const handleInvite = async (groupId: string) => {
    const value = inviteValue.trim();
    if (!value || inviting) return;
    if (isRemoteConnected && value.includes('@') && !EMAIL_RE.test(value)) {
      notify('邮箱格式不正确，请检查后重试', true);
      return;
    }
    setInviting(true);
    try {
      if (remote.token) {
        const message = await inviteRemoteWorkspace(remote, groupId, value);
        await runRemoteSync('pull', undefined, { silent: true });
        notify(message);
      } else {
        const group = groups.find((item) => item.id === groupId);
        if (!group) throw new Error('组织群不存在');
        const memberId = `local-member-${Date.now().toString(36)}`;
        const members = [...(group.members || []), { id: memberId, name: value }];
        let next = updateLocalGroup(state, groupId, { members, memberIds: members.map((member) => member.id) });
        next = appendLocalGroupMessage(next, {
          id: `msg-sys-${Date.now().toString(36)}`,
          workspaceId: groupId,
          senderId: '',
          senderName: '群助手',
          body: `${state.profile.name} 邀请 ${value} 加入了群聊`,
          kind: 'system',
          createdAt: Date.now(),
        });
        setState(next);
        notify(`已将 ${value} 加入本机群聊`);
      }
      setInviteValue('');
      setInviteOpenId(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : '邀请失败，请稍后重试', true);
    } finally {
      setInviting(false);
    }
  };

  const handleCreateGroup = async () => {
    const name = newGroupName.trim();
    if (!name || creatingGroup) return;
    setCreatingGroup(true);
    try {
      const created = createLocalGroup(state, {
        name,
        announcement: '',
        ownerId: remote.userId || 'local-self',
        ownerName: remote.userName || state.profile.name,
        ownerEmail: remote.email || undefined,
      });
      setState(created.state);
      setNewGroupName('');
      setNewGroupOpen(false);
      if (remote.token) {
        const synced = await runRemoteSync('both', undefined, { silent: true });
        notify(synced ? `已创建组织群「${name}」并同步到云端` : `组织群「${name}」已在本机创建，云端同步稍后重试`);
      } else {
        notify(`已创建组织群「${name}」`);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '创建组织群失败', true);
    } finally {
      setCreatingGroup(false);
    }
  };

  const applyUpdatedGroup = (updated: import('./enterpriseStore').CloudWorkspace) => {
    setState((current) => ({
      ...current,
      cloudWorkspaces: current.cloudWorkspaces.map((ws) => ws.id === updated.id ? { ...ws, ...updated } : ws),
    }));
  };

  const handleGroupRoleChange = async (group: (typeof groups)[number], memberId: string, role: 'admin' | 'member') => {
    if (memberId === group.ownerId) return;
    const busyKey = `${group.id}:${memberId}`;
    setRoleBusyKey(busyKey);
    try {
      if (remote.token) {
        const nextAdminIds = role === 'admin'
          ? Array.from(new Set([...(group.adminIds || []), memberId]))
          : (group.adminIds || []).filter((id) => id !== memberId);
        const updated = await updateRemoteGroup(remote, { workspaceId: group.id, adminIds: nextAdminIds });
        applyUpdatedGroup(updated);
        await runRemoteSync('pull', undefined, { silent: true });
      } else {
        setState((current) => setLocalGroupMemberRole(current, group.id, memberId, role));
      }
      notify(role === 'admin' ? '已分配为分管理员，拥有与总管理员相同的功能' : '已调整为普通成员');
    } catch (error) {
      notify(error instanceof Error ? error.message : '角色分配失败', true);
      throw error;
    } finally {
      setRoleBusyKey(null);
    }
  };

  const handleGroupMemberRemove = async (group: (typeof groups)[number], memberId: string) => {
    if (memberId === group.ownerId) return;
    const busyKey = `${group.id}:${memberId}`;
    setRoleBusyKey(busyKey);
    try {
      if (remote.token) {
        const updated = await removeRemoteGroupMember(remote, group.id, memberId);
        applyUpdatedGroup(updated);
        await runRemoteSync('pull', undefined, { silent: true });
      } else {
        setState((current) => removeLocalGroupMember(current, group.id, memberId));
      }
      setConfirmGroupMemberKey(null);
      notify('已移出团队成员');
    } catch (error) {
      notify(error instanceof Error ? error.message : '移除成员失败', true);
    } finally {
      setRoleBusyKey(null);
    }
  };

  const submitDirectRole = async (group: (typeof groups)[number]) => {
    const draft = roleDrafts[group.id] || { member: '', role: '分管理员', error: '' };
    const role = parseGroupRoleInput(draft.role);
    if (!role) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: '角色请直接输入「分管理员」或「普通成员」' } }));
      return;
    }
    const target = resolveGroupRoleTarget(group, draft.member);
    if (target.error || !target.memberId) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: target.error || '未找到该成员' } }));
      return;
    }
    if (target.memberId === group.ownerId) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: '对方是总管理员（群主），角色固定且拥有最高权限' } }));
      return;
    }
    setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: '' } }));
    setRoleBusyKey(`${group.id}:direct`);
    try {
      await handleGroupRoleChange(group, target.memberId, role);
      setRoleDrafts((current) => ({ ...current, [group.id]: { member: '', role: draft.role, error: '' } }));
    } catch {
      // handleGroupRoleChange already notifies.
    } finally {
      setRoleBusyKey(null);
    }
  };

  const openGroupFromSettings = (groupId: string, targetTab: 'chat' | 'tasks') => {
    useUIStore.getState().setViewMode('work');
    if (useUIStore.getState().settingsOpen) useUIStore.getState().toggleSettings();
    openGroupInWorkspace(groupId, targetTab);
  };

  // ---- Platform distribution ----
  const [modelDraft, setModelDraft] = useState({ name: '', provider: '', model: '', endpoint: '' });
  const [modelSaving, setModelSaving] = useState(false);

  const refreshPlatformModels = useCallback(async () => {
    if (!remote.token) { setRemoteModels([]); return; }
    try {
      setRemoteModels((await listRemoteTeamModels(remote)).filter((m) => !m.workspaceId));
    } catch (error) {
      notify(error instanceof Error ? error.message : '平台模型刷新失败', true);
    }
  }, [notify, remote, setRemoteModels]);

  useEffect(() => {
    if (!isRemoteConnected || tab !== 'orgs') return;
    void refreshPlatformModels();
  }, [isRemoteConnected, tab, refreshPlatformModels]);

  const handleSavePlatformModel = async () => {
    if (!remote.token || remote.role !== 'admin') return;
    if (!modelDraft.name.trim() || !modelDraft.provider.trim() || !modelDraft.model.trim()) {
      notify('请填写模型名称、Provider 和模型标识', true);
      return;
    }
    setModelSaving(true);
    try {
      const saved = await saveRemoteAdminModel(remote, {
        id: `model-${modelDraft.provider.trim()}-${modelDraft.model.trim()}`.replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 100),
        name: modelDraft.name.trim(),
        provider: modelDraft.provider.trim(),
        model: modelDraft.model.trim(),
        endpoint: modelDraft.endpoint.trim(),
        enabled: true,
        assignedUserIds: [],
      });
      setRemoteModels((current) => [...current.filter((item) => item.id !== saved.id), saved]);
      setModelDraft({ name: '', provider: '', model: '', endpoint: '' });
      notify(`已分发模型「${saved.name}」`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '模型分发失败', true);
    } finally {
      setModelSaving(false);
    }
  };

  // ---- Sync & E2E ----
  const diff = useMemo(() => computeSyncDiff(state), [state]);
  const [syncing, setSyncing] = useState(false);

  const handleCloudSync = async (direction: 'both' | 'pull') => {
    setSyncing(true);
    try {
      const ok = await runRemoteSync(direction, undefined, { silent: true });
      notify(ok ? (direction === 'both' ? '已与云端完成双向同步' : '已从云端拉取最新数据') : '云端同步失败，请检查网络或重新登录', !ok);
    } finally {
      setSyncing(false);
    }
  };

  const handleLocalSnapshot = (direction: 'push' | 'pull') => {
    setState((current) => {
      if (direction === 'push') {
        const result = pushToCloud(current);
        notify(result.count ? `已推送 ${result.count} 项变更到本机团队快照` : '本机团队快照已是最新');
        return result.state;
      }
      const result = pullFromCloud(current);
      notify(result.count ? `已从本机团队快照拉取 ${result.count} 项更新` : '本机团队快照暂无新更新');
      return result.state;
    });
  };

  const [e2ePassphraseInput, setE2ePassphraseInput] = useState('');
  const [showE2ePassphrase, setShowE2ePassphrase] = useState(false);

  const handleEnableE2E = async () => {
    const passphrase = e2ePassphraseInput.trim();
    if (passphrase.length < 12) {
      notify('团队加密口令至少需要 12 个字符', true);
      return;
    }
    if (!window.electronAPI?.account?.setE2EPassphrase) {
      notify('当前环境没有系统安全存储，无法保存团队加密口令', true);
      return;
    }
    setSyncing(true);
    try {
      const stored = await window.electronAPI.account.setE2EPassphrase(passphrase);
      if (!stored) {
        notify('团队加密口令保存失败，请检查系统安全存储', true);
        return;
      }
      const next = { ...remoteRef.current, encryption: 'e2e' as const, e2ePassphrase: passphrase };
      setRemote(next);
      setE2ePassphraseInput('');
      const synced = next.token ? await runRemoteSync('both', next, { silent: true }) : true;
      notify(synced ? '端到端加密已启用，当前工作区已加密同步' : '端到端加密已启用，首次加密同步稍后重试', !synced);
    } finally {
      setSyncing(false);
    }
  };

  const handleDisableE2E = async () => {
    if (!window.confirm('关闭后，新同步内容会恢复为服务器可读格式。确认关闭端到端加密吗？')) return;
    await window.electronAPI?.account?.clearE2EPassphrase?.();
    const next = { ...remoteRef.current, encryption: 'plain' as const, e2ePassphrase: undefined };
    setRemote(next);
    notify('端到端加密已关闭，服务器不会自动解密已有密文');
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleExport = () => {
    const payload = JSON.stringify({ app: 'ConeCode Enterprise', exportedAt: new Date().toISOString(), workspaces: state.cloudWorkspaces, tasks: state.tasks }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `conecode-tasks-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('已导出团队任务包');
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed?.tasks;
      const result = importTasksBundle(state, list);
      setState(result.state);
      notify(result.count > 0 ? `已导入 ${result.count} 项新任务` : '任务包中没有可新增的任务', result.count === 0 && !Array.isArray(list));
    } catch {
      notify('任务包格式无效，请选择 JSON 文件', true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ---- Third-party connectors (Google Drive + GitHub workspace) ----
  const [connectorSettings, setConnectorSettings] = useState<EnterpriseConnectorSettings>(loadConnectorSettings);
  const [driveStatus, setDriveStatus] = useState<ConnectorStatus>({ state: 'unavailable' });
  const [githubStatus, setGithubStatus] = useState<ConnectorStatus>({ state: 'unavailable' });
  const [connectorBusy, setConnectorBusy] = useState<'drive' | 'github' | null>(null);

  const refreshConnectorStatuses = useCallback(async () => {
    const [drive, github] = await Promise.all([getGoogleDriveConnectorStatus(), getGithubConnectorStatus()]);
    setDriveStatus(drive);
    setGithubStatus(github);
  }, []);

  useEffect(() => {
    void refreshConnectorStatuses();
  }, [refreshConnectorStatuses]);

  const updateConnectorSettings = (next: EnterpriseConnectorSettings) => {
    setConnectorSettings(next);
    saveConnectorSettings(next);
  };

  const applyConnectorSnapshot = (snapshot: EnterpriseConnectorSnapshot, source: string) => {
    setState((current: EnterpriseState) => ({
      ...current,
      tasks: snapshot.tasks,
      cloudTasks: snapshot.tasks,
      cloudWorkspaces: snapshot.workspaces,
      deletedTasks: snapshot.deletedTasks,
      deletedWorkspaceIds: snapshot.deletedWorkspaceIds,
      members: snapshot.members.length ? snapshot.members : current.members,
      profile: snapshot.profile.name ? snapshot.profile : current.profile,
      sharedModels: snapshot.sharedModels,
      autoPull: snapshot.autoPull,
      lastSyncAt: Date.now(),
      activity: [{ id: `act-connector-${Date.now()}`, text: `从 ${source} 恢复了团队工作台快照`, time: Date.now() }, ...(snapshot.activity.length ? snapshot.activity : current.activity)].slice(0, 50),
    }));
  };

  const handleDriveConnect = async () => {
    setConnectorBusy('drive');
    try {
      const status = await connectGoogleDrive();
      setDriveStatus(status);
      if (status.state === 'connected') {
        updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: true } });
        notify('Google Drive 已连接');
      } else notify(status.detail || 'Google Drive 连接失败', true);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Google Drive 连接失败', true);
    } finally { setConnectorBusy(null); }
  };

  const handleDriveDisconnect = async () => {
    setConnectorBusy('drive');
    try {
      await disconnectGoogleDrive();
      updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: false } });
      setDriveStatus({ state: 'signed-out', detail: '已断开 Google Drive' });
      notify('Google Drive 已断开，云端数据不受影响');
    } finally { setConnectorBusy(null); }
  };

  const runDriveSnapshot = async (direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    setConnectorBusy('drive');
    try {
      const snapshot = buildEnterpriseSnapshot(state, remote.email || state.profile.email);
      if (direction === 'push') {
        await pushGoogleDriveSnapshot(snapshot.owner.email, snapshot);
        notify('已将工作台快照保存到 Google Drive');
      } else {
        const incoming = await pullGoogleDriveSnapshot(snapshot.owner.email);
        if (!incoming) notify('Google Drive 中还没有企业工作台快照', true);
        else { applyConnectorSnapshot(incoming, 'Google Drive'); notify('已从 Google Drive 恢复工作台快照'); }
      }
      await refreshConnectorStatuses();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Google Drive 操作失败', true);
    } finally { setConnectorBusy(null); }
  };

  const pullLatestWorkspace = async () => {
    if (!rootPath) throw new Error('请先打开要同步的本地 Git 工作区');
    if (!window.electronAPI?.git) throw new Error('当前环境不支持 GitHub 工作区同步');
    const info = await window.electronAPI.git.info(rootPath);
    if (!info.isRepo) throw new Error('当前工作区还不是 Git 仓库，请先克隆或初始化你的 GitHub 仓库');
    const branches = await window.electronAPI.git.localBranches(rootPath);
    const branch = loadConnectorSettings().github.branch.trim() || connectorSettings.github.branch.trim() || branches.current || undefined;
    const result = await window.electronAPI.git.pullProject({ cwd: rootPath, branch, originKey: branches.originKey });
    if (!result.ok) throw new Error(result.message);
    await useWorkspaceStore.getState().refreshFiles();
  };

  const runGithubProject = async (direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    if (!rootPath) {
      notify('请先打开一个本地 Git 工作区', true);
      return;
    }
    setConnectorBusy('github');
    try {
      if (direction === 'push') {
        const info = await window.electronAPI.git.info(rootPath);
        if (!info.isRepo) throw new Error('当前工作区还不是 Git 仓库，请先克隆或初始化你的 GitHub 仓库');
        const result = await window.electronAPI.git.pushProject({
          cwd: rootPath,
          commitChanges: true,
          message: 'Update workspace via ConeCode Teams',
        });
        if (!result.ok) throw new Error(result.message);
        notify(result.message);
      } else {
        await pullLatestWorkspace();
        notify('已从 GitHub 拉取最新版工作区');
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : 'GitHub 工作区操作失败', true);
    } finally { setConnectorBusy(null); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Tabs value={tab} onValueChange={(value) => { if (value === 'overview' || value === 'orgs' || value === 'sync') setTab(value); }} className="gap-4">
        <TabsList className="w-full">
          <TabsTrigger value="overview" className="flex-1">
            <Users data-icon="inline-start" />
            账号与资料
          </TabsTrigger>
          <TabsTrigger value="orgs" className="flex-1">
            <Building2 data-icon="inline-start" />
            组织与团队
          </TabsTrigger>
          <TabsTrigger value="sync" className="flex-1">
            <Cloud data-icon="inline-start" />
            同步与连接器
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {notice && (
        <div role="status" className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium ${noticeIsError ? 'border-[color-mix(in_srgb,var(--error)_25%,transparent)] bg-[var(--error-bg)] text-[var(--error)]' : 'border-border bg-muted text-foreground'}`}>
          <span className="min-w-0 break-words">{notice}</span>
          <button type="button" aria-label="关闭提示" className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground" onClick={() => setNotice('')}><X className="size-3.5" /></button>
        </div>
      )}

      {tab === 'overview' && (
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <MemberAvatar name={isRemoteConnected ? (remote.userName || state.profile.name) : state.profile.name} size={44} />
                <div className="min-w-0 flex flex-col gap-1">
                  <CardTitle className="truncate">{isRemoteConnected ? (remote.userName || state.profile.name) : state.profile.name}</CardTitle>
                  <CardDescription className="truncate text-[13px]">
                    {isRemoteConnected ? (remote.email || state.profile.email) : '当前使用本地离线工作区，登录后可跨设备同步与协作'}
                  </CardDescription>
                </div>
              </div>
              <CardAction className="flex items-center gap-1.5">
                <Badge variant={isRemoteConnected ? 'soft' : 'secondary'} className="h-6 text-[12px]">
                  {isRemoteConnected ? '已登录' : '未登录'}
                </Badge>
                {isRemoteConnected && remote.encryption === 'e2e' && (
                  <Badge variant="outline" className="h-6 text-[12px]"><Lock />端到端加密</Badge>
                )}
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Cloud className="size-3.5" />
                  云端服务：{cloudProbeState === 'reachable' ? '连接正常' : cloudProbeState === 'offline' ? '暂时不可达' : '检测中'}
                </span>
                {lastSyncAt != null && lastSyncAt > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>上次同步：{formatRelativeShort(lastSyncAt)}</span>
                  </>
                )}
              </div>
            </CardContent>
            <CardFooter className="flex-wrap">
              {isRemoteConnected ? (
                <>
                  <Button type="button" size="sm" disabled={remoteBusy} onClick={() => void handleCloudSync('both')}>
                    {remoteBusy ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
                    立即同步
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={remoteBusy} onClick={() => { disconnectRemote(); notify('已退出云端账号，本地数据保留在本机'); }}>
                    <LogOut data-icon="inline-start" />退出登录
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" disabled={remoteBusy || !hasElectron} onClick={async () => { const result = await connectRemote(); notify(result.message, !result.ok); }}>
                  {remoteBusy ? <Spinner data-icon="inline-start" /> : <Cloud data-icon="inline-start" />}
                  {remoteBusy ? '授权中…' : '登录 / 连接企业账号'}
                </Button>
              )}
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>个人资料</CardTitle>
              <CardDescription>用于看板任务负责人展示与本机成员目录；保存后会同步到已打开的工作台。</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(event) => { event.preventDefault(); handleSaveProfile(); }}>
                <FieldGroup className="gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field data-invalid={!!profileError}>
                      <FieldLabel htmlFor="acct-profile-name">显示姓名</FieldLabel>
                      <Input
                        id="acct-profile-name"
                        value={profileDraft.name}
                        maxLength={40}
                        aria-invalid={!!profileError}
                        onChange={(e) => { setProfileDraft({ ...profileDraft, name: e.target.value }); if (profileError) setProfileError(''); }}
                      />
                      <FieldError>{profileError}</FieldError>
                    </Field>
                    <Field data-invalid={profileEmailInvalid}>
                      <FieldLabel htmlFor="acct-profile-email">邮箱（可选）</FieldLabel>
                      <Input
                        id="acct-profile-email"
                        type="email"
                        value={profileDraft.email}
                        placeholder="name@company.com"
                        aria-invalid={profileEmailInvalid}
                        onChange={(e) => setProfileDraft({ ...profileDraft, email: e.target.value })}
                      />
                      <FieldError>{profileEmailInvalid ? '邮箱格式不正确，请检查后重试' : ''}</FieldError>
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor="acct-profile-role">团队角色</FieldLabel>
                    <Select value={profileDraft.role} onValueChange={(value) => { if (typeof value === 'string') setProfileDraft({ ...profileDraft, role: value }); }}>
                      <SelectTrigger id="acct-profile-role"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {(ROLE_OPTIONS.includes(profileDraft.role) ? ROLE_OPTIONS : [profileDraft.role, ...ROLE_OPTIONS]).map((role) => (
                            <SelectItem key={role} value={role}>{role}</SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                </FieldGroup>
              </form>
            </CardContent>
            <CardFooter className="justify-end">
              <Button type="button" size="sm" disabled={!profileDirty || !profileDraft.name.trim() || profileEmailInvalid} onClick={handleSaveProfile}>
                <Check data-icon="inline-start" />保存资料
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>本机成员目录</CardTitle>
                <CardDescription>用于本机看板的任务负责人选择；在线成员请通过「组织与团队」中的群邀请加入。</CardDescription>
              </div>
              <CardAction><Badge variant="secondary" className="h-6 text-[12px]">{state.members.length}</Badge></CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <form onSubmit={(event) => {
                event.preventDefault();
                if (!memberDraft.name.trim()) return;
                setState((current) => addMember(current, memberDraft.name, memberDraft.role));
                setMemberDraft({ name: '', role: '' });
                notify('已添加成员目录条目');
              }}>
                <FieldGroup className="gap-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <Field className="flex-1">
                      <FieldLabel htmlFor="acct-member-name">成员姓名</FieldLabel>
                      <Input id="acct-member-name" value={memberDraft.name} placeholder="姓名" maxLength={30} onChange={(e) => setMemberDraft({ ...memberDraft, name: e.target.value })} />
                    </Field>
                    <Field className="flex-1">
                      <FieldLabel htmlFor="acct-member-role">职能（可选）</FieldLabel>
                      <Input id="acct-member-role" value={memberDraft.role} placeholder="例如：前端工程" maxLength={40} onChange={(e) => setMemberDraft({ ...memberDraft, role: e.target.value })} />
                    </Field>
                    <Button type="submit" variant="outline" size="sm" className="shrink-0" disabled={!memberDraft.name.trim()}>
                      <Plus data-icon="inline-start" />添加
                    </Button>
                  </div>
                </FieldGroup>
              </form>

              <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
                {state.members.map((member) => {
                  const isSelf = member.name === selfName;
                  const taskCount = state.tasks.filter((t) => t.assignee === member.name).length;
                  return (
                    <li key={member.id} className="flex items-center gap-3 px-3.5 py-2.5">
                      <MemberAvatar name={member.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[14px] font-medium text-foreground">{member.name}</span>
                          {isSelf && <Badge variant="soft" className="h-5 px-2 text-[11px]">我</Badge>}
                        </div>
                        <p className="truncate text-[12px] text-muted-foreground">{member.role || '团队成员'} · {taskCount} 项任务</p>
                      </div>
                      {!isSelf && (
                        confirmDirectoryId === member.id ? (
                          <div className="flex items-center gap-1.5">
                            <Button type="button" variant="destructive" size="xs" onClick={() => { setState((current) => removeMember(current, member.id)); setConfirmDirectoryId(null); }}>确认移除</Button>
                            <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmDirectoryId(null)}>取消</Button>
                          </div>
                        ) : (
                          <Button type="button" variant="ghost" size="icon-xs" aria-label={`移除目录成员 ${member.name}`} title="从本机目录移除" onClick={() => { setConfirmDirectoryId(member.id); window.setTimeout(() => setConfirmDirectoryId((cur) => (cur === member.id ? null : cur)), 5000); }}>
                            <Trash2 />
                          </Button>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === 'orgs' && (
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>组织群与团队空间</CardTitle>
                <CardDescription>{isRemoteConnected ? '登录云端后创建的组织群支持跨账号邀请与实时同步。' : '本机模式可离线创建组织群；登录云端后支持邀请其他账号加入。'}</CardDescription>
              </div>
              <CardAction>
                <Button type="button" variant="outline" size="sm" onClick={() => setNewGroupOpen((v) => !v)} aria-expanded={newGroupOpen}>
                  <Plus data-icon="inline-start" />新建组织群
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {newGroupOpen && (
                <form className="rounded-xl border border-border bg-muted/40 p-3.5" onSubmit={(e) => { e.preventDefault(); void handleCreateGroup(); }}>
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel htmlFor="acct-new-group">组织群名称</FieldLabel>
                      <div className="flex gap-2">
                        <Input id="acct-new-group" autoFocus value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} placeholder="例如：产品研发协作群" maxLength={80} required />
                        <Button type="submit" size="sm" className="shrink-0" disabled={!newGroupName.trim() || creatingGroup}>{creatingGroup ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}创建</Button>
                      </div>
                    </Field>
                  </FieldGroup>
                </form>
              )}

              {personalWorkspace && (
                <div className="flex items-center gap-3 rounded-xl border border-border px-3.5 py-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Users className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><span className="truncate text-[14px] font-medium text-foreground">{personalWorkspace.name}</span><Badge variant="secondary" className="h-5 px-2 text-[11px]">个人空间</Badge></div>
                    <p className="truncate text-[12px] text-muted-foreground">仅当前账号可见的个人云端空间</p>
                  </div>
                </div>
              )}

              {groups.length === 0 ? (
                <Empty className="rounded-xl border border-dashed border-border py-10">
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><Building2 /></EmptyMedia>
                    <EmptyTitle className="text-[16px]">还没有组织群</EmptyTitle>
                    <EmptyDescription>新建一个组织群，即可共享任务看板、群聊、模型和 Skill。</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" size="sm" onClick={() => setNewGroupOpen(true)}><Plus data-icon="inline-start" />新建组织群</Button>
                  </EmptyContent>
                </Empty>
              ) : groups.map((group) => {
                const members = group.members || [];
                const taskCount = state.tasks.filter((t) => t.workspaceId === group.id).length;
                return (
                  <div key={group.id} className="flex flex-col gap-3 rounded-xl border border-border p-3.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <GroupAvatar group={group} size={38} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[14px] font-semibold text-foreground">{group.name}</span>
                          <Badge variant="outline" className="h-5 px-2 text-[11px]">{spaceRoleLabel(group.role, group.ownerId, selfId, isRemoteConnected)}</Badge>
                        </div>
                        <p className="truncate text-[12px] text-muted-foreground">
                          {Math.max(members.length, group.memberIds?.length || 0, 1)} 位成员 · {taskCount} 项任务
                          {group.announcement ? ` · ${group.announcement}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button type="button" variant="outline" size="sm" onClick={() => { setInviteOpenId(inviteOpenId === group.id ? null : group.id); setInviteValue(''); }} aria-expanded={inviteOpenId === group.id}>
                          <UserPlus data-icon="inline-start" />邀请
                        </Button>
                        <Button type="button" variant="outline" size="sm" onClick={() => openGroupFromSettings(group.id, 'tasks')}>看板</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => openGroupFromSettings(group.id, 'chat')}>
                          进群<ChevronRight data-icon="inline-end" />
                        </Button>
                      </div>
                    </div>
                    {inviteOpenId === group.id && (
                      <form className="flex flex-col gap-2 rounded-lg bg-muted/40 p-2.5" onSubmit={(e) => { e.preventDefault(); void handleInvite(group.id); }}>
                        <InputGroup>
                          <InputGroupAddon><Mail /></InputGroupAddon>
                          <InputGroupInput
                            aria-label={`邀请成员到 ${group.name}（邮箱或账号 ID）`}
                            value={inviteValue}
                            onChange={(e) => setInviteValue(e.target.value)}
                            placeholder={isRemoteConnected ? '对方邮箱或账号 ID' : '成员姓名（本机模式）'}
                            required
                          />
                          <InputGroupButton type="submit" size="sm" variant="default" disabled={!inviteValue.trim() || inviting}>
                            {inviting ? <Spinner /> : '发送邀请'}
                          </InputGroupButton>
                        </InputGroup>
                        {isRemoteConnected && <FieldDescription>对方收到邀请后可加入组织群，实时同步任务与群聊。</FieldDescription>}
                      </form>
                    )}

                    {(() => {
                      const canManage = canManageGroup(group, remote.userId, remote.role, isRemoteConnected);
                      const draft = roleDrafts[group.id] || { member: '', role: '分管理员', error: '' };
                      const list = members.length ? members : [{ id: group.ownerId || 'owner', name: group.owner || '群主' }];
                      return (
                        <div className="space-y-2.5 rounded-lg bg-muted/30 p-3" aria-label={`${group.name} 的团队角色`}>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                            <span className="font-medium text-foreground">团队角色</span>
                            <span>总管理员与分管理员拥有相同管理功能</span>
                          </div>
                          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
                            {list.map((member) => {
                              const role = groupMemberRole(group, member.id, member.name);
                              const memberBusy = roleBusyKey === `${group.id}:${member.id}`;
                              const confirmKey = `${group.id}:${member.id}`;
                              return (
                                <li key={member.id} className="flex flex-wrap items-center gap-2.5 px-3 py-2">
                                  <MemberAvatar name={member.name} size={28} />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-[13px] font-medium text-foreground">{member.name}</div>
                                    {(member.accountId || member.email) && (
                                      <p className="truncate text-[11px] text-muted-foreground">{member.accountId ? `ID: ${member.accountId}` : member.email}</p>
                                    )}
                                  </div>
                                  <Badge variant={role === 'owner' ? 'soft' : role === 'admin' ? 'secondary' : 'outline'} className="h-6 text-[11px]">
                                    {groupRoleBadgeLabel(role)}
                                  </Badge>
                                  {canManage && role !== 'owner' && (
                                    <>
                                      <Select
                                        value={role === 'admin' ? 'admin' : 'member'}
                                        disabled={memberBusy}
                                        onValueChange={(value) => { if (value === 'admin' || value === 'member') void handleGroupRoleChange(group, member.id, value); }}
                                      >
                                        <SelectTrigger size="sm" className="h-8 w-[104px] text-[12px]" aria-label={`${member.name} 的团队权限`}>
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectGroup>
                                            <SelectItem value="admin">分管理员</SelectItem>
                                            <SelectItem value="member">普通成员</SelectItem>
                                          </SelectGroup>
                                        </SelectContent>
                                      </Select>
                                      {confirmGroupMemberKey === confirmKey ? (
                                        <div className="flex items-center gap-1">
                                          <Button type="button" variant="destructive" size="xs" disabled={memberBusy} onClick={() => void handleGroupMemberRemove(group, member.id)}>确认移出</Button>
                                          <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmGroupMemberKey(null)}>取消</Button>
                                        </div>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-xs"
                                          disabled={memberBusy}
                                          className="text-muted-foreground hover:text-[var(--error)]"
                                          aria-label={`移除团队成员 ${member.name}`}
                                          title="移出团队成员"
                                          onClick={() => setConfirmGroupMemberKey(confirmKey)}
                                        >
                                          <Trash2 />
                                        </Button>
                                      )}
                                    </>
                                  )}
                                </li>
                              );
                            })}
                          </ul>

                          {canManage && (
                            <form
                              className="flex flex-col gap-2 pt-1"
                              onSubmit={(e) => { e.preventDefault(); void submitDirectRole(group); }}
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                <Input
                                  value={draft.member}
                                  list={`acct-role-member-${group.id}`}
                                  className="h-9 flex-1 text-[13px]"
                                  placeholder="直接输入成员姓名 / 邮箱 / 账号 ID"
                                  aria-label={`在 ${group.name} 直接输入成员`}
                                  onChange={(e) => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, member: e.target.value, error: '' } }))}
                                />
                                <datalist id={`acct-role-member-${group.id}`}>
                                  {list.map((m) => <option key={m.id} value={m.email || m.accountId || m.name}>{m.name}</option>)}
                                </datalist>
                                <Input
                                  value={draft.role}
                                  list={`acct-role-value-${group.id}`}
                                  className="h-9 w-full sm:w-32 text-[13px]"
                                  placeholder="分管理员"
                                  aria-label={`在 ${group.name} 直接输入角色`}
                                  onChange={(e) => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, role: e.target.value, error: '' } }))}
                                />
                                <datalist id={`acct-role-value-${group.id}`}>
                                  {GROUP_ROLE_OPTIONS.map((opt) => <option key={opt.value} value={opt.value} />)}
                                </datalist>
                                <Button type="submit" size="sm" className="h-9 shrink-0" disabled={!draft.member.trim() || !draft.role.trim() || !!roleBusyKey}>
                                  {roleBusyKey === `${group.id}:direct` && <Spinner data-icon="inline-start" />}
                                  分配角色
                                </Button>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span>快捷填写：</span>
                                {GROUP_ROLE_OPTIONS.map((opt) => (
                                  <Button
                                    key={opt.value}
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    className="h-5 px-1.5 text-[11px]"
                                    onClick={() => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, role: opt.value, error: '' } }))}
                                  >
                                    {opt.value}
                                  </Button>
                                ))}
                              </div>
                              {draft.error && <p role="alert" className="m-0 text-[12px] text-[var(--error)]">{draft.error}</p>}
                            </form>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          {isRemoteConnected && (remote.role === 'admin' || remoteModels.length > 0) && (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>平台级模型分发</CardTitle>
                  <CardDescription>{remote.role === 'admin' ? '平台管理员可将模型分发给全部账号；单个组织群内的共享请在群的「共享模型」中配置。' : '以下模型由平台管理员分发给你。'}</CardDescription>
                </div>
                {remote.role === 'admin' && (
                  <CardAction>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void refreshPlatformModels()}><RefreshCw data-icon="inline-start" />刷新</Button>
                  </CardAction>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {remote.role === 'admin' && (
                  <form onSubmit={(e) => { e.preventDefault(); void handleSavePlatformModel(); }}>
                    <FieldGroup className="gap-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field><FieldLabel htmlFor="acct-pm-name">显示名称</FieldLabel><Input id="acct-pm-name" value={modelDraft.name} onChange={(e) => setModelDraft({ ...modelDraft, name: e.target.value })} placeholder="团队 GPT" /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-provider">Provider</FieldLabel><Input id="acct-pm-provider" value={modelDraft.provider} onChange={(e) => setModelDraft({ ...modelDraft, provider: e.target.value })} placeholder="openai" /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-model">模型标识</FieldLabel><Input id="acct-pm-model" value={modelDraft.model} onChange={(e) => setModelDraft({ ...modelDraft, model: e.target.value })} placeholder="gpt-4.1" /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-endpoint">Endpoint（选填）</FieldLabel><Input id="acct-pm-endpoint" value={modelDraft.endpoint} onChange={(e) => setModelDraft({ ...modelDraft, endpoint: e.target.value })} placeholder="https://…" /></Field>
                      </div>
                      <div className="flex justify-end"><Button type="submit" size="sm" disabled={modelSaving || !modelDraft.name.trim() || !modelDraft.provider.trim() || !modelDraft.model.trim()}>{modelSaving ? <Spinner data-icon="inline-start" /> : <Cpu data-icon="inline-start" />}分发模型</Button></div>
                    </FieldGroup>
                  </form>
                )}
                {remoteModels.length > 0 && (
                  <div className="flex flex-col divide-y divide-border rounded-xl border border-border">
                    {remoteModels.map((model) => (
                      <div key={model.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate text-[14px] font-medium text-foreground">{model.name}</span>
                          <span className="truncate font-mono text-[12px] text-muted-foreground">{model.provider} · {model.model}</span>
                        </div>
                        <Badge variant="secondary" className="h-6 text-[11px]">平台分发</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {isRemoteConnected && <TeamSkillsPanel remote={remote} members={remoteMembers} onNotice={notify} />}
        </div>
      )}

      {tab === 'sync' && (
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <div>
                <CardTitle>云端同步与偏好</CardTitle>
                <CardDescription>{isRemoteConnected ? `已连接 ${remote.baseUrl}${remote.email ? ` · ${remote.email}` : ''}` : '未连接云端账号时，可将变更推送到本机团队快照进行离线共享。'}</CardDescription>
              </div>
              <CardAction>
                <Badge variant={isRemoteConnected ? 'soft' : 'secondary'} className="h-6 text-[12px]">{isRemoteConnected ? '云端同步' : '本地快照'}</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">自动拉取组织进度</p>
                  <p className="text-[13px] text-muted-foreground">每 15 秒自动从{isRemoteConnected ? '云端' : '本机团队快照'}拉取工作区与任务更新。</p>
                </div>
                <Checkbox checked={state.autoPull} onCheckedChange={(checked) => setState((current) => setAutoPull(current, checked === true))} aria-label="自动拉取组织进度" />
              </div>
              <Separator />
              <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
                <span>待推送 {diff.toPush} 项 · 待拉取 {diff.toPull} 项{lastSyncAt ? ` · 上次同步 ${formatRelativeShort(lastSyncAt)}` : ''}</span>
                <div className="flex flex-wrap gap-2">
                  {isRemoteConnected ? (
                    <>
                      <Button type="button" size="sm" disabled={remoteBusy || syncing} onClick={() => void handleCloudSync('both')}>
                        {(remoteBusy || syncing) ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}立即双向同步
                      </Button>
                      <Button type="button" variant="outline" size="sm" disabled={remoteBusy || syncing} onClick={() => void handleCloudSync('pull')}>拉取</Button>
                    </>
                  ) : (
                    <>
                      <Button type="button" size="sm" onClick={() => handleLocalSnapshot('push')}><Upload data-icon="inline-start" />推送本机快照</Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => handleLocalSnapshot('pull')}><Download data-icon="inline-start" />拉取本机快照</Button>
                    </>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2"><Workflow className="size-4" />任务自动执行流水线</CardTitle>
                <CardDescription>点击任务「执行」时按顺序推进，关闭的可选步骤直接跳过；AI 报错时不自动提交。</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="text-[12px] font-medium text-muted-foreground">执行前准备</p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoPull ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">自动拉取</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">拉取云端看板与 Git 分支；工作区有未提交改动时跳过 Git 拉取</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoPull} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoPull: checked === true }))} aria-label="执行前自动拉取" />
                  </label>
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.createFolder ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">新建任务文件夹</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">为任务创建独立目录并写入 TASK.md，新增模块默认放这里</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.createFolder} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { createFolder: checked === true }))} aria-label="新建独立任务文件夹" />
                  </label>
                </div>
              </div>

              {state.taskWorkflow.createFolder && (
                <Field className="rounded-xl bg-muted/40 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel htmlFor="acct-task-folder-parent" className="text-[12px]">文件夹落点（相对于工作区）</FieldLabel>
                    <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-initial">
                      <Input
                        id="acct-task-folder-parent"
                        key={state.taskWorkflow.folderParent}
                        defaultValue={state.taskWorkflow.folderParent}
                        aria-label="任务文件夹父目录"
                        className="h-8 w-32 text-[12px]"
                        onBlur={(event) => {
                          if (event.currentTarget.value !== state.taskWorkflow.folderParent) {
                            setState((current) => setTaskWorkflow(current, { folderParent: event.currentTarget.value }));
                          }
                        }}
                        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                      />
                      <span className="text-[12px] text-muted-foreground">/</span>
                    </div>
                  </div>
                  <FieldDescription className="text-[12px]">示例路径：<code>{state.taskWorkflow.folderParent}/任务名-编号/</code>（自动过滤 `..` 越界字符）</FieldDescription>
                </Field>
              )}

              <Separator />

              <div className="flex flex-col gap-2">
                <p className="text-[12px] font-medium text-muted-foreground">AI 完成后</p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoCommit ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">自动提交并推送</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">先本地 commit，有 origin 或团队仓库时再推送</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoCommit} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoCommit: checked === true }))} aria-label="完成后自动提交并推送" />
                  </label>
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoReview ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">移至「待审核」</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">更新看板状态并写入执行协作记录，同步给团队</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoReview} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoReview: checked === true }))} aria-label="完成后移至待审核" />
                  </label>
                </div>
              </div>

              <p className="rounded-xl bg-muted/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                当前链路：<span className="text-foreground">{describeTaskWorkflowFlow(state.taskWorkflow)}</span>。远端仓库与分支在下方「GitHub 工作区代码同步」设置。
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" />端到端加密</CardTitle>
                <CardDescription>工作区、任务、群聊、模型和 Skill 在桌面端加密，服务器只保存密文与权限路由信息。</CardDescription>
              </div>
              <CardAction><Badge variant={remote.encryption === 'e2e' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{remote.encryption === 'e2e' ? '已启用' : '未启用'}</Badge></CardAction>
            </CardHeader>
            <CardContent>
              {remote.encryption === 'e2e' ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void handleDisableE2E()}>关闭端到端加密</Button>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); void handleEnableE2E(); }}>
                  <FieldGroup className="gap-2">
                    <Field>
                      <FieldLabel htmlFor="acct-e2e-input">团队加密口令</FieldLabel>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <InputGroup className="flex-1">
                          <InputGroupInput
                            id="acct-e2e-input"
                            type={showE2ePassphrase ? 'text' : 'password'}
                            value={e2ePassphraseInput}
                            onChange={(e) => setE2ePassphraseInput(e.target.value)}
                            placeholder="至少 12 个字符的团队口令"
                            aria-label="团队端到端加密口令"
                            autoComplete="new-password"
                          />
                          <InputGroupAddon align="inline-end">
                            <InputGroupButton aria-label={showE2ePassphrase ? '隐藏口令' : '显示口令'} onClick={() => setShowE2ePassphrase((v) => !v)}>
                              {showE2ePassphrase ? <EyeOff /> : <Eye />}
                            </InputGroupButton>
                          </InputGroupAddon>
                        </InputGroup>
                        <Button type="submit" size="sm" className="shrink-0" disabled={!e2ePassphraseInput.trim() || syncing || !hasElectron}><Lock data-icon="inline-start" />启用加密</Button>
                      </div>
                      <FieldDescription>口令将保存在系统安全存储中，团队成员需使用同一口令才能解密同步内容。</FieldDescription>
                    </Field>
                  </FieldGroup>
                </form>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>离线备份</CardTitle>
                <CardDescription>导出 JSON 任务包发给同事离线导入，或导入其他成员分享的任务包。</CardDescription>
              </div>
            </CardHeader>
            <CardFooter className="flex-wrap justify-end">
              <Button type="button" variant="outline" size="sm" onClick={handleExport}><Download data-icon="inline-start" />导出 JSON</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}><Upload data-icon="inline-start" />导入 JSON</Button>
              <input ref={fileInputRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImportFile(e.target.files?.[0])} />
            </CardFooter>
          </Card>

          <div className="flex items-center gap-3 pt-1">
            <h3 className="text-[14px] font-semibold text-foreground">第三方账号与代码同步</h3>
            <Separator className="flex-1" />
          </div>

          <GithubAccountPanel />

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Google Drive 快照</CardTitle>
                <CardDescription>个人快照保存在 Google Drive 私有空间（appDataFolder），仅当前 Google 账号可见。</CardDescription>
              </div>
              <CardAction><Badge variant={driveStatus.state === 'connected' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{driveStatus.state === 'connected' ? '已连接' : '未连接'}</Badge></CardAction>
            </CardHeader>
            {(driveStatus.account || driveStatus.detail) && (
              <CardContent className="flex flex-col gap-1 text-[13px] text-muted-foreground">
                {driveStatus.account && <p className="truncate font-medium text-foreground">{driveStatus.account}</p>}
                {driveStatus.detail && <p>{driveStatus.detail}</p>}
              </CardContent>
            )}
            <CardFooter className="flex-wrap justify-end">
              {driveStatus.state === 'connected' ? (
                <>
                  <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null} onClick={() => void runDriveSnapshot('push')}>{connectorBusy === 'drive' ? '处理中…' : '保存快照'}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null} onClick={() => void runDriveSnapshot('pull')}>恢复快照</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={!hasElectron || connectorBusy !== null} onClick={() => void handleDriveDisconnect()}>断开连接</Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null || driveStatus.state === 'unavailable'} onClick={() => void handleDriveConnect()}>{connectorBusy === 'drive' ? '正在连接…' : '连接 Google Drive'}</Button>
              )}
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2"><FiGithub />GitHub 工作区代码同步</CardTitle>
                <CardDescription>代码与凭据保留在本机和你的 GitHub 账号中，不经过协作服务器。</CardDescription>
              </div>
              <CardAction><Badge variant={githubStatus.state === 'connected' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{githubStatus.state === 'connected' ? '已连接' : '未连接'}</Badge></CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <FieldGroup className="gap-3">
                <Field>
                  <FieldLabel htmlFor="acct-github-branch">分支（可选）</FieldLabel>
                  <Input id="acct-github-branch" value={connectorSettings.github.branch} onChange={(e) => updateConnectorSettings({ ...connectorSettings, github: { ...connectorSettings.github, branch: e.target.value } })} placeholder="默认使用当前分支" />
                  <FieldDescription>当前工作区：{rootPath || '未打开本地工作区'}</FieldDescription>
                </Field>
              </FieldGroup>
              {githubStatus.detail && <p className="text-[13px] text-muted-foreground">{githubStatus.detail}</p>}
            </CardContent>
            <CardFooter className="flex-wrap justify-end">
              {githubStatus.state !== 'connected' ? (
                <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null || githubStatus.state === 'unavailable'} onClick={async () => {
                  try { await window.electronAPI?.githubAccount?.begin(); await refreshConnectorStatuses(); } catch (error) { notify(error instanceof Error ? error.message : 'GitHub 登录失败', true); }
                }}>登录 GitHub</Button>
              ) : (
                <>
                  <Button type="button" size="sm" disabled={!hasElectron || connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('push')}>{connectorBusy === 'github' ? '处理中…' : '提交并推送代码'}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={!hasElectron || connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('pull')}>从仓库拉取</Button>
                </>
              )}
            </CardFooter>
          </Card>

          <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/50 px-3.5 py-2.5 text-[12px] text-muted-foreground">
            <span>模型 API Key 与模型服务账号在「模型服务」中配置。</span>
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => openSettings('providers')}>前往模型服务<ChevronRight data-icon="inline-end" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
