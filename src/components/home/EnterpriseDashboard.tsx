import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FiArrowDown, FiArrowUp, FiCheck, FiChevronDown, FiChevronRight, FiCloud,
  FiCpu, FiDownload, FiEdit2, FiFolder, FiGithub, FiPlay, FiPlus, FiRefreshCw,
  FiSearch, FiSettings, FiTrash2, FiUpload, FiX,
} from 'react-icons/fi';
import { useChatStore, useModelStore, useProviderStore, useUIStore, useWorkspaceStore } from '../../stores';
import {
  NEXT_STATUS,
  STATUS_LABEL,
  addMember,
  addTask,
  applyRemoteSync,
  buildLocalWorkspace,
  computeSyncDiff,
  importTasksBundle,
  loadEnterpriseState,
  memberColor,
  memberInitials,
  pullFromCloud,
  pushToCloud,
  removeMember,
  removeTask,
  saveEnterpriseState,
  saveProfile,
  setAutoPull,
  setTaskStatus,
  toggleSharedModel,
  updateTask,
  type EnterpriseTask,
  type TaskPriority,
  type TaskStatus,
} from './enterpriseStore';
import {
  DEFAULT_REMOTE_URL,
  loadRemoteConfig,
  pullRemoteSync,
  pushRemoteSync,
  createRemoteWorkspace,
  inviteRemoteWorkspace,
  listRemoteTeamModels,
  saveRemoteAdminModel,
  assignRemoteTask,
  claimRemoteTask,
  saveRemoteConnector,
  saveRemoteConfig,
  type RemoteConfig,
  type RemoteTeamModel,
} from './remoteSync';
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

type DashboardTab = 'tasks' | 'sync' | 'models' | 'team';
type TaskFilter = 'all' | 'mine' | 'todo' | 'doing' | 'review' | 'done';

const EMPTY_FORM = { title: '', prompt: '', assignee: '', functionName: '', priority: '中' as TaskPriority };

