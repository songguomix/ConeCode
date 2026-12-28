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
import { useLanguageStore, useUIStore, useWorkspaceStore } from '../../stores';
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
  if (!connected) return ownerId === 'local-self' || !ownerId ? 'groupSettingsOwnerRole' : 'accountMemberRole';
  if (ownerId && ownerId === selfId) return 'groupSettingsOwnerRole';
  if (role === 'owner') return 'groupSettingsOwnerRole';
  if (role === 'admin') return 'accountSubAdminRole';
  return 'accountMemberRole';
}

export default function AccountSettingsPanel({ initialTab = 'overview' }: { initialTab?: AccountSubTab }) {
  const { t } = useLanguageStore();
  const tr = (key: string, params: Record<string, string | number> = {}) => {
    let message = t(key);
    for (const [name, value] of Object.entries(params)) message = message.split(`{${name}}`).join(String(value));
    return message;
  };
  const profileRoleLabel = (role: string) => ({
    '工作区管理员': t('accountWorkspaceAdminRole'),
    '项目负责人': t('accountProjectLeadRole'),
    '开发成员': t('accountDeveloperRole'),
    '设计成员': t('accountDesignerRole'),
  }[role] || role);
  const groupRoleLabel = (role: string) => role === '分管理员' ? t('accountSubAdminRole') : t('accountMemberRole');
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
      setProfileError(t('accountDisplayNameRequired'));
      return;
    }
    if (profileEmailInvalid) return;
    setProfileError('');
    setState((current) => saveProfile(current, profileDraft));
    notify(t('accountProfileSaved'));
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
      notify(t('accountEmailInvalid'), true);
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
        if (!group) throw new Error(t('accountGroupNotFound'));
        const memberId = `local-member-${Date.now().toString(36)}`;
        const members = [...(group.members || []), { id: memberId, name: value }];
        let next = updateLocalGroup(state, groupId, { members, memberIds: members.map((member) => member.id) });
        next = appendLocalGroupMessage(next, {
          id: `msg-sys-${Date.now().toString(36)}`,
          workspaceId: groupId,
          senderId: '',
          senderName: t('accountGroupAssistant'),
          body: t('accountInviteSystemMessage').replace('{sender}', state.profile.name).replace('{name}', value),
          kind: 'system',
          createdAt: Date.now(),
        });
        setState(next);
        notify(t('accountLocalInviteSuccess').replace('{name}', value));
      }
      setInviteValue('');
      setInviteOpenId(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountInviteFailed'), true);
    } finally {
      setInviting(false);
    }
  };

  const requestCreateGroup = async () => {
    if (isRemoteConnected) {
      setNewGroupOpen((current) => !current);
      return;
    }
    if (remoteBusy) return;
    const result = await connectRemote();
    const connected = result.ok || !!remoteRef.current.token;
    notify(result.message, !connected);
    if (connected) setNewGroupOpen(true);
  };

  const handleCreateGroup = async () => {
    if (!remote.token) {
      await requestCreateGroup();
      return;
    }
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
      const synced = await runRemoteSync('both', undefined, { silent: true });
      notify((synced ? t('teamCreatedSynced') : t('teamCreatedPending')).replace('{name}', name));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('teamCreateFailed'), true);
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
      notify(role === 'admin' ? t('accountRoleAdminAssigned') : t('accountRoleMemberAssigned'));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountRoleAssignFailed'), true);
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
      notify(t('accountMemberRemoved'));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountMemberRemoveFailed'), true);
    } finally {
      setRoleBusyKey(null);
    }
  };

  const submitDirectRole = async (group: (typeof groups)[number]) => {
    const draft = roleDrafts[group.id] || { member: '', role: '分管理员', error: '' };
    const role = parseGroupRoleInput(draft.role);
    if (!role) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: t('accountRoleInputError') } }));
      return;
    }
    const target = resolveGroupRoleTarget(group, draft.member);
    if (target.error || !target.memberId) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: t('accountMemberNotFound') } }));
      return;
    }
    if (target.memberId === group.ownerId) {
      setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, error: t('accountOwnerRoleFixed') } }));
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
  const [modelDraft, setModelDraft] = useState({ name: '', provider: '', model: '', endpoint: '', apiKey: '' });
  const [modelSaving, setModelSaving] = useState(false);

  const refreshPlatformModels = useCallback(async () => {
    if (!remote.token) { setRemoteModels([]); return; }
    try {
      setRemoteModels((await listRemoteTeamModels(remote)).filter((m) => !m.workspaceId));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountPlatformModelsRefreshFailed'), true);
    }
  }, [notify, remote, setRemoteModels]);

  useEffect(() => {
    if (!isRemoteConnected || tab !== 'orgs') return;
    void refreshPlatformModels();
  }, [isRemoteConnected, tab, refreshPlatformModels]);

  const handleSavePlatformModel = async () => {
    if (!remote.token || remote.role !== 'admin') return;
    if (!modelDraft.name.trim() || !modelDraft.provider.trim() || !modelDraft.model.trim()) {
      notify(t('accountModelFieldsRequired'), true);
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
        apiKey: modelDraft.apiKey.trim(),
        enabled: true,
        assignedUserIds: [],
      });
      setRemoteModels((current) => [...current.filter((item) => item.id !== saved.id), saved]);
      setModelDraft({ name: '', provider: '', model: '', endpoint: '', apiKey: '' });
      notify(t('accountModelDistributed').replace('{name}', saved.name));
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountModelDistributionFailed'), true);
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
      notify(ok ? (direction === 'both' ? t('accountCloudSyncBothSuccess') : t('accountCloudSyncPullSuccess')) : t('accountCloudSyncFailed'), !ok);
    } finally {
      setSyncing(false);
    }
  };

  const handleLocalSnapshot = (direction: 'push' | 'pull') => {
    setState((current) => {
      if (direction === 'push') {
        const result = pushToCloud(current);
        notify(result.count ? t('accountSnapshotPushed').replace('{count}', String(result.count)) : t('accountSnapshotUpToDate'));
        return result.state;
      }
      const result = pullFromCloud(current);
      notify(result.count ? t('accountSnapshotPulled').replace('{count}', String(result.count)) : t('accountSnapshotNoUpdates'));
      return result.state;
    });
  };

  const [e2ePassphraseInput, setE2ePassphraseInput] = useState('');
  const [showE2ePassphrase, setShowE2ePassphrase] = useState(false);

  const handleEnableE2E = async () => {
    const passphrase = e2ePassphraseInput.trim();
    if (passphrase.length < 12) {
      notify(t('accountPassphraseTooShort'), true);
      return;
    }
    if (!window.electronAPI?.account?.setE2EPassphrase) {
      notify(t('accountSecureStorageUnavailable'), true);
      return;
    }
    setSyncing(true);
    try {
      const stored = await window.electronAPI.account.setE2EPassphrase(passphrase);
      if (!stored) {
        notify(t('accountPassphraseSaveFailed'), true);
        return;
      }
      const next = { ...remoteRef.current, encryption: 'e2e' as const, e2ePassphrase: passphrase };
      setRemote(next);
      setE2ePassphraseInput('');
      const synced = next.token ? await runRemoteSync('both', next, { silent: true }) : true;
      notify(synced ? t('accountE2EEnabledSynced') : t('accountE2EEnabledPending'), !synced);
    } finally {
      setSyncing(false);
    }
  };

  const handleDisableE2E = async () => {
    if (!window.confirm(t('accountDisableE2EConfirm'))) return;
    await window.electronAPI?.account?.clearE2EPassphrase?.();
    const next = { ...remoteRef.current, encryption: 'plain' as const, e2ePassphrase: undefined };
    setRemote(next);
    notify(t('accountE2EDisabled'));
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
    notify(t('accountExported'));
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed?.tasks;
      const result = importTasksBundle(state, list);
      setState(result.state);
      notify(result.count > 0 ? t('accountImported').replace('{count}', String(result.count)) : t('accountImportEmpty'), result.count === 0 && !Array.isArray(list));
    } catch {
      notify(t('accountImportInvalid'), true);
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
      activity: [{ id: `act-connector-${Date.now()}`, text: t('accountConnectorActivity').replace('{source}', source), time: Date.now() }, ...(snapshot.activity.length ? snapshot.activity : current.activity)].slice(0, 50),
    }));
  };

  const handleDriveConnect = async () => {
    setConnectorBusy('drive');
    try {
      const status = await connectGoogleDrive();
      setDriveStatus(status);
      if (status.state === 'connected') {
        updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: true } });
        notify(t('accountDriveConnected'));
      } else notify(status.detail || t('accountDriveConnectionFailed'), true);
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountDriveConnectionFailed'), true);
    } finally { setConnectorBusy(null); }
  };

  const handleDriveDisconnect = async () => {
    setConnectorBusy('drive');
    try {
      await disconnectGoogleDrive();
      updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: false } });
      setDriveStatus({ state: 'signed-out', detail: t('accountDriveDisconnectedDetail') });
      notify(t('accountDriveDisconnected'));
    } finally { setConnectorBusy(null); }
  };

  const runDriveSnapshot = async (direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    setConnectorBusy('drive');
    try {
      const snapshot = buildEnterpriseSnapshot(state, remote.email || state.profile.email);
      if (direction === 'push') {
        await pushGoogleDriveSnapshot(snapshot.owner.email, snapshot);
        notify(t('accountDriveSnapshotSaved'));
      } else {
        const incoming = await pullGoogleDriveSnapshot(snapshot.owner.email);
        if (!incoming) notify(t('accountDriveNoSnapshot'), true);
        else { applyConnectorSnapshot(incoming, 'Google Drive'); notify(t('accountDriveRestored')); }
      }
      await refreshConnectorStatuses();
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountDriveOperationFailed'), true);
    } finally { setConnectorBusy(null); }
  };

  const pullLatestWorkspace = async () => {
    if (!rootPath) throw new Error(t('accountGitWorkspaceRequired'));
    if (!window.electronAPI?.git) throw new Error(t('accountGitUnsupported'));
    const info = await window.electronAPI.git.info(rootPath);
    if (!info.isRepo) throw new Error(t('accountGitRepoRequired'));
    const branches = await window.electronAPI.git.localBranches(rootPath);
    const branch = loadConnectorSettings().github.branch.trim() || connectorSettings.github.branch.trim() || branches.current || undefined;
    const result = await window.electronAPI.git.pullProject({ cwd: rootPath, branch, originKey: branches.originKey });
    if (!result.ok) throw new Error(result.message);
    await useWorkspaceStore.getState().refreshFiles();
  };

  const runGithubProject = async (direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    if (!rootPath) {
      notify(t('accountGitWorkspaceNotOpen'), true);
      return;
    }
    setConnectorBusy('github');
    try {
      if (direction === 'push') {
        const info = await window.electronAPI.git.info(rootPath);
        if (!info.isRepo) throw new Error(t('accountGitRepoRequired'));
        const result = await window.electronAPI.git.pushProject({
          cwd: rootPath,
          commitChanges: true,
          message: 'Update workspace via ConeCode Teams',
        });
        if (!result.ok) throw new Error(result.message);
        notify(result.message);
      } else {
        await pullLatestWorkspace();
        notify(t('accountGitPulled'));
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : t('accountGitOperationFailed'), true);
    } finally { setConnectorBusy(null); }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Tabs value={tab} onValueChange={(value) => { if (value === 'overview' || value === 'orgs' || value === 'sync') setTab(value); }} className="gap-4">
        <TabsList className="w-full">
          <TabsTrigger value="overview" className="flex-1">
            <Users data-icon="inline-start" />
            {t('accountTabProfile')}
          </TabsTrigger>
          <TabsTrigger value="orgs" className="flex-1">
            <Building2 data-icon="inline-start" />
            {t('accountTabTeams')}
          </TabsTrigger>
          <TabsTrigger value="sync" className="flex-1">
            <Cloud data-icon="inline-start" />
            {t('accountTabSync')}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {notice && (
        <div role="status" className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium ${noticeIsError ? 'border-[color-mix(in_srgb,var(--error)_25%,transparent)] bg-[var(--error-bg)] text-[var(--error)]' : 'border-border bg-muted text-foreground'}`}>
          <span className="min-w-0 break-words">{notice}</span>
          <button type="button" aria-label={t('accountCloseNotice')} className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground" onClick={() => setNotice('')}><X className="size-3.5" /></button>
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
                    {isRemoteConnected ? (remote.email || state.profile.email) : t('accountOfflineDescription')}
                  </CardDescription>
                  {isRemoteConnected && remote.accountId && (
                    <CardDescription className="truncate text-[12px]" title={remote.accountId}>
                      {t('accountIdLabel')}：{remote.accountId}
                    </CardDescription>
                  )}
                </div>
              </div>
              <CardAction className="flex items-center gap-1.5">
                <Badge variant={isRemoteConnected ? 'soft' : 'secondary'} className="h-6 text-[12px]">
                  {isRemoteConnected ? t('accountLoggedIn') : t('accountLoggedOut')}
                </Badge>
                {isRemoteConnected && remote.encryption === 'e2e' && (
                  <Badge variant="outline" className="h-6 text-[12px]"><Lock />{t('accountE2EBadge')}</Badge>
                )}
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Cloud className="size-3.5" />
                  {t('accountCloudService')}：{cloudProbeState === 'reachable' ? t('accountCloudReachable') : cloudProbeState === 'offline' ? t('accountCloudOffline') : t('accountCloudChecking')}
                </span>
                {lastSyncAt != null && lastSyncAt > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{t('accountLastSync').replace('{time}', formatRelativeShort(lastSyncAt))}</span>
                  </>
                )}
              </div>
            </CardContent>
            <CardFooter className="flex-wrap">
              {isRemoteConnected ? (
                <>
                  <Button type="button" size="sm" disabled={remoteBusy} onClick={() => void handleCloudSync('both')}>
                    {remoteBusy ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
                    {t('accountSyncNow')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={remoteBusy} onClick={() => { disconnectRemote(); notify(t('accountLogoutNotice')); }}>
                    <LogOut data-icon="inline-start" />{t('accountLogout')}
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" disabled={remoteBusy || !hasElectron} onClick={async () => { const result = await connectRemote(); notify(result.message, !result.ok); }}>
                  {remoteBusy ? <Spinner data-icon="inline-start" /> : <Cloud data-icon="inline-start" />}
                  {remoteBusy ? t('accountAuthorizing') : t('accountLogin')}
                </Button>
              )}
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('accountProfileTitle')}</CardTitle>
              <CardDescription>{t('accountProfileDescription')}</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(event) => { event.preventDefault(); handleSaveProfile(); }}>
                <FieldGroup className="gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field data-invalid={!!profileError}>
                      <FieldLabel htmlFor="acct-profile-name">{t('accountDisplayNameLabel')}</FieldLabel>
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
                      <FieldLabel htmlFor="acct-profile-email">{t('accountEmailLabel')}</FieldLabel>
                      <Input
                        id="acct-profile-email"
                        type="email"
                        value={profileDraft.email}
                        placeholder="name@company.com"
                        aria-invalid={profileEmailInvalid}
                        onChange={(e) => setProfileDraft({ ...profileDraft, email: e.target.value })}
                      />
                      <FieldError>{profileEmailInvalid ? t('accountEmailInvalid') : ''}</FieldError>
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor="acct-profile-role">{t('accountTeamRoleLabel')}</FieldLabel>
                    <Select value={profileDraft.role} onValueChange={(value) => { if (typeof value === 'string') setProfileDraft({ ...profileDraft, role: value }); }}>
                      <SelectTrigger id="acct-profile-role"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {(ROLE_OPTIONS.includes(profileDraft.role) ? ROLE_OPTIONS : [profileDraft.role, ...ROLE_OPTIONS]).map((role) => (
                            <SelectItem key={role} value={role}>{profileRoleLabel(role)}</SelectItem>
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
                <Check data-icon="inline-start" />{t('accountSaveProfile')}
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <div>
              <CardTitle>{t('accountMemberDirectoryTitle')}</CardTitle>
              <CardDescription>{t('accountMemberDirectoryDescription')}</CardDescription>
              </div>
              <CardAction><Badge variant="secondary" className="h-6 text-[12px]">{state.members.length}</Badge></CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <form onSubmit={(event) => {
                event.preventDefault();
                if (!memberDraft.name.trim()) return;
                setState((current) => addMember(current, memberDraft.name, memberDraft.role));
                setMemberDraft({ name: '', role: '' });
                notify(t('accountMemberAdded'));
              }}>
                <FieldGroup className="gap-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <Field className="flex-1">
                      <FieldLabel htmlFor="acct-member-name">{t('accountMemberNameLabel')}</FieldLabel>
                      <Input id="acct-member-name" value={memberDraft.name} placeholder={t('accountMemberNamePlaceholder')} maxLength={30} onChange={(e) => setMemberDraft({ ...memberDraft, name: e.target.value })} />
                    </Field>
                    <Field className="flex-1">
                      <FieldLabel htmlFor="acct-member-role">{t('accountMemberFunctionLabel')}</FieldLabel>
                      <Input id="acct-member-role" value={memberDraft.role} placeholder={t('accountMemberFunctionPlaceholder')} maxLength={40} onChange={(e) => setMemberDraft({ ...memberDraft, role: e.target.value })} />
                    </Field>
                    <Button type="submit" variant="outline" size="sm" className="shrink-0" disabled={!memberDraft.name.trim()}>
                      <Plus data-icon="inline-start" />{t('accountAdd')}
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
                          {isSelf && <Badge variant="soft" className="h-5 px-2 text-[11px]">{t('accountSelfBadge')}</Badge>}
                        </div>
                        <p className="truncate text-[12px] text-muted-foreground">{t('accountMemberSummary').replace('{role}', member.role || t('accountMemberRole')).replace('{count}', String(taskCount))}</p>
                      </div>
                      {!isSelf && (
                        confirmDirectoryId === member.id ? (
                          <div className="flex items-center gap-1.5">
                            <Button type="button" variant="destructive" size="xs" onClick={() => { setState((current) => removeMember(current, member.id)); setConfirmDirectoryId(null); }}>{t('accountConfirmRemove')}</Button>
                            <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmDirectoryId(null)}>{t('cancel')}</Button>
                          </div>
                        ) : (
                          <Button type="button" variant="ghost" size="icon-xs" aria-label={t('accountRemoveDirectoryMemberAria').replace('{name}', member.name)} title={t('accountRemoveDirectoryMemberTitle')} onClick={() => { setConfirmDirectoryId(member.id); window.setTimeout(() => setConfirmDirectoryId((cur) => (cur === member.id ? null : cur)), 5000); }}>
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
                <CardTitle>{t('accountTeamsTitle')}</CardTitle>
                <CardDescription>{isRemoteConnected ? t('teamCreateConnectedHint') : t('teamCreateLoginHint')}</CardDescription>
              </div>
              <CardAction>
                <Button type="button" variant="outline" size="sm" disabled={remoteBusy} onClick={() => void requestCreateGroup()} aria-expanded={newGroupOpen}>
                  <Plus data-icon="inline-start" />{t('accountNewTeamButton')}
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {newGroupOpen && (
                <form className="rounded-xl border border-border bg-muted/40 p-3.5" onSubmit={(e) => { e.preventDefault(); void handleCreateGroup(); }}>
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel htmlFor="acct-new-group">{t('accountTeamNameLabel')}</FieldLabel>
                      <div className="flex gap-2">
                        <Input id="acct-new-group" autoFocus value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} placeholder={t('accountTeamNamePlaceholder')} maxLength={80} required />
                        <Button type="submit" size="sm" className="shrink-0" disabled={!newGroupName.trim() || creatingGroup}>{creatingGroup ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}{t('accountCreate')}</Button>
                      </div>
                    </Field>
                  </FieldGroup>
                </form>
              )}

              {personalWorkspace && (
                <div className="flex items-center gap-3 rounded-xl border border-border px-3.5 py-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Users className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><span className="truncate text-[14px] font-medium text-foreground">{personalWorkspace.name}</span><Badge variant="secondary" className="h-5 px-2 text-[11px]">{t('accountPersonalSpace')}</Badge></div>
                    <p className="truncate text-[12px] text-muted-foreground">{t('accountPersonalSpaceDescription')}</p>
                  </div>
                </div>
              )}

              {groups.length === 0 ? (
                <Empty className="rounded-xl border border-dashed border-border py-10">
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><Building2 /></EmptyMedia>
                    <EmptyTitle className="text-[16px]">{t('accountNoTeams')}</EmptyTitle>
                    <EmptyDescription>{t('accountNoTeamsDescription')}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" size="sm" disabled={remoteBusy} onClick={() => void requestCreateGroup()}><Plus data-icon="inline-start" />{t('accountNewTeamButton')}</Button>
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
                          <Badge variant="outline" className="h-5 px-2 text-[11px]">{t(spaceRoleLabel(group.role, group.ownerId, selfId, isRemoteConnected))}</Badge>
                        </div>
                        <p className="truncate text-[12px] text-muted-foreground">
                          {t('accountTeamSummary').replace('{members}', String(Math.max(members.length, group.memberIds?.length || 0, 1))).replace('{tasks}', String(taskCount))}
                          {group.announcement ? ` · ${group.announcement}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button type="button" variant="outline" size="sm" onClick={() => { setInviteOpenId(inviteOpenId === group.id ? null : group.id); setInviteValue(''); }} aria-expanded={inviteOpenId === group.id}>
                        <UserPlus data-icon="inline-start" />{t('accountInvite')}
                        </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => openGroupFromSettings(group.id, 'tasks')}>{t('accountBoard')}</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => openGroupFromSettings(group.id, 'chat')}>
                          {t('accountEnterGroup')}<ChevronRight data-icon="inline-end" />
                        </Button>
                      </div>
                    </div>
                    {inviteOpenId === group.id && (
                      <form className="flex flex-col gap-2 rounded-lg bg-muted/40 p-2.5" onSubmit={(e) => { e.preventDefault(); void handleInvite(group.id); }}>
                        <InputGroup>
                          <InputGroupAddon><Mail /></InputGroupAddon>
                          <InputGroupInput
                            aria-label={t('accountInviteMemberAria').replace('{group}', group.name)}
                            value={inviteValue}
                            onChange={(e) => setInviteValue(e.target.value)}
                            placeholder={isRemoteConnected ? t('accountInviteRemotePlaceholder') : t('accountInviteLocalPlaceholder')}
                            required
                          />
                          <InputGroupButton type="submit" size="sm" variant="default" disabled={!inviteValue.trim() || inviting}>
                            {inviting ? <Spinner /> : t('accountSendInvite')}
                          </InputGroupButton>
                        </InputGroup>
                        {isRemoteConnected && <FieldDescription>{t('accountInviteHint')}</FieldDescription>}
                      </form>
                    )}

                    {(() => {
                      const canManage = canManageGroup(group, remote.userId, remote.role, isRemoteConnected);
                      const draft = roleDrafts[group.id] || { member: '', role: '分管理员', error: '' };
                      const list = members.length ? members : [{ id: group.ownerId || 'owner', name: group.owner || t('groupSettingsOwnerRole') }];
                      return (
                        <div className="space-y-2.5 rounded-lg bg-muted/30 p-3" aria-label={t('accountTeamRolesAria').replace('{group}', group.name)}>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                            <span className="font-medium text-foreground">{t('accountTeamRolesTitle')}</span>
                            <span>{t('accountTeamRolesHint')}</span>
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
                                    {t(role === 'owner' ? 'groupSettingsOwnerRole' : role === 'admin' ? 'accountSubAdminRole' : 'accountMemberRole')}
                                  </Badge>
                                  {canManage && role !== 'owner' && (
                                    <>
                                      <Select
                                        value={role === 'admin' ? 'admin' : 'member'}
                                        disabled={memberBusy}
                                        onValueChange={(value) => { if (value === 'admin' || value === 'member') void handleGroupRoleChange(group, member.id, value); }}
                                      >
                                        <SelectTrigger size="sm" className="h-8 w-[104px] text-[12px]" aria-label={t('accountTeamPermissionAria').replace('{name}', member.name)}>
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectGroup>
                                        <SelectItem value="admin">{t('accountSubAdminRole')}</SelectItem>
                                        <SelectItem value="member">{t('accountMemberRole')}</SelectItem>
                                          </SelectGroup>
                                        </SelectContent>
                                      </Select>
                                      {confirmGroupMemberKey === confirmKey ? (
                                        <div className="flex items-center gap-1">
                                          <Button type="button" variant="destructive" size="xs" disabled={memberBusy} onClick={() => void handleGroupMemberRemove(group, member.id)}>{t('accountConfirmRemove')}</Button>
                                          <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmGroupMemberKey(null)}>{t('cancel')}</Button>
                                        </div>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-xs"
                                          disabled={memberBusy}
                                          className="text-muted-foreground hover:text-[var(--error)]"
                                          aria-label={t('accountRemoveTeamMemberAria').replace('{name}', member.name)}
                                          title={t('accountRemoveTeamMemberTitle')}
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
                                  placeholder={t('accountRoleMemberPlaceholder')}
                                  aria-label={t('accountRoleMemberAria').replace('{group}', group.name)}
                                  onChange={(e) => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, member: e.target.value, error: '' } }))}
                                />
                                <datalist id={`acct-role-member-${group.id}`}>
                                  {list.map((m) => <option key={m.id} value={m.email || m.accountId || m.name}>{m.name}</option>)}
                                </datalist>
                                <Input
                                  value={draft.role}
                                  list={`acct-role-value-${group.id}`}
                                  className="h-9 w-full sm:w-32 text-[13px]"
                                  placeholder={t('accountRolePlaceholder')}
                                  aria-label={t('accountRoleAria').replace('{group}', group.name)}
                                  onChange={(e) => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, role: e.target.value, error: '' } }))}
                                />
                                <datalist id={`acct-role-value-${group.id}`}>
                                  {GROUP_ROLE_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{groupRoleLabel(opt.value)}</option>)}
                                </datalist>
                                <Button type="submit" size="sm" className="h-9 shrink-0" disabled={!draft.member.trim() || !draft.role.trim() || !!roleBusyKey}>
                                  {roleBusyKey === `${group.id}:direct` && <Spinner data-icon="inline-start" />}
                                  {t('accountAssignRole')}
                                </Button>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span>{t('accountQuickFill')}</span>
                                {GROUP_ROLE_OPTIONS.map((opt) => (
                                  <Button
                                    key={opt.value}
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    className="h-5 px-1.5 text-[11px]"
                                    onClick={() => setRoleDrafts((current) => ({ ...current, [group.id]: { ...draft, role: opt.value, error: '' } }))}
                                  >
                                    {groupRoleLabel(opt.value)}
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
            <CardTitle>{t('accountPlatformModelsTitle')}</CardTitle>
                  <CardDescription>{remote.role === 'admin' ? t('accountPlatformModelsAdminDescription') : t('accountPlatformModelsUserDescription')}</CardDescription>
                </div>
                {remote.role === 'admin' && (
                  <CardAction>
            <Button type="button" variant="ghost" size="sm" onClick={() => void refreshPlatformModels()}><RefreshCw data-icon="inline-start" />{t('refresh')}</Button>
                  </CardAction>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {remote.role === 'admin' && (
                  <form onSubmit={(e) => { e.preventDefault(); void handleSavePlatformModel(); }}>
                    <FieldGroup className="gap-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field><FieldLabel htmlFor="acct-pm-name">{t('accountModelDisplayName')}</FieldLabel><Input id="acct-pm-name" value={modelDraft.name} onChange={(e) => setModelDraft({ ...modelDraft, name: e.target.value })} placeholder={t('accountModelNamePlaceholder')} /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-provider">Provider</FieldLabel><Input id="acct-pm-provider" value={modelDraft.provider} onChange={(e) => setModelDraft({ ...modelDraft, provider: e.target.value })} placeholder="openai" /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-model">{t('accountModelId')}</FieldLabel><Input id="acct-pm-model" value={modelDraft.model} onChange={(e) => setModelDraft({ ...modelDraft, model: e.target.value })} placeholder={t('accountModelIdPlaceholder')} /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-endpoint">{t('accountEndpoint')}</FieldLabel><Input id="acct-pm-endpoint" value={modelDraft.endpoint} onChange={(e) => setModelDraft({ ...modelDraft, endpoint: e.target.value })} placeholder={t('accountEndpointPlaceholder')} /></Field>
                        <Field><FieldLabel htmlFor="acct-pm-api-key">{t('apiKey')}</FieldLabel><Input id="acct-pm-api-key" type="password" autoComplete="new-password" value={modelDraft.apiKey} onChange={(e) => setModelDraft({ ...modelDraft, apiKey: e.target.value })} placeholder={t('apiKey')} /></Field>
                      </div>
                      <div className="flex justify-end"><Button type="submit" size="sm" disabled={modelSaving || !modelDraft.name.trim() || !modelDraft.provider.trim() || !modelDraft.model.trim()}>{modelSaving ? <Spinner data-icon="inline-start" /> : <Cpu data-icon="inline-start" />}{t('accountDistributeModel')}</Button></div>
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
                      <Badge variant="secondary" className="h-6 text-[11px]">{t('accountPlatformDistributed')}</Badge>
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
                <CardTitle>{t('accountSyncTitle')}</CardTitle>
                <CardDescription>{isRemoteConnected ? `${t('accountConnectedTo').replace('{baseUrl}', remote.baseUrl)}${remote.email ? ` · ${remote.email}` : ''}` : t('accountOfflineSyncDescription')}</CardDescription>
              </div>
              <CardAction>
                <Badge variant={isRemoteConnected ? 'soft' : 'secondary'} className="h-6 text-[12px]">{isRemoteConnected ? t('accountCloudSyncBadge') : t('accountLocalSnapshotBadge')}</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-foreground">{t('accountAutoPullTitle')}</p>
                  <p className="text-[13px] text-muted-foreground">{t('accountAutoPullDescription').replace('{source}', isRemoteConnected ? t('accountCloudSource') : t('accountSnapshotSource'))}</p>
                </div>
                <Checkbox checked={state.autoPull} onCheckedChange={(checked) => setState((current) => setAutoPull(current, checked === true))} aria-label={t('accountAutoPullAria')} />
              </div>
              <Separator />
              <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted-foreground">
                <span>{t('accountPendingSync').replace('{toPush}', String(diff.toPush)).replace('{toPull}', String(diff.toPull))}{lastSyncAt ? t('accountLastSyncSuffix').replace('{time}', formatRelativeShort(lastSyncAt)) : ''}</span>
                <div className="flex flex-wrap gap-2">
                  {isRemoteConnected ? (
                    <>
                      <Button type="button" size="sm" disabled={remoteBusy || syncing} onClick={() => void handleCloudSync('both')}>
                        {(remoteBusy || syncing) ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}{t('accountBidirectionalSync')}
                      </Button>
                      <Button type="button" variant="outline" size="sm" disabled={remoteBusy || syncing} onClick={() => void handleCloudSync('pull')}>{t('accountPull')}</Button>
                    </>
                  ) : (
                    <>
                      <Button type="button" size="sm" onClick={() => handleLocalSnapshot('push')}><Upload data-icon="inline-start" />{t('accountPushSnapshot')}</Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => handleLocalSnapshot('pull')}><Download data-icon="inline-start" />{t('accountPullSnapshot')}</Button>
                    </>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
            <CardTitle className="flex items-center gap-2"><Workflow className="size-4" />{t('accountWorkflowTitle')}</CardTitle>
                <CardDescription>{t('accountWorkflowDescription')}</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="text-[12px] font-medium text-muted-foreground">{t('accountWorkflowBefore')}</p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoPull ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-foreground">{t('accountWorkflowAutoPull')}</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{t('accountWorkflowAutoPullDesc')}</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoPull} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoPull: checked === true }))} aria-label={t('accountWorkflowAutoPullAria')} />
                  </label>
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.createFolder ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-foreground">{t('accountWorkflowCreateFolder')}</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{t('accountWorkflowCreateFolderDesc')}</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.createFolder} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { createFolder: checked === true }))} aria-label={t('accountWorkflowCreateFolderAria')} />
                  </label>
                </div>
              </div>

              {state.taskWorkflow.createFolder && (
                <Field className="rounded-xl bg-muted/40 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel htmlFor="acct-task-folder-parent" className="text-[12px]">{t('accountWorkflowFolderParent')}</FieldLabel>
                    <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-initial">
                      <Input
                        id="acct-task-folder-parent"
                        key={state.taskWorkflow.folderParent}
                        defaultValue={state.taskWorkflow.folderParent}
                        aria-label={t('accountWorkflowFolderParentAria')}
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
                  <FieldDescription className="text-[12px]">{t('accountWorkflowFolderExample').replace('{folder}', state.taskWorkflow.folderParent)}</FieldDescription>
                </Field>
              )}

              <Separator />

              <div className="flex flex-col gap-2">
                <p className="text-[12px] font-medium text-muted-foreground">{t('accountWorkflowAfter')}</p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoCommit ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">{t('accountWorkflowCommit')}</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{t('accountWorkflowCommitDesc')}</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoCommit} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoCommit: checked === true }))} aria-label={t('accountWorkflowCommitAria')} />
                  </label>
                  <label className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${state.taskWorkflow.autoReview ? 'border-border bg-card' : 'border-border bg-muted/30'}`}>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-foreground">{t('accountWorkflowReview')}</span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{t('accountWorkflowReviewDesc')}</span>
                    </span>
                    <Checkbox className="mt-0.5 shrink-0" checked={state.taskWorkflow.autoReview} onCheckedChange={(checked) => setState((current) => setTaskWorkflow(current, { autoReview: checked === true }))} aria-label={t('accountWorkflowReviewAria')} />
                  </label>
                </div>
              </div>

              <p className="rounded-xl bg-muted/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                {t('accountWorkflowCurrent').replace('{flow}', describeTaskWorkflowFlow(state.taskWorkflow))} {t('accountWorkflowRemoteHint')}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" />{t('accountE2ETitle')}</CardTitle>
                <CardDescription>{t('accountE2EDescription')}</CardDescription>
              </div>
              <CardAction><Badge variant={remote.encryption === 'e2e' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{remote.encryption === 'e2e' ? t('accountEnabled') : t('accountDisabled')}</Badge></CardAction>
            </CardHeader>
            <CardContent>
              {remote.encryption === 'e2e' ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void handleDisableE2E()}>{t('accountDisableE2E')}</Button>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); void handleEnableE2E(); }}>
                  <FieldGroup className="gap-2">
                    <Field>
                      <FieldLabel htmlFor="acct-e2e-input">{t('accountPassphraseLabel')}</FieldLabel>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <InputGroup className="flex-1">
                          <InputGroupInput
                            id="acct-e2e-input"
                            type={showE2ePassphrase ? 'text' : 'password'}
                            value={e2ePassphraseInput}
                            onChange={(e) => setE2ePassphraseInput(e.target.value)}
                            placeholder={t('accountPassphrasePlaceholder')}
                            aria-label={t('accountPassphraseAria')}
                            autoComplete="new-password"
                          />
                          <InputGroupAddon align="inline-end">
                            <InputGroupButton aria-label={showE2ePassphrase ? t('accountHidePassphrase') : t('accountShowPassphrase')} onClick={() => setShowE2ePassphrase((v) => !v)}>
                              {showE2ePassphrase ? <EyeOff /> : <Eye />}
                            </InputGroupButton>
                          </InputGroupAddon>
                        </InputGroup>
                        <Button type="submit" size="sm" className="shrink-0" disabled={!e2ePassphraseInput.trim() || syncing || !hasElectron}><Lock data-icon="inline-start" />{t('accountEnableE2E')}</Button>
                      </div>
                      <FieldDescription>{t('accountPassphraseDescription')}</FieldDescription>
                    </Field>
                  </FieldGroup>
                </form>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>{t('accountBackupTitle')}</CardTitle>
                <CardDescription>{t('accountBackupDescription')}</CardDescription>
              </div>
            </CardHeader>
            <CardFooter className="flex-wrap justify-end">
              <Button type="button" variant="outline" size="sm" onClick={handleExport}><Download data-icon="inline-start" />{t('accountExportJson')}</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}><Upload data-icon="inline-start" />{t('accountImportJson')}</Button>
              <input ref={fileInputRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImportFile(e.target.files?.[0])} />
            </CardFooter>
          </Card>

          <div className="flex items-center gap-3 pt-1">
            <h3 className="text-[14px] font-semibold text-foreground">{t('accountThirdPartyTitle')}</h3>
            <Separator className="flex-1" />
          </div>

          <GithubAccountPanel />

          <Card>
            <CardHeader>
              <div>
                <CardTitle>{t('accountDriveTitle')}</CardTitle>
                <CardDescription>{t('accountDriveDescription')}</CardDescription>
              </div>
              <CardAction><Badge variant={driveStatus.state === 'connected' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{driveStatus.state === 'connected' ? t('accountConnected') : t('accountDisconnected')}</Badge></CardAction>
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
                  <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null} onClick={() => void runDriveSnapshot('push')}>{connectorBusy === 'drive' ? t('accountProcessing') : t('accountSaveSnapshot')}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null} onClick={() => void runDriveSnapshot('pull')}>{t('accountRestoreSnapshot')}</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={!hasElectron || connectorBusy !== null} onClick={() => void handleDriveDisconnect()}>{t('accountDisconnect')}</Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null || driveStatus.state === 'unavailable'} onClick={() => void handleDriveConnect()}>{connectorBusy === 'drive' ? t('accountConnecting') : t('accountConnectDrive')}</Button>
              )}
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2"><FiGithub />{t('accountGithubTitle')}</CardTitle>
                <CardDescription>{t('accountGithubDescription')}</CardDescription>
              </div>
              <CardAction><Badge variant={githubStatus.state === 'connected' ? 'soft' : 'secondary'} className="h-6 text-[12px]">{githubStatus.state === 'connected' ? t('accountConnected') : t('accountDisconnected')}</Badge></CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <FieldGroup className="gap-3">
                <Field>
                  <FieldLabel htmlFor="acct-github-branch">{t('accountBranchLabel')}</FieldLabel>
                  <Input id="acct-github-branch" value={connectorSettings.github.branch} onChange={(e) => updateConnectorSettings({ ...connectorSettings, github: { ...connectorSettings.github, branch: e.target.value } })} placeholder={t('accountBranchPlaceholder')} />
                  <FieldDescription>{t('accountCurrentWorkspace').replace('{path}', rootPath || t('accountNoWorkspace'))}</FieldDescription>
                </Field>
              </FieldGroup>
              {githubStatus.detail && <p className="text-[13px] text-muted-foreground">{githubStatus.detail}</p>}
            </CardContent>
            <CardFooter className="flex-wrap justify-end">
              {githubStatus.state !== 'connected' ? (
                <Button type="button" size="sm" variant="outline" disabled={!hasElectron || connectorBusy !== null || githubStatus.state === 'unavailable'} onClick={async () => {
                  try { await window.electronAPI?.githubAccount?.begin(); await refreshConnectorStatuses(); } catch (error) { notify(error instanceof Error ? error.message : t('accountGithubLogin'), true); }
                }}>{t('accountGithubLogin')}</Button>
              ) : (
                <>
                  <Button type="button" size="sm" disabled={!hasElectron || connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('push')}>{connectorBusy === 'github' ? t('accountProcessing') : t('accountCommitPush')}</Button>
                  <Button type="button" variant="outline" size="sm" disabled={!hasElectron || connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('pull')}>{t('accountPullFromRepo')}</Button>
                </>
              )}
            </CardFooter>
          </Card>

          <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/50 px-3.5 py-2.5 text-[12px] text-muted-foreground">
            <span>{t('accountModelsConfigHint')}</span>
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => openSettings('providers')}>{t('accountGoToModelServices')}<ChevronRight data-icon="inline-end" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