function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minutes = Math.max(0, Math.floor(diff / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function formatContext(windowSize: number): string {
  if (!windowSize || windowSize <= 0) return '';
  return windowSize >= 1_000_000
    ? `${(windowSize / 1_000_000).toFixed(windowSize % 1_000_000 === 0 ? 0 : 1)}M 上下文`
    : `${Math.round(windowSize / 1000)}K 上下文`;
}

function Avatar({ name, color, small = false }: { name: string; color: string; small?: boolean }) {
  return (
    <span className={`ed-avatar${small ? ' ed-avatar-sm' : ''}`} style={{ backgroundColor: color }} title={name} aria-hidden="true">
      {memberInitials(name)}
    </span>
  );
}

export default function EnterpriseDashboard() {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const getSelectedModel = useModelStore((s) => s.getSelectedModel);
  const selectModel = useModelStore((s) => s.selectModel);
  const modelsByProvider = useModelStore((s) => s.models);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const selectedProviderId = useModelStore((s) => s.selectedProviderId);
  const fetchModels = useModelStore((s) => s.fetchModels);
  const providers = useProviderStore((s) => s.providers);
  const fetchProviders = useProviderStore((s) => s.fetchProviders);
  const toggleSettings = useUIStore((s) => s.toggleSettings);

  const [state, setState] = useState(loadEnterpriseState);
  const stateRef = useRef(state);
  stateRef.current = state;

  const [remote, setRemote] = useState<RemoteConfig>(loadRemoteConfig);
  const remoteRef = useRef(remote);
  remoteRef.current = remote;
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteModels, setRemoteModels] = useState<RemoteTeamModel[]>([]);
  const [assignmentDrafts, setAssignmentDrafts] = useState<Record<string, { assigneeId: string; prompt: string }>>({});
  const [modelDraft, setModelDraft] = useState({ name: '', provider: '', model: '', endpoint: '', assignedUserIds: [] as string[] });
  const [cloudProbeState, setCloudProbeState] = useState<'checking' | 'reachable' | 'offline'>('checking');
  const [newTeamWsOpen, setNewTeamWsOpen] = useState(false);
  const [newTeamWsName, setNewTeamWsName] = useState('');
  const [inviteForWs, setInviteForWs] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [connectorSettings, setConnectorSettings] = useState<EnterpriseConnectorSettings>(loadConnectorSettings);
  const [driveConnectorStatus, setDriveConnectorStatus] = useState<ConnectorStatus>({ state: 'unavailable' });
  const [githubConnectorStatus, setGithubConnectorStatus] = useState<ConnectorStatus>({ state: 'unavailable' });
  const [connectorBusy, setConnectorBusy] = useState<'drive' | 'github' | null>(null);

  const [tab, setTab] = useState<DashboardTab>('tasks');
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [newMember, setNewMember] = useState({ name: '', role: '' });
  const [profileDraft, setProfileDraft] = useState(state.profile);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const autoSyncedRef = useRef(false);

  useEffect(() => { saveEnterpriseState(state); }, [state]);
  useEffect(() => { setProfileDraft(state.profile); }, [state.profile]);

  const notify = useCallback((message: string, isError = false) => {
    setNotice(message);
    setNoticeIsError(isError);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 3600);
  }, []);

  const enabledProviders = useMemo(() => providers.filter((p) => p.enabled), [providers]);
  const hasElectron = typeof window !== 'undefined' && !!window.electronAPI;
  const isRemoteConnected = !!remote.token;

  const refreshConnectorStatuses = useCallback(async () => {
    const [drive, github] = await Promise.all([
      getGoogleDriveConnectorStatus(),
      getGithubConnectorStatus(),
    ]);
    setDriveConnectorStatus(drive);
    setGithubConnectorStatus(github);
  }, []);

  useEffect(() => { void refreshConnectorStatuses(); }, [refreshConnectorStatuses, hasElectron]);

  const updateConnectorSettings = (next: EnterpriseConnectorSettings) => {
    setConnectorSettings(next);
    saveConnectorSettings(next);
  };

  const applyConnectorSnapshot = (snapshot: EnterpriseConnectorSnapshot, source: string) => {
    setState((current) => ({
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

  const runConnector = async (provider: 'drive', direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    setConnectorBusy(provider);
    try {
      const snapshot = buildEnterpriseSnapshot(stateRef.current, remoteRef.current.email || stateRef.current.profile.email);
      if (provider === 'drive') {
        if (direction === 'push') {
          await pushGoogleDriveSnapshot(snapshot.owner.email, snapshot);
          if (remoteRef.current.token) void saveRemoteConnector(remoteRef.current, { provider: 'google-drive', target: driveConnectorStatus.account || snapshot.owner.email || 'google-drive', label: 'Google Drive 个人快照' }).catch(() => {});
          notify('已将工作台快照保存到 Google Drive');
        } else {
          const incoming = await pullGoogleDriveSnapshot(snapshot.owner.email);
          if (!incoming) notify('Google Drive 中还没有企业工作台快照', true);
          else { applyConnectorSnapshot(incoming, 'Google Drive'); notify('已从 Google Drive 恢复工作台快照'); }
        }
      }
      await refreshConnectorStatuses();
    } catch (error) {
      notify(error instanceof Error ? error.message : '连接器操作失败', true);
    } finally { setConnectorBusy(null); }
  };

  const runGithubProject = async (direction: 'push' | 'pull') => {
    if (connectorBusy) return;
    if (!rootPath) {
      notify('请先打开一个本地 Git 工作区', true);
      return;
    }
    setConnectorBusy('github');
    try {
      const info = await window.electronAPI.git.info(rootPath);
      if (!info.isRepo) throw new Error('当前工作区还不是 Git 仓库，请先克隆或初始化你的 GitHub 仓库');
      if (direction === 'push') {
        const result = await window.electronAPI.git.pushProject({
          cwd: rootPath,
          commitChanges: true,
          message: 'Update workspace via ConeCode Teams',
        });
        if (!result.ok) throw new Error(result.message);
        notify(result.message);
      } else {
        const branches = await window.electronAPI.git.localBranches(rootPath);
        const result = await window.electronAPI.git.pullProject({
          cwd: rootPath,
          branch: connectorSettings.github.branch.trim() || branches.current || undefined,
          originKey: branches.originKey,
        });
        if (!result.ok) throw new Error(result.message);
        notify(result.message);
        await useWorkspaceStore.getState().refreshFiles();
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : 'GitHub 工作区操作失败', true);
    } finally {
      setConnectorBusy(null);
    }
  };

  const handleDriveConnect = async () => {
    setConnectorBusy('drive');
    try {
      const status = await connectGoogleDrive();
      setDriveConnectorStatus(status);
      if (status.state === 'connected') {
        updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: true } });
        notify('Google Drive 已连接');
      } else notify(status.detail || 'Google Drive 连接失败', true);
    } catch (error) { notify(error instanceof Error ? error.message : 'Google Drive 连接失败', true); }
    finally { setConnectorBusy(null); }
  };

  const handleDriveDisconnect = async () => {
    setConnectorBusy('drive');
    try {
      await disconnectGoogleDrive();
      updateConnectorSettings({ ...connectorSettings, googleDrive: { enabled: false } });
      setDriveConnectorStatus({ state: 'signed-out', detail: '已断开 Google Drive' });
      notify('Google Drive 已断开，Teams 云端数据不受影响');
    } finally { setConnectorBusy(null); }
  };

  useEffect(() => {
    if (hasElectron) void fetchProviders();
  }, [hasElectron, fetchProviders]);

  const diff = useMemo(() => computeSyncDiff(state), [state]);
  const selfName = state.profile.name;
  const workspaceLabel = rootPath ? rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath : '本地工作区';

  const localWorkspace = useMemo(() => (rootPath ? buildLocalWorkspace(rootPath, selfName) : null), [rootPath, selfName]);
  const remoteMembers = useMemo(() => {
    const members = new Map<string, { id: string; name: string; email?: string }>();
    for (const workspace of state.cloudWorkspaces) {
      for (const member of workspace.members || []) members.set(member.id, member);
    }
    if (remote.userId && remote.email) members.set(remote.userId, { id: remote.userId, name: remote.userName || remote.email, email: remote.email });
    return [...members.values()];
  }, [remote.email, remote.userId, remote.userName, state.cloudWorkspaces]);

  /** Perform real remote sync against Teams cloud. Returns true on success; never fakes success. */
  const runRemoteSync = useCallback(async (
    direction: 'both' | 'pull',
    cfgOverride?: RemoteConfig,
    opts?: { silent?: boolean },
  ): Promise<boolean> => {
    const cfg = cfgOverride || remoteRef.current;
    if (!cfg.token) {
      if (!opts?.silent) notify('请先连接远端账号', true);
      return false;
    }
    if (!opts?.silent) setRemoteBusy(true);
    try {
      const current = stateRef.current;
      const localWs = rootPath ? buildLocalWorkspace(rootPath, current.profile.name, Date.now()) : null;
      const payload = direction === 'both'
        ? await pushRemoteSync(cfg, {
            tasks: current.tasks,
            workspaces: localWs ? [localWs] : current.cloudWorkspaces,
            deletedIds: current.deletedTasks,
            deletedWorkspaceIds: current.deletedWorkspaceIds,
          })
        : await pullRemoteSync(cfg);
      if (Array.isArray(payload.models)) setRemoteModels(payload.models as RemoteTeamModel[]);
      if (payload.user?.id || payload.user?.role) {
        const nextConfig = { ...cfg, ...(payload.user?.id ? { userId: payload.user.id } : {}), ...(payload.user?.role ? { role: payload.user.role } : {}) };
        saveRemoteConfig(nextConfig);
        setRemote(nextConfig);
      }
      setState((prev) => applyRemoteSync(prev, payload, Date.now(), { silent: opts?.silent }));
      if (!opts?.silent) {
        notify(direction === 'both'
          ? `已与云端同步：${payload.workspaces.length} 个工作区、${payload.tasks.length} 项任务`
          : `已从云端拉取 ${payload.workspaces.length} 个工作区、${payload.tasks.length} 项任务`);
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : '云端同步失败';
      if (message.includes('重新连接') || message.includes('邮箱或密码')) {
        const cleared: RemoteConfig = { ...cfg, token: '' };
        saveRemoteConfig(cleared);
        setRemote(cleared);
      }
      if (!opts?.silent) notify(message, true);
      return false;
    } finally {
      if (!opts?.silent) setRemoteBusy(false);
    }
  }, [notify, rootPath]);

  // Every time Work opens: automatically check remote session/connectivity and pull this user's workspaces.
  useEffect(() => {
    if (autoSyncedRef.current) return;
    autoSyncedRef.current = true;
    const saved = remoteRef.current;
    if (saved.token) {
      void runRemoteSync('pull', saved, { silent: true }).then((ok) => setCloudProbeState(ok ? 'reachable' : 'offline'));
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    fetch(`${saved.baseUrl}/api/auth/me`, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then((res) => setCloudProbeState(res.status > 0 && res.status < 500 ? 'reachable' : 'offline'))
      .catch(() => setCloudProbeState('offline'))
      .finally(() => window.clearTimeout(timer));
  }, [runRemoteSync]);

  // Auto-pull interval (15s) hits remote /api/sync when connected, local snapshot otherwise.
  useEffect(() => {
    if (!state.autoPull) return;
    const timer = window.setInterval(() => {
      if (remoteRef.current.token) {
        void runRemoteSync('pull', undefined, { silent: true }).then((ok) => { if (ok) setCloudProbeState('reachable'); });
      } else {
        setState((current) => (computeSyncDiff(current).toPull > 0 ? pullFromCloud(current, Date.now()).state : current));
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [state.autoPull, runRemoteSync]);

  const OWNER_KEY = 'conecode.enterprise.remote.owner';
  const handleRemoteConnect = async () => {
    setRemoteBusy(true);
    try {
      if (!window.electronAPI?.account?.beginAuth) {
        throw new Error('请在 ConeCode 桌面软件中完成账号授权');
      }
      const result = await window.electronAPI.account.beginAuth();
      if (!result.ok || !result.token) throw new Error(result.error || '账号授权未完成');
      const cfg: RemoteConfig = {
        baseUrl: DEFAULT_REMOTE_URL,
        email: result.user?.email || '',
        token: result.token,
        userName: result.user?.name,
        userId: result.user?.id,
        role: result.user?.role,
      };
      let previousOwner = '';
      try { previousOwner = window.localStorage.getItem(OWNER_KEY) || ''; window.localStorage.setItem(OWNER_KEY, cfg.email); } catch {}
      saveRemoteConfig(cfg);
      setRemote(cfg);
      setCloudProbeState('reachable');
      if (previousOwner && previousOwner !== cfg.email) {
        // Never carry the previous account's local profile, members, model
        // visibility or activity feed into another account session.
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
          activity: [{ id: `act-account-${Date.now()}`, text: `已切换到 ${cfg.email} 的企业账号`, time: Date.now() }],
        }));
      }
      const pullOk = await runRemoteSync('pull', cfg, { silent: true });
      const pushOk = pullOk ? await runRemoteSync('both', cfg, { silent: true }) : false;
      if (pushOk) {
        notify(`欢迎回来，${cfg.userName || cfg.email}！已加载你的云端工作区`);
      } else {
        notify(`已连接 ${cfg.baseUrl}，稍后点击「立即同步」重试`, true);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '连接远端失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleAssignRemoteTask = async (task: EnterpriseTask) => {
    if (!remote.token || remote.role !== 'admin') return;
    const draft = assignmentDrafts[task.id] || { assigneeId: task.assigneeId || '', prompt: task.assignmentPrompt || '' };
    if (!draft.assigneeId) {
      notify('请选择要分配的团队成员', true);
      return;
    }
    setRemoteBusy(true);
    try {
      await assignRemoteTask(remote, task.id, draft.assigneeId, draft.prompt);
      await runRemoteSync('pull', undefined, { silent: true });
      notify(`任务「${task.title}」已完成分配`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '任务分配失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleClaimRemoteTask = async (task: EnterpriseTask) => {
    if (!remote.token || !remote.userId || remoteBusy) return;
    setRemoteBusy(true);
    try {
      await claimRemoteTask(remote, task.id);
      await runRemoteSync('pull', undefined, { silent: true });
      notify(`已领取任务「${task.title}」`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '领取任务失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleSaveRemoteModel = async () => {
    if (!remote.token || remote.role !== 'admin') return;
    const draft = modelDraft;
    if (!draft.name.trim() || !draft.provider.trim() || !draft.model.trim()) {
      notify('请填写模型名称、Provider 和模型标识', true);
      return;
    }
    setRemoteBusy(true);
    try {
      const saved = await saveRemoteAdminModel(remote, {
        id: `model-${draft.provider.trim()}-${draft.model.trim()}`.replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 100),
        name: draft.name.trim(),
        provider: draft.provider.trim(),
        model: draft.model.trim(),
        endpoint: draft.endpoint.trim(),
        enabled: true,
        assignedUserIds: draft.assignedUserIds,
      });
      setRemoteModels((current) => [...current.filter((item) => item.id !== saved.id), saved]);
      setModelDraft({ name: '', provider: '', model: '', endpoint: '', assignedUserIds: [] });
      notify(`已分发模型「${saved.name}」`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '模型分发失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleCreateTeamWorkspace = async () => {
    const name = newTeamWsName.trim();
    if (!name || !remote.token || remoteBusy) return;
    setRemoteBusy(true);
    try {
      await createRemoteWorkspace(remote, name);
      setNewTeamWsName('');
      setNewTeamWsOpen(false);
      await runRemoteSync('pull', undefined, { silent: true });
      notify(`已创建团队工作区「${name}」，可通过邀请成员加入`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '创建工作区失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleSendInvite = async (workspaceId: string) => {
    const email = inviteEmail.trim().toLowerCase();
    if (!email || !remote.token || remoteBusy) return;
    setRemoteBusy(true);
    try {
      const message = await inviteRemoteWorkspace(remote, workspaceId, email);
      setInviteEmail('');
      setInviteForWs(null);
      notify(message);
    } catch (error) {
      notify(error instanceof Error ? error.message : '邀请失败', true);
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleDisconnect = () => {
    const cleared: RemoteConfig = { ...remote, token: '' };
    saveRemoteConfig(cleared);
    setRemote(cleared);
    notify('已断开云端连接，本地任务保留在本机');
  };

  const handleSyncAction = (direction: 'push' | 'pull' | 'both') => {
    if (remoteRef.current.token) {
      if (direction === 'pull') void runRemoteSync('pull');
      else void runRemoteSync('both');
      return;
    }
    setState((current) => {
      let next = current;
      let pushed = 0;
      let pulled = 0;
      if (direction === 'push' || direction === 'both') {
        const result = pushToCloud(next);
        next = result.state;
        pushed = result.count;
      }
      if (direction === 'pull' || direction === 'both') {
        const result = pullFromCloud(next);
        next = result.state;
        pulled = result.count;
      }
      notify(direction === 'push'
        ? (pushed ? `已推送到本机团队快照（${pushed} 项变更）` : '本机快照已是最新')
        : direction === 'pull'
          ? (pulled ? `已拉取 ${pulled} 项更新` : '本机快照暂无新更新')
          : `本机快照同步完成：推送 ${pushed} 项，拉取 ${pulled} 项`);
      return next;
    });
  };

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const localWsId = localWorkspace?.id;
    return state.tasks.filter((task) => {
      if (workspaceFilter !== 'all') {
        const matchesWs = task.workspaceId === workspaceFilter || (localWsId === workspaceFilter && !task.workspaceId);
        if (!matchesWs) return false;
      }
      if (filter === 'mine' && task.assignee !== selfName) return false;
      if (filter !== 'all' && filter !== 'mine' && task.status !== filter) return false;
      if (q && !`${task.title} ${task.prompt} ${task.assignee} ${task.functionName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [state.tasks, filter, workspaceFilter, query, selfName, localWorkspace]);

  const workspaceChips = useMemo(() => {
    const list: Array<{ id: string; label: string; sub?: string; count: number }> = [];
    if (localWorkspace) {
      list.push({ id: localWorkspace.id, label: localWorkspace.name, sub: '本机', count: state.tasks.filter((t) => t.workspaceId === localWorkspace.id || !t.workspaceId).length });
    }
    for (const ws of state.cloudWorkspaces) {
      if (list.some((item) => item.id === ws.id)) continue;
      list.push({ id: ws.id, label: ws.name, sub: '云端', count: state.tasks.filter((t) => t.workspaceId === ws.id).length });
    }
    return list;
  }, [localWorkspace, state.cloudWorkspaces, state.tasks]);

  const functionSuggestions = useMemo(() => {
    const names = new Set(['产品研发', '前端工程', '平台工程', '代码质量', '产品设计']);
    state.tasks.forEach((task) => names.add(task.functionName));
    return [...names];
  }, [state.tasks]);

  const openCreateEditor = () => {
    setTab('tasks');
    setEditingId(null);
    setForm({ ...EMPTY_FORM, assignee: selfName, functionName: '产品研发' });
    setEditorOpen(true);
    window.setTimeout(() => editorRef.current?.querySelector('input')?.focus(), 30);
  };

  const openEditEditor = (task: EnterpriseTask) => {
    setEditingId(task.id);
    setForm({ title: task.title, prompt: task.prompt, assignee: task.assignee, functionName: task.functionName, priority: task.priority });
    setEditorOpen(true);
    editorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  const submitEditor = () => {
    if (!form.title.trim() || !form.prompt.trim()) return;
    if (editingId) {
      setState((current) => updateTask(current, editingId, form));
      notify('任务已更新');
    } else {
      const wsId = workspaceFilter !== 'all' ? workspaceFilter : localWorkspace?.id;
      setState((current) => addTask(current, { ...form, workspaceId: wsId }));
      notify('已创建待办任务');
    }
    setEditorOpen(false);
    setEditingId(null);
  };

  const executeTask = async (task: EnterpriseTask) => {
    const model = getSelectedModel();
    if (!model) {
      notify('请先选择一个模型再执行任务', true);
      toggleSettings();
      return;
    }
    setState((current) => setTaskStatus(current, task.id, 'doing'));
    await sendMessage(task.prompt, model.providerId, model.id);
  };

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
      setState((current) => {
        const result = importTasksBundle(current, list);
        notify(result.count > 0 ? `已导入 ${result.count} 项新任务` : '任务包中没有可新增的任务', result.count === 0 && !Array.isArray(list));
        return result.state;
      });
    } catch {
      notify('任务包格式无效，请选择 JSON 文件', true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleLoadProviderModels = async (providerId: string) => {
    setBusyProvider(providerId);
    try {
      const ok = await fetchModels(providerId);
      if (!ok) notify('模型列表加载失败，请检查密钥或网络', true);
    } finally {
      setBusyProvider(null);
    }
  };

  const tabs: Array<{ id: DashboardTab; label: string; meta?: string; dot?: boolean }> = [
    { id: 'tasks', label: '任务', meta: String(state.tasks.filter((t) => t.status !== 'done').length) },
    { id: 'sync', label: '同步', dot: diff.toPush > 0 },
    { id: 'models', label: '共享模型' },
    { id: 'team', label: '团队与账号' },
  ];

  return (
    <div className="ed-root">
      <header className="ed-topbar">
        <div className="ed-topbar-left">
          <h1 className="ed-title">企业工作台</h1>
          <div className="ed-topbar-meta">
            <span className={`ed-conn-badge${isRemoteConnected ? ' online' : ''}`}>
              <i />{isRemoteConnected ? '云端已连接' : cloudProbeState === 'checking' ? '正在检测云端…' : cloudProbeState === 'offline' ? '云端不可达' : '未登录云端'}
            </span>
            <span className="ed-workspace" title={rootPath || undefined}><FiFolder size={13} />{workspaceLabel}</span>
          </div>
        </div>
        <div className="ed-topbar-actions">
          {workspaceChips.length > 0 && (
            <select
              className="ed-ws-select"
              aria-label="切换工作区"
              value={workspaceFilter}
              onChange={(event) => { setWorkspaceFilter(event.target.value); setTab('tasks'); }}
            >
              <option value="all">全部工作区</option>
              {workspaceChips.map((ws) => <option key={ws.id} value={ws.id}>{ws.label}{ws.sub ? `（${ws.sub}）` : ''}</option>)}
            </select>
          )}
          <button type="button" className="ed-btn ed-btn-secondary" disabled={remoteBusy} onClick={() => (isRemoteConnected ? void runRemoteSync('both') : handleSyncAction('both'))}>
            <FiRefreshCw size={14} className={remoteBusy ? 'ed-spin' : ''} />
            <span>{remoteBusy ? '同步中' : '同步'}</span>
          </button>
          <button type="button" className="ed-btn ed-btn-primary" onClick={openCreateEditor}>
            <FiPlus size={15} />
            <span>新建任务</span>
          </button>
        </div>
      </header>

      <nav className="ed-tabs" role="tablist" aria-label="企业工作台导航">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`ed-tab${tab === item.id ? ' active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            <span>{item.label}</span>
            {item.meta && <span className="ed-tab-count">{item.meta}</span>}
            {item.dot && <span className="ed-tab-dot" aria-label="有未同步变更" />}
          </button>
        ))}
      </nav>

      {notice && (
        <div role="status" className={`ed-notice${noticeIsError ? ' error' : ''}`}>
          <span>{notice}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setNotice('')}><FiX size={14} /></button>
        </div>
      )}

      {tab === 'tasks' && (
        <section aria-label="团队任务">
          {workspaceChips.length > 0 && (
            <div className="ed-ws-bar" aria-label="工作区筛选">
              <span className="ed-ws-bar-label">工作区</span>
              <div className="ed-ws-chips">
                <button type="button" className={`ed-ws-chip${workspaceFilter === 'all' ? ' active' : ''}`} onClick={() => setWorkspaceFilter('all')}>
                  全部 <span>{state.tasks.length}</span>
                </button>
                {workspaceChips.map((ws) => (
                  <button type="button" key={ws.id} className={`ed-ws-chip${workspaceFilter === ws.id ? ' active' : ''}`} onClick={() => setWorkspaceFilter(ws.id)}>
                    <FiFolder size={12} />{ws.label}<span>{ws.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="ed-toolbar">
            <div className="ed-segments" role="group" aria-label="任务筛选">
              {([['all', '全部'], ['mine', '我的'], ['todo', '待开始'], ['doing', '进行中'], ['review', '待审核'], ['done', '已完成']] as Array<[TaskFilter, string]>).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={filter === value} className={`ed-segment${filter === value ? ' active' : ''}`} onClick={() => setFilter(value)}>
                  {label}
                </button>
              ))}
            </div>
            <label className="ed-search">
              <FiSearch size={14} aria-hidden="true" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务、功能或负责人" aria-label="搜索任务" />
              {query && <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}><FiX size={13} /></button>}
            </label>
          </div>

          {editorOpen && (
            <div ref={editorRef} className="ed-editor">
              <div className="ed-editor-head">
                <h2>{editingId ? '编辑任务' : '新建待办任务'}</h2>
                <button type="button" className="ed-icon-btn" aria-label="关闭编辑器" onClick={() => { setEditorOpen(false); setEditingId(null); }}><FiX size={16} /></button>
              </div>
              <div className="ed-field">
                <label htmlFor="ed-task-title">任务标题</label>
                <input id="ed-task-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：优化团队任务同步" />
              </div>
              <div className="ed-field">
                <label htmlFor="ed-task-prompt">待办提示词</label>
                <textarea id="ed-task-prompt" rows={3} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} placeholder="写下希望 AI 或团队完成的具体工作，执行时会直接作为指令发送" />
              </div>
              <div className="ed-field-grid">
                <div className="ed-field">
                  <label htmlFor="ed-task-fn">功能 / 领域</label>
                  <input id="ed-task-fn" list="ed-function-options" value={form.functionName} onChange={(e) => setForm({ ...form, functionName: e.target.value })} placeholder="输入或选择功能" />
                  <datalist id="ed-function-options">
                    {functionSuggestions.map((name) => <option key={name} value={name} />)}
                  </datalist>
                </div>
                <div className="ed-field">
                  <label htmlFor="ed-task-assignee">负责人</label>
                  <select id="ed-task-assignee" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })}>
                    {![...state.members.map((m) => m.name), form.assignee].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </div>
                <div className="ed-field">
                  <label htmlFor="ed-task-priority">优先级</label>
                  <select id="ed-task-priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as TaskPriority })}>
                    <option value="高">高</option>
                    <option value="中">中</option>
                    <option value="低">低</option>
                  </select>
                </div>
              </div>
              <div className="ed-editor-actions">
                <button type="button" className="ed-btn ed-btn-ghost" onClick={() => { setEditorOpen(false); setEditingId(null); }}>取消</button>
                <button type="button" className="ed-btn ed-btn-primary" disabled={!form.title.trim() || !form.prompt.trim()} onClick={submitEditor}>
                  {editingId ? '保存修改' : '创建任务'}
                </button>
              </div>
            </div>
          )}

          <div className="ed-surface ed-task-list">
            {filteredTasks.length === 0 ? (
              <div className="ed-empty">
                <p className="ed-empty-title">{query || filter !== 'all' || workspaceFilter !== 'all' ? '当前筛选下没有任务' : '还没有团队任务'}</p>
                <p className="ed-empty-desc">{isRemoteConnected ? '可点击右上角「同步」从 account.agibase.dev 拉取最新工作区与任务' : '在「同步」标签连接远端账号即可拉取团队云端任务'}</p>
                {(query || filter !== 'all' || workspaceFilter !== 'all')
                  ? <button type="button" className="ed-btn ed-btn-secondary" onClick={() => { setQuery(''); setFilter('all'); setWorkspaceFilter('all'); }}>清除筛选</button>
                  : <button type="button" className="ed-btn ed-btn-primary" onClick={openCreateEditor}><FiPlus size={14} />新建任务</button>}
              </div>
            ) : filteredTasks.map((task) => {
              const expanded = expandedId === task.id;
              const taskWs = task.workspaceId ? workspaceChips.find((w) => w.id === task.workspaceId) : undefined;
              return (
                <div key={task.id} className={`ed-task-row${task.status === 'done' ? ' is-done' : ''}`}>
                  <div className="ed-task-main-line">
                    <button
                      type="button"
                      className={`ed-check${task.status === 'done' ? ' checked' : ''}`}
                      aria-label={task.status === 'done' ? '标记为待开始' : '标记为已完成'}
                      onClick={() => setState((current) => setTaskStatus(current, task.id, task.status === 'done' ? 'todo' : 'done'))}
                    >
                      {task.status === 'done' && <FiCheck size={12} />}
                    </button>
                    <button type="button" className="ed-task-summary" aria-expanded={expanded} onClick={() => setExpandedId(expanded ? null : task.id)}>
                      <span className="ed-task-title-line">
                        <span className="ed-task-title">{task.title}</span>
                        <span className={`ed-pill ed-prio-${task.priority}`}>{task.priority}优先级</span>
                        <span className="ed-fn-tag">{task.functionName}</span>
                        {taskWs && workspaceFilter === 'all' && <span className="ed-fn-tag ed-fn-ws">· {taskWs.label}</span>}
                      </span>
                      <span className="ed-task-prompt-preview">{task.prompt}</span>
                    </button>
                    <div className="ed-task-meta">
                      <span className="ed-assignee">
                        <Avatar name={task.assignee} color={memberColor(task.assignee, state.members)} small />
                        <span className="ed-assignee-name">{task.assignee}</span>
                      </span>
                      <span className="ed-updated">{relativeTime(task.updatedAt)}</span>
                    </div>
                    <div className="ed-task-controls">
                      <select
                        className={`ed-status-select st-${task.status}`}
                        aria-label={`${task.title} 的状态`}
                        value={task.status}
                        onChange={(e) => setState((current) => setTaskStatus(current, task.id, e.target.value as TaskStatus))}
                      >
                        <option value="todo">{STATUS_LABEL.todo}</option>
                        <option value="doing">{STATUS_LABEL.doing}</option>
                        <option value="review">{STATUS_LABEL.review}</option>
                        <option value="done">{STATUS_LABEL.done}</option>
                      </select>
                      <button type="button" className="ed-run-btn" title="在对话中用当前模型执行提示词" onClick={() => void executeTask(task)}>
                        <FiPlay size={12} />
                        <span>执行</span>
                      </button>
                      <button type="button" className="ed-icon-btn" aria-label={`编辑 ${task.title}`} onClick={() => openEditEditor(task)}><FiEdit2 size={14} /></button>
                      <button type="button" className="ed-icon-btn danger" aria-label={`删除 ${task.title}`} onClick={() => setState((current) => removeTask(current, task.id))}><FiTrash2 size={14} /></button>
                      <button type="button" className="ed-icon-btn ed-expand-btn" aria-label={expanded ? '收起详情' : '展开详情'} onClick={() => setExpandedId(expanded ? null : task.id)}>
                        {expanded ? <FiChevronDown size={15} /> : <FiChevronRight size={15} />}
                      </button>
                    </div>
                  </div>
                  {expanded && (
                    <div className="ed-task-detail">
                      <div className="ed-detail-prompt">{task.prompt}</div>
                      {task.assignmentPrompt && <div className="ed-assignment-prompt"><strong>分工提示词</strong><span>{task.assignmentPrompt}</span></div>}
                      {isRemoteConnected && !task.assigneeId && (
                        <div className="ed-claim-row">
                          <span className="ed-sub">这个待办还没有成员领取</span>
                          <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={remoteBusy} onClick={() => void handleClaimRemoteTask(task)}>领取任务</button>
                        </div>
                      )}
                      {isRemoteConnected && remote.role === 'admin' && (
                        <div className="ed-assignment-panel">
                          <div className="ed-panel-head"><h3 className="ed-h3">管理员分配</h3><span className="ed-sub">把任务和分工提示词发给指定成员</span></div>
                          <div className="ed-field-grid">
                            <div className="ed-field">
                              <label htmlFor={`ed-assignee-${task.id}`}>领取成员</label>
                              <select
                                id={`ed-assignee-${task.id}`}
                                value={(assignmentDrafts[task.id] || { assigneeId: task.assigneeId || '', prompt: task.assignmentPrompt || '' }).assigneeId}
                                onChange={(event) => setAssignmentDrafts((current) => ({ ...current, [task.id]: { ...(current[task.id] || { prompt: task.assignmentPrompt || '' }), assigneeId: event.target.value } }))}
                              >
                                <option value="">选择成员</option>
                                {remoteMembers.map((member) => <option key={member.id} value={member.id}>{member.name} {member.email ? `（${member.email}）` : ''}</option>)}
                              </select>
                            </div>
                            <div className="ed-field">
                              <label htmlFor={`ed-assignment-prompt-${task.id}`}>分工提示词</label>
                              <textarea
                                id={`ed-assignment-prompt-${task.id}`}
                                rows={2}
                                value={(assignmentDrafts[task.id] || { assigneeId: task.assigneeId || '', prompt: task.assignmentPrompt || '' }).prompt}
                                onChange={(event) => setAssignmentDrafts((current) => ({ ...current, [task.id]: { ...(current[task.id] || { assigneeId: task.assigneeId || '' }), prompt: event.target.value } }))}
                                placeholder="给成员的专属执行提示词"
                              />
                            </div>
                          </div>
                          <button type="button" className="ed-btn ed-btn-primary ed-btn-sm" disabled={remoteBusy || !remoteMembers.length} onClick={() => void handleAssignRemoteTask(task)}>保存分配</button>
                        </div>
                      )}
                      <div className="ed-detail-footer">
                        <span>状态：{STATUS_LABEL[task.status]} · 下一步可流转为「{STATUS_LABEL[NEXT_STATUS[task.status]]}」</span>
                        <button type="button" className="ed-text-btn" onClick={() => setState((current) => setTaskStatus(current, task.id, NEXT_STATUS[task.status]))}>
                          流转为{STATUS_LABEL[NEXT_STATUS[task.status]]}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {tab === 'sync' && (
        <section aria-label="云端同步" className="ed-stack">
          <div className="ed-surface ed-sync-box">
            <div className="ed-section-head">
              <div>
                <h2 className="ed-h2">远端服务器同步</h2>
                <p className="ed-sub">连接 account.agibase.dev，团队成员共享云端工作区、任务进度与更新。</p>
              </div>
              {isRemoteConnected && <span className="ed-conn-badge online"><i />已连接</span>}
            </div>

            {isRemoteConnected ? (
              <>
                <div className="ed-remote-status">
                  <div>
                    <div className="ed-label-strong">{remote.baseUrl}</div>
                    <div className="ed-sub">当前用户：{remote.userName || remote.email}（{remote.email}）· 上次同步：{state.lastSyncAt ? relativeTime(state.lastSyncAt) : '尚未同步'}</div>
                  </div>
                  <button type="button" className="ed-btn ed-btn-ghost" onClick={handleDisconnect}>断开连接</button>
                </div>
                <div className="ed-sync-metrics">
                  <div className="ed-metric"><FiCloud size={15} /><strong>{state.cloudWorkspaces.length}</strong><span>云端工作区</span></div>
                  <div className="ed-metric muted"><FiCheck size={15} /><strong>{state.cloudTasks.length}</strong><span>云端任务</span></div>
                  <div className="ed-metric"><FiArrowUp size={15} /><strong>{diff.toPush}</strong><span>本地待推送</span></div>
                </div>
                <div className="ed-action-row">
                  <button type="button" className="ed-btn ed-btn-primary" disabled={remoteBusy} onClick={() => void runRemoteSync('both')}><FiRefreshCw size={14} className={remoteBusy ? 'ed-spin' : ''} />立即同步（推送并拉取）</button>
                  <button type="button" className="ed-btn ed-btn-secondary" disabled={remoteBusy} onClick={() => void runRemoteSync('pull')}><FiDownload size={14} />从云端拉取</button>
                </div>
              </>
            ) : (
              <div className="ed-remote-form">
                <div className="ed-account-authorization">
                  <div className="ed-account-authorization-icon"><FiCloud size={20} /></div>
                  <div>
                    <h3 className="ed-h3">通过 account.agibase.dev 授权</h3>
                    <p className="ed-sub">桌面软件会打开统一账号网站。请在那里使用邮箱验证码登录或注册，完成后自动返回 ConeCode。</p>
                  </div>
                </div>
                <div className="ed-action-row">
                  <button type="button" className="ed-btn ed-btn-primary" disabled={remoteBusy} onClick={() => void handleRemoteConnect()}>
                    <FiCloud size={14} />{remoteBusy ? '正在等待账号授权…' : '打开 account.agibase.dev 登录'}
                  </button>
                  <span className="ed-action-hint">Teams 任务、分配、领取、提示词和模型分发都在此桌面控制台完成。</span>
                </div>
              </div>
            )}
          </div>

          <div className="ed-surface">
            <div className="ed-panel-head">
              <div className="ed-ws-head-row">
                <div>
                  <h3 className="ed-h3">我的云端工作区</h3>
                  <p className="ed-sub">{isRemoteConnected ? '个人空间互相隔离，团队工作区邀请成员后共享任务。' : '登录或注册账号后，这里会列出你的个人空间和加入的团队工作区。'}</p>
                </div>
                {isRemoteConnected && (
                  <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={remoteBusy} onClick={() => setNewTeamWsOpen((v) => !v)}>
                    新建团队工作区
                  </button>
                )}
              </div>
            </div>
            {isRemoteConnected && newTeamWsOpen && (
              <form className="ed-inline-invite" onSubmit={(e) => { e.preventDefault(); void handleCreateTeamWorkspace(); }}>
                <input value={newTeamWsName} onChange={(e) => setNewTeamWsName(e.target.value)} placeholder="团队工作区名称，如：客户端研发组" maxLength={120} aria-label="新团队工作区名称" />
                <button type="submit" className="ed-btn ed-btn-primary ed-btn-sm" disabled={remoteBusy || !newTeamWsName.trim()}>创建</button>
              </form>
            )}
            {state.cloudWorkspaces.length === 0 ? (
              <div className="ed-inline-empty">{isRemoteConnected ? '尚未获取到云端工作区，点击上方「从云端拉取」刷新。' : '尚未登录或注册云端账号。'}</div>
            ) : (
              <ul className="ed-ws-list">
                {state.cloudWorkspaces.map((ws) => {
                  const count = state.tasks.filter((t) => t.workspaceId === ws.id).length;
                  const isCurrentLocal = localWorkspace?.id === ws.id;
                  return (
                    <li key={ws.id} className="ed-ws-item-wrap">
                      <div className="ed-ws-item">
                        <span className="ed-ws-icon"><FiFolder size={16} /></span>
                        <div className="ed-ws-info">
                          <div className="ed-label-strong">
                            {ws.name}
                            <span className={`ed-local-tag${ws.isPersonal ? '' : ' team'}`}>{ws.isPersonal ? '个人空间' : '团队工作区'}</span>
                            {isCurrentLocal && <span className="ed-local-tag">当前本地</span>}
                          </div>
                          <div className="ed-sub">{ws.role === 'owner' ? '由你创建' : `由 ${ws.owner} 创建`} · {relativeTime(ws.lastSyncedAt)}</div>
                        </div>
                        <div className="ed-ws-actions">
                          <span className="ed-tab-count">{count} 项任务</span>
                          {isRemoteConnected && !ws.isPersonal && (
                            <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" onClick={() => { setInviteForWs(inviteForWs === ws.id ? null : ws.id); setInviteEmail(''); }}>邀请</button>
                          )}
                          <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" onClick={() => { setWorkspaceFilter(ws.id); setTab('tasks'); }}>查看任务</button>
                        </div>
                      </div>
                      {inviteForWs === ws.id && (
                        <form className="ed-inline-invite" onSubmit={(e) => { e.preventDefault(); void handleSendInvite(ws.id); }}>
                          <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="输入对方邮箱（未注册也可先邀请）" aria-label={`邀请成员到 ${ws.name}`} required />
                          <button type="submit" className="ed-btn ed-btn-primary ed-btn-sm" disabled={remoteBusy || !inviteEmail.trim()}>{remoteBusy ? '发送中…' : '发送邀请'}</button>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="ed-surface ed-connector-box">
            <div className="ed-panel-head">
              <div>
                <h3 className="ed-h3">数据连接器</h3>
                <p className="ed-sub">Teams 负责团队协作和管理员分发。GitHub 代码操作直接作用于你本机的 Git 工作区和你自己的仓库，凭据只保存在桌面端安全存储。</p>
              </div>
            </div>
            <div className="ed-connector-grid">
              <div className="ed-connector-card">
                <div className="ed-connector-head">
                  <div className="ed-connector-brand"><FiCloud size={16} /><strong>Google Drive</strong></div>
                  <span className={`ed-conn-badge${driveConnectorStatus.state === 'connected' ? ' online' : ''}`}><i />{driveConnectorStatus.state === 'connected' ? '已连接' : driveConnectorStatus.state === 'configured' ? '待连接' : driveConnectorStatus.state === 'unavailable' ? '桌面端可用' : '未连接'}</span>
                </div>
                <p className="ed-sub">个人快照保存在 Google Drive 的 appDataFolder。该位置只对当前 Google 账号可见。</p>
                {driveConnectorStatus.account && <div className="ed-connector-account">{driveConnectorStatus.account}</div>}
                {driveConnectorStatus.detail && <div className="ed-connector-detail">{driveConnectorStatus.detail}</div>}
                <div className="ed-action-row">
                  {driveConnectorStatus.state === 'connected' ? (
                    <>
                      <button type="button" className="ed-btn ed-btn-primary ed-btn-sm" disabled={connectorBusy !== null} onClick={() => void runConnector('drive', 'push')}>{connectorBusy === 'drive' ? '处理中…' : '保存快照'}</button>
                      <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={connectorBusy !== null} onClick={() => void runConnector('drive', 'pull')}>恢复快照</button>
                      <button type="button" className="ed-btn ed-btn-ghost ed-btn-sm" disabled={connectorBusy !== null} onClick={() => void handleDriveDisconnect()}>断开</button>
                    </>
                  ) : <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={connectorBusy !== null || driveConnectorStatus.state === 'unavailable'} onClick={() => void handleDriveConnect()}>{connectorBusy === 'drive' ? '正在连接…' : '连接 Google Drive'}</button>}
                </div>
              </div>

              <div className="ed-connector-card">
                <div className="ed-connector-head">
                  <div className="ed-connector-brand"><FiGithub size={16} /><strong>GitHub</strong></div>
                  <span className={`ed-conn-badge${githubConnectorStatus.state === 'connected' ? ' online' : ''}`}><i />{githubConnectorStatus.state === 'connected' ? '已连接' : githubConnectorStatus.state === 'unavailable' ? '不可用' : '未连接'}</span>
                </div>
                <p className="ed-sub">直接使用你本机的 GitHub CLI 凭据，对当前本地 Git 工作区执行提交、推送和拉取。代码不会经过 Teams 服务器。</p>
                <div className="ed-field-grid ed-connector-fields">
                  <div className="ed-field"><label htmlFor="ed-github-branch">分支（可选）</label><input id="ed-github-branch" value={connectorSettings.github.branch} onChange={(e) => updateConnectorSettings({ ...connectorSettings, github: { ...connectorSettings.github, branch: e.target.value } })} placeholder="当前分支" /></div>
                  <div className="ed-field"><label>当前工作区</label><div className="ed-connector-detail">{rootPath || '未打开本地工作区'}</div></div>
                </div>
                {githubConnectorStatus.account && <div className="ed-connector-account">@{githubConnectorStatus.account}</div>}
                {githubConnectorStatus.detail && <div className="ed-connector-detail">{githubConnectorStatus.detail}</div>}
                <div className="ed-action-row">
                  {githubConnectorStatus.state !== 'connected' ? <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={connectorBusy !== null || githubConnectorStatus.state === 'unavailable'} onClick={async () => { try { await window.electronAPI.githubAccount.begin(); await refreshConnectorStatuses(); } catch (error) { notify(error instanceof Error ? error.message : 'GitHub 登录失败', true); } }}>{connectorBusy === 'github' ? '正在连接…' : '登录 GitHub'}</button> : (
                    <>
                      <button type="button" className="ed-btn ed-btn-primary ed-btn-sm" disabled={connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('push')}>{connectorBusy === 'github' ? '处理中…' : '提交并推送代码'}</button>
                      <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={connectorBusy !== null || !rootPath} onClick={() => void runGithubProject('pull')}>从仓库拉取代码</button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="ed-surface ed-sync-box">
            <div className="ed-export-row">
              <div>
                <div className="ed-label-strong">{isRemoteConnected ? '离线导出 / 导入任务包' : '本机团队空间（未连接远端时的离线快照）'}</div>
                <div className="ed-sub">{isRemoteConnected ? '也可以导出 JSON 任务包发给同事离线导入。' : `本地快照当前有 ${state.cloudTasks.length} 项任务，可离线推送到本机快照。`}</div>
              </div>
              <div className="ed-action-group">
                {!isRemoteConnected && <button type="button" className="ed-btn ed-btn-secondary" onClick={() => handleSyncAction('push')}><FiUpload size={14} />推送本机快照</button>}
                <button type="button" className="ed-btn ed-btn-secondary" onClick={handleExport}>导出任务包</button>
                <button type="button" className="ed-btn ed-btn-secondary" onClick={() => fileInputRef.current?.click()}>导入任务包</button>
                <input ref={fileInputRef} type="file" accept=".json,application/json" hidden onChange={(e) => void handleImportFile(e.target.files?.[0])} />
              </div>
            </div>
          </div>

          <div className="ed-two-col">
            <div className="ed-surface">
              <div className="ed-panel-head"><h3 className="ed-h3">最近动态</h3></div>
              <ul className="ed-feed">
                {state.activity.slice(0, 8).map((item) => (
                  <li key={item.id} className="ed-feed-item">
                    <span className="ed-feed-dot" aria-hidden="true" />
                    <span className="ed-feed-text">{item.text}</span>
                    <span className="ed-feed-time">{relativeTime(item.time)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="ed-surface">
              <div className="ed-panel-head"><h3 className="ed-h3">同步偏好</h3></div>
              <div className="ed-pref-row">
                <div>
                  <div className="ed-label-strong">自动拉取团队进度</div>
                  <p className="ed-sub">每 15 秒自动从{isRemoteConnected ? ' teams 云端 ' : '本机团队空间 '}拉取新工作区与任务更新。</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.autoPull}
                  aria-label="自动拉取团队进度"
                  className={`ed-switch${state.autoPull ? ' on' : ''}`}
                  onClick={() => setState((current) => setAutoPull(current, !current.autoPull))}
                >
                  <span />
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {tab === 'models' && (
        <section aria-label="共享模型" className="ed-stack">
          <div className="ed-section-head">
            <div>
              <h2 className="ed-h2">共享模型</h2>
              <p className="ed-sub">选择团队共享使用的模型，密钥仍由本机模型配置安全管理。</p>
            </div>
            <button type="button" className="ed-btn ed-btn-secondary" onClick={toggleSettings}><FiSettings size={14} />模型与密钥设置</button>
          </div>

          {isRemoteConnected && remote.role === 'admin' && (
            <div className="ed-surface ed-admin-models">
              <div className="ed-panel-head">
                <div><h3 className="ed-h3">管理员模型分发</h3><p className="ed-sub">在桌面控制台登记团队模型，成员只会看到管理员分发给他们的模型。</p></div>
                <button type="button" className="ed-btn ed-btn-ghost ed-btn-sm" disabled={remoteBusy} onClick={async () => { try { setRemoteModels(await listRemoteTeamModels(remote)); } catch (error) { notify(error instanceof Error ? error.message : '模型列表加载失败', true); } }}>刷新分发</button>
              </div>
              <div className="ed-field-grid">
                <div className="ed-field"><label htmlFor="ed-admin-model-name">显示名称</label><input id="ed-admin-model-name" value={modelDraft.name} onChange={(event) => setModelDraft({ ...modelDraft, name: event.target.value })} placeholder="例如：团队 GPT-4.1" /></div>
                <div className="ed-field"><label htmlFor="ed-admin-model-provider">Provider</label><input id="ed-admin-model-provider" value={modelDraft.provider} onChange={(event) => setModelDraft({ ...modelDraft, provider: event.target.value })} placeholder="openai" /></div>
                <div className="ed-field"><label htmlFor="ed-admin-model-id">模型标识</label><input id="ed-admin-model-id" value={modelDraft.model} onChange={(event) => setModelDraft({ ...modelDraft, model: event.target.value })} placeholder="gpt-4.1" /></div>
                <div className="ed-field"><label htmlFor="ed-admin-model-endpoint">Endpoint（选填）</label><input id="ed-admin-model-endpoint" value={modelDraft.endpoint} onChange={(event) => setModelDraft({ ...modelDraft, endpoint: event.target.value })} placeholder="https://api.example.com" /></div>
              </div>
              <div className="ed-field">
                <label>分发给成员（不选择表示全员可用）</label>
                <div className="ed-check-list">
                  {remoteMembers.map((member) => (
                    <label key={member.id} className="ed-check-item">
                      <input
                        type="checkbox"
                        checked={modelDraft.assignedUserIds.includes(member.id)}
                        onChange={(event) => setModelDraft((current) => ({ ...current, assignedUserIds: event.target.checked ? [...current.assignedUserIds, member.id] : current.assignedUserIds.filter((id) => id !== member.id) }))}
                      />
                      <span>{member.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <button type="button" className="ed-btn ed-btn-primary ed-btn-sm" disabled={remoteBusy} onClick={() => void handleSaveRemoteModel()}>保存并分发模型</button>
              {remoteModels.length > 0 && <div className="ed-inline-empty">已分发 {remoteModels.length} 个模型：{remoteModels.map((model) => model.name).join('、')}</div>}
            </div>
          )}

          {isRemoteConnected && remote.role !== 'admin' && remoteModels.length > 0 && (
            <div className="ed-surface">
              <div className="ed-panel-head"><div><h3 className="ed-h3">管理员分发的模型</h3><p className="ed-sub">以下模型由团队管理员分发。模型密钥仍由桌面端本机配置管理。</p></div></div>
              <div className="ed-model-list">
                {remoteModels.map((model) => (
                  <div key={model.id} className="ed-model-row">
                    <div className="ed-model-info"><span className="ed-model-name">{model.name}</span><span className="ed-model-meta">{model.provider} · {model.model}</span></div>
                    <span className="ed-shared-tag">已分发</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {enabledProviders.length === 0 ? (
            <div className="ed-surface ed-empty">
              <FiCpu size={22} className="ed-empty-icon" />
              <p className="ed-empty-title">还没有已启用的模型提供商</p>
              <p className="ed-empty-desc">在模型设置中启用提供商并填写密钥后，可在这里统一管理共享范围。</p>
              <button type="button" className="ed-btn ed-btn-primary" onClick={toggleSettings}>打开模型设置</button>
            </div>
          ) : enabledProviders.map((provider) => {
            const list = (modelsByProvider.get(provider.id) || []).filter((m) => m.supportsText !== false);
            return (
              <div key={provider.id} className="ed-surface">
                <div className="ed-panel-head ed-provider-head">
                  <div>
                    <h3 className="ed-h3">{provider.name}</h3>
                    <span className="ed-sub">{provider.type}{provider.baseUrl ? ` · ${provider.baseUrl}` : ''}</span>
                  </div>
                  {hasElectron && (
                    <button type="button" className="ed-btn ed-btn-ghost" disabled={busyProvider === provider.id} onClick={() => void handleLoadProviderModels(provider.id)}>
                      <FiRefreshCw size={13} className={busyProvider === provider.id ? 'ed-spin' : ''} />
                      {list.length ? '刷新模型' : '加载模型'}
                    </button>
                  )}
                </div>
                {list.length === 0 ? (
                  <div className="ed-inline-empty">尚未加载模型列表{hasElectron ? '，点击右上角「加载模型」获取。' : '。'}</div>
                ) : (
                  <div className="ed-model-list">
                    {list.map((model) => {
                      const key = `${provider.id}/${model.id}`;
                      const shared = !!state.sharedModels[key];
                      const isCurrent = selectedModelId === model.id && selectedProviderId === provider.id;
                      return (
                        <div key={key} className="ed-model-row">
                          <div className="ed-model-info">
                            <span className="ed-model-name">{model.name || model.id}</span>
                            <span className="ed-model-meta">
                              {formatContext(model.contextWindow)}
                              {shared && <span className="ed-shared-tag">团队共享</span>}
                            </span>
                          </div>
                          <div className="ed-model-actions">
                            {isCurrent ? <span className="ed-current-badge">当前使用</span> : (
                              <button type="button" className="ed-btn ed-btn-ghost" onClick={() => { selectModel(model.id, provider.id); notify(`已切换到 ${model.name || model.id}`); }}>切换</button>
                            )}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={shared}
                              aria-label={`${model.name || model.id} 团队共享`}
                              className={`ed-switch${shared ? ' on' : ''}`}
                              onClick={() => setState((current) => toggleSharedModel(current, key))}
                            >
                              <span />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {tab === 'team' && (
        <section aria-label="团队与账号" className="ed-two-col ed-team-grid">
          <div className="ed-surface ed-account-box">
            <div className="ed-panel-head"><h3 className="ed-h3">我的账号</h3></div>
            <div className="ed-account-body">
              <div className="ed-profile-summary">
                <Avatar name={profileDraft.name || selfName} color={memberColor(selfName, state.members)} />
                <div>
                  <div className="ed-label-strong">{profileDraft.name || selfName}</div>
                  <div className="ed-sub">{profileDraft.role}</div>
                </div>
              </div>
              <div className="ed-field">
                <label htmlFor="ed-profile-name">显示姓名</label>
                <input id="ed-profile-name" value={profileDraft.name} onChange={(e) => setProfileDraft({ ...profileDraft, name: e.target.value })} />
              </div>
              <div className="ed-field">
                <label htmlFor="ed-profile-email">邮箱（选填）</label>
                <input id="ed-profile-email" type="email" placeholder="name@company.com" value={profileDraft.email} onChange={(e) => setProfileDraft({ ...profileDraft, email: e.target.value })} />
              </div>
              <div className="ed-field">
                <label htmlFor="ed-profile-role">团队角色</label>
                <select id="ed-profile-role" value={profileDraft.role} onChange={(e) => setProfileDraft({ ...profileDraft, role: e.target.value })}>
                  <option value="工作区管理员">工作区管理员</option>
                  <option value="项目负责人">项目负责人</option>
                  <option value="开发成员">开发成员</option>
                  <option value="设计成员">设计成员</option>
                </select>
              </div>
              <div className="ed-editor-actions">
                <button type="button" className="ed-btn ed-btn-primary" disabled={!profileDraft.name.trim()} onClick={() => { setState((current) => saveProfile(current, profileDraft)); notify('账号资料已保存'); }}>保存资料</button>
              </div>
            </div>
          </div>

          <div className="ed-surface">
            <div className="ed-panel-head"><h3 className="ed-h3">团队成员</h3><span className="ed-tab-count">{state.members.length}</span></div>
            <form
              className="ed-member-add"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newMember.name.trim()) return;
                setState((current) => addMember(current, newMember.name, newMember.role));
                setNewMember({ name: '', role: '' });
                notify('已添加团队成员');
              }}
            >
              <input aria-label="新成员姓名" placeholder="姓名" value={newMember.name} onChange={(e) => setNewMember({ ...newMember, name: e.target.value })} />
              <input aria-label="新成员职能" placeholder="职能" value={newMember.role} onChange={(e) => setNewMember({ ...newMember, role: e.target.value })} />
              <button type="submit" className="ed-btn ed-btn-secondary" disabled={!newMember.name.trim()}><FiPlus size={14} />添加</button>
            </form>
            <ul className="ed-member-list">
              {state.members.map((member) => {
                const count = state.tasks.filter((t) => t.assignee === member.name).length;
                const isSelf = member.name === selfName;
                return (
                  <li key={member.id} className="ed-member-item">
                    <Avatar name={member.name} color={member.color} />
                    <div className="ed-member-info">
                      <div className="ed-label-strong">{member.name}{isSelf ? '（我）' : ''}</div>
                      <div className="ed-sub">{member.role} · {count} 项任务</div>
                    </div>
                    {!isSelf && <button type="button" className="ed-icon-btn danger" aria-label={`移除成员 ${member.name}`} onClick={() => setState((current) => removeMember(current, member.id))}><FiTrash2 size={14} /></button>}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
