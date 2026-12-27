import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  FiCloud,
  FiRefreshCw,
} from 'react-icons/fi';
import {
  ArrowRight as LucideArrowRight,
  CheckCircle2 as LucideCheckCircle2,
  ChevronDown as LucideChevronDown,
  ChevronRight as LucideChevronRight,
  Grid2x2,
  LayoutGrid,
  List,
  Play as LucidePlay,
  Plus as LucidePlus,
  RefreshCw as LucideRefreshCw,
  Search as LucideSearch,
  ShieldCheck as LucideShieldCheck,
  Star as LucideStar,
  Settings2,
  UserPlus as LucideUserPlus,
  Workflow as LucideWorkflow,
  X as LucideX,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { useChatStore, useModelStore, useProviderStore, useSkillsStore, useUIStore, useWorkspaceStore } from '../../stores';
import {
  NEXT_STATUS,
  STATUS_LABEL,
  addTask,
  appendLocalGroupMessage,
  appendTaskNote,
  applyRemoteSync,
  buildLocalWorkspace,
  canEditTaskContent,
  computeSyncDiff,
  createLocalGroup,
  decideTaskReview,
  isTaskReviewer,
  mergeIncomingGroupMessages,
  pullFromCloud,
  removeGroupResource,
  removeLocalGroupMember,
  setLocalGroupMemberRole,
  setTaskStatus,
  setTaskWorkflow,
  submitTaskForReview,
  toggleSharedModel,
  updateLocalGroup,
  updateTask,
  upsertGroupModel,
  upsertGroupSkill,
  type CloudWorkspace,
  type EnterpriseTask,
  type GroupJoinRequest,
  type GroupMessage,
  type GroupResourceRef,
  type GroupSharedModel,
  type GroupSharedSkill,
  type TaskPriority,
  type TaskStatus,
} from './enterpriseStore';
import {
  pullRemoteBoard,
  inviteRemoteWorkspace,
  assignRemoteTask,
  claimRemoteTask,
  addRemoteTaskNote,
  listRemoteGroupMessages,
  sendRemoteGroupMessage,
  listRemoteGroupModels,
  saveRemoteGroupModel,
  removeRemoteGroupModel,
  listRemoteGroupSkills,
  saveRemoteGroupSkill,
  removeRemoteGroupSkill,
  updateRemoteGroup,
  removeRemoteGroupMember,
  listRemoteGroupJoinRequests,
  reviewRemoteGroupJoinRequest,
  createRemoteGroupJoinQr,
  type RemoteJoinQrInvite,
} from './remoteSync';
import { OPEN_GROUP_EVENT, setActiveGroupId, useEnterpriseSession, type EnterpriseGroupTab } from './useEnterpriseSession';
import { loadConnectorSettings } from './enterpriseConnectors';
import {
  describeTaskWorkflowFlow,
  runTaskAutoWorkflow,
  buildTaskCompletionMarkdown,
  type TaskRunProgress,
  type TaskRunStage,
} from './taskAutoRun';
import { selectConversationError } from '../../stores/chat.store';
import { openAccountSettingsTab } from './AccountSettingsPanel';
import GroupChatPanel from './GroupChatPanel';
import GroupOverviewPanel from './GroupOverviewPanel';
import GroupResourcesPanel from './GroupResourcesPanel';
import GroupSettingsDrawer from './GroupSettingsDrawer';
import TaskEditorDrawer, { type TaskEditorValues } from './TaskEditorDrawer';
import { GroupAvatar, MemberAvatar } from './groupUi';
import { canDisplayTaskReview, canManageGroup, canSkipReviewForTask, canManageTaskWorkspace, isGroupOwner, isTaskAssignedToSelf } from './teamPermissions';

type DashboardTab = 'overview' | 'chat' | 'tasks' | 'models' | 'skills';
const STATUS_SEQUENCE: TaskStatus[] = ['todo', 'doing', 'review', 'done'];
type TaskFilter = 'all' | 'mine' | 'toReview' | 'todo' | 'doing' | 'review' | 'done';
type TaskView = 'list' | 'board';

function formatContext(windowSize: number): string {
  if (!windowSize || windowSize <= 0) return '';
  return windowSize >= 1_000_000
    ? `${(windowSize / 1_000_000).toFixed(windowSize % 1_000_000 === 0 ? 0 : 1)}M 上下文`
    : `${Math.round(windowSize / 1000)}K 上下文`;
}

export default function EnterpriseDashboard() {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const getSelectedModel = useModelStore((s) => s.getSelectedModel);
  const selectModel = useModelStore((s) => s.selectModel);
  const modelsByProvider = useModelStore((s) => s.models);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const selectedProviderId = useModelStore((s) => s.selectedProviderId);
  const fetchModels = useModelStore((s) => s.fetchModels);
  const providers = useProviderStore((s) => s.providers);
  const fetchProviders = useProviderStore((s) => s.fetchProviders);
  const openSettings = useUIStore((s) => s.openSettings);
  const installedSkills = useSkillsStore((s) => s.installed);
  const saveCustomSkill = useSkillsStore((s) => s.saveCustom);

  const {
    state, setState, stateRef,
    remote, remoteRef,
    remoteBusy, setRemoteBusy,
    cloudProbeState, setCloudProbeState,
    remoteRevisionRef,
    runRemoteSync,
  } = useEnterpriseSession();

  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const [tab, setTab] = useState<DashboardTab>('tasks');
  const [taskView, setTaskView] = useState<TaskView>('board');
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverStatus, setDragOverStatus] = useState<TaskStatus | null>(null);
  // Keep the active drag in a ref as well as state. Native drag events can be
  // delivered before React has committed the state update, especially after a
  // quick drag from a card into an empty column.
  const draggingTaskRef = useRef<string | null>(null);
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | TaskPriority>('all');
  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [selectedGroupId, setSelectedGroupId] = useState<string>('all');
  const [groupDrawerOpen, setGroupDrawerOpen] = useState(false);
  const [groupJoinRequests, setGroupJoinRequests] = useState<Record<string, GroupJoinRequest[]>>({});
  const [groupJoinRequestsBusy, setGroupJoinRequestsBusy] = useState(false);
  const [groupJoinQr, setGroupJoinQr] = useState<Record<string, RemoteJoinQrInvite>>({});
  const [groupJoinQrBusy, setGroupJoinQrBusy] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
  const [groupReadAt, setGroupReadAt] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem('conecode.enterprise.groupReadAt');
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [pinnedGroupIds, setPinnedGroupIds] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem('conecode.enterprise.pinnedGroups');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
    } catch {
      return [];
    }
  });
  const [newGroup, setNewGroup] = useState({ name: '', announcement: '' });
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupResourcesBusy, setGroupResourcesBusy] = useState(false);
  const [attachment, setAttachment] = useState<GroupResourceRef | null>(null);
  const [editorInitialStatus, setEditorInitialStatus] = useState<TaskStatus>('todo');
  const [editorWorkspaceId, setEditorWorkspaceId] = useState('');
  const [query, setQuery] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const statusSyncTimerRef = useRef<number | null>(null);

  const notify = useCallback((message: string, isError = false) => {
    setNotice(message);
    setNoticeIsError(isError);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 3600);
  }, []);

  const enabledProviders = useMemo(() => providers.filter((p) => p.enabled), [providers]);
  const hasElectron = typeof window !== 'undefined' && !!window.electronAPI;
  const isRemoteConnected = !!remote.token;

  useEffect(() => {
    if (hasElectron) void fetchProviders();
  }, [hasElectron, fetchProviders]);

  const selfName = state.profile.name;
  const workspaceLabel = rootPath ? rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath : '本地工作区';
  const taskViewer = useMemo(() => ({
    userId: remote.userId,
    selfName,
    platformRole: remote.role,
    isRemoteConnected,
  }), [remote.userId, selfName, remote.role, isRemoteConnected]);

  const localWorkspace = useMemo(() => (rootPath ? buildLocalWorkspace(rootPath, selfName) : null), [rootPath, selfName]);
  const remoteMembers = useMemo(() => {
    const members = new Map<string, { id: string; name: string; email?: string }>();
    for (const workspace of state.cloudWorkspaces) {
      for (const member of workspace.members || []) members.set(member.id, member);
    }
    if (remote.userId && remote.email) members.set(remote.userId, { id: remote.userId, name: remote.userName || remote.email, email: remote.email });
    return [...members.values()];
  }, [remote.email, remote.userId, remote.userName, state.cloudWorkspaces]);

  const scheduleRemoteStatusSync = useCallback(() => {
    if (!remoteRef.current.token) return;
    if (statusSyncTimerRef.current) window.clearTimeout(statusSyncTimerRef.current);
    statusSyncTimerRef.current = window.setTimeout(() => {
      statusSyncTimerRef.current = null;
      void runRemoteSync('both', undefined, { silent: true }).then((ok) => { if (ok) setCloudProbeState('reachable'); });
    }, 180);
  }, [runRemoteSync]);

  const changeTaskStatus = useCallback((taskId: string, status: TaskStatus) => {
    setState((current) => setTaskStatus(current, taskId, status));
    scheduleRemoteStatusSync();
  }, [scheduleRemoteStatusSync, setState]);

  const reviewerIdentity = useMemo(
    () => ({ id: remote.userId || 'local-self', name: remote.userName || selfName, role: remote.role }),
    [remote.userId, remote.userName, remote.role, selfName],
  );

  const workspaceOfTask = useCallback(
    (task: Pick<EnterpriseTask, 'workspaceId'>) => task.workspaceId
      ? state.cloudWorkspaces.find((ws) => ws.id === task.workspaceId)
      : undefined,
    [state.cloudWorkspaces],
  );

  const isReviewerForTask = useCallback(
    (task: EnterpriseTask) => isTaskReviewer(task, workspaceOfTask(task), reviewerIdentity),
    [workspaceOfTask, reviewerIdentity],
  );

  const pushTaskGroupMessage = useCallback(async (task: EnterpriseTask, body: string, options?: { encryptedOnly?: boolean }) => {
    const ws = task.workspaceId ? stateRef.current.cloudWorkspaces.find((item) => item.id === task.workspaceId) : undefined;
    if (!ws || ws.isPersonal) return;
    const now = Date.now();
    const localId = `msg-task-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const safeBody = body.length > 3900 ? `${body.slice(0, 3890)}\n\n…（摘要过长，已截断）` : body;
    const willSendRemote = !!remoteRef.current.token && (!options?.encryptedOnly || remoteRef.current.encryption === 'e2e');
    const localMessage: GroupMessage = {
      id: localId,
      workspaceId: ws.id,
      senderId: reviewerIdentity.id || 'local-self',
      senderName: reviewerIdentity.name,
      body: safeBody,
      kind: 'task',
      taskId: task.id,
      createdAt: now,
      ...(willSendRemote ? { pending: true } : {}),
    };
    setState((current) => appendLocalGroupMessage(current, localMessage));
    if (!willSendRemote) return;
    try {
      const sent = await sendRemoteGroupMessage(remoteRef.current, { workspaceId: ws.id, body: safeBody, kind: 'task', taskId: task.id });
      setState((current) => {
        const remaining = (current.groupMessages[ws.id] || []).filter((message) => message.id !== localId);
        return {
          ...current,
          groupMessages: {
            ...current.groupMessages,
            [ws.id]: [...remaining, sent].sort((a, b) => a.createdAt - b.createdAt),
          },
        };
      });
    } catch {
      setState((current) => ({
        ...current,
        groupMessages: {
          ...current.groupMessages,
          [ws.id]: (current.groupMessages[ws.id] || []).map((message) => message.id === localId ? { ...message, pending: false } : message),
        },
      }));
    }
  }, [setState, stateRef, reviewerIdentity.id, reviewerIdentity.name]);

  const pushReviewGroupMessage = useCallback((task: EnterpriseTask, body: string) => {
    void pushTaskGroupMessage(task, body);
  }, [pushTaskGroupMessage]);

  const handleSubmitTaskReview = useCallback((taskId: string) => {
    const current = stateRef.current;
    const target = current.tasks.find((task) => task.id === taskId);
    if (!target) return;
    const next = submitTaskForReview(current, taskId, { name: reviewerIdentity.name });
    if (next === current) {
      notify('只有「待开始」或「进行中」的任务可以提交审核', true);
      return;
    }
    setState(next);
    notify('已提交审核，等待组织者或管理员审核');
    pushReviewGroupMessage(target, `📋 ${reviewerIdentity.name} 提交了任务「${target.title}」等待审核`);
    scheduleRemoteStatusSync();
  }, [stateRef, setState, reviewerIdentity.name, notify, pushReviewGroupMessage, scheduleRemoteStatusSync]);

  const handleReviewDecision = useCallback((taskId: string, approved: boolean, note: string) => {
    const current = stateRef.current;
    const target = current.tasks.find((task) => task.id === taskId);
    if (!target) return;
    const ws = target.workspaceId ? current.cloudWorkspaces.find((item) => item.id === target.workspaceId) : undefined;
    const next = decideTaskReview(current, taskId, { approved, note }, reviewerIdentity, ws);
    if (next === current) {
      notify(approved ? '任务已处理，或你没有该任务的审核权限' : '请填写退回原因，或确认你有该任务的审核权限', true);
      return;
    }
    setState(next);
    const trimmedNote = note.trim();
    notify(approved ? '已通过审核，任务标记为已完成' : '已退回修改并通知负责人');
    pushReviewGroupMessage(
      target,
      approved
        ? `✅ ${reviewerIdentity.name} 审核通过了任务「${target.title}」${trimmedNote ? `：${trimmedNote}` : ''}`
        : `↩️ ${reviewerIdentity.name} 退回了任务「${target.title}」：${trimmedNote || '请修改后重新提交'}`,
    );
    scheduleRemoteStatusSync();
    setEditorOpen(false);
    setEditingId(null);
  }, [stateRef, setState, reviewerIdentity, notify, pushReviewGroupMessage, scheduleRemoteStatusSync]);

  // User-initiated status change: members cannot mark group tasks done directly — they submit for review.
  const requestTaskStatus = useCallback((taskId: string, targetStatus: TaskStatus) => {
    const task = stateRef.current.tasks.find((item) => item.id === taskId);
    if (!task || task.status === targetStatus) return;
    if (targetStatus === 'review' && (task.status === 'todo' || task.status === 'doing')) {
      handleSubmitTaskReview(taskId);
      return;
    }
    const reviewer = isReviewerForTask(task);
    if (targetStatus === 'done' && !reviewer) {
      if (task.status === 'review') {
        notify('任务正在审核中，需组织者或管理员审核通过', true);
        return;
      }
      handleSubmitTaskReview(taskId);
      return;
    }
    if ((task.status === 'review' || task.status === 'done') && !reviewer) {
      notify(task.status === 'review' ? '审核中的任务需由组织者或管理员处理' : '已审核完成的任务仅组织者或管理员可重新打开', true);
      return;
    }
    if (targetStatus === 'done' && reviewer) {
      handleReviewDecision(taskId, true, '');
      return;
    }
    changeTaskStatus(taskId, targetStatus);
  }, [stateRef, isReviewerForTask, notify, handleSubmitTaskReview, handleReviewDecision, changeTaskStatus]);

  const startTaskDrag = useCallback((event: DragEvent<HTMLDivElement>, taskId: string) => {
    draggingTaskRef.current = taskId;
    setDraggingTaskId(taskId);
    setDragOverStatus(null);
    // Chromium/Electron can drop custom MIME types during a native drag. Keep
    // a plain-text copy as a portable fallback while retaining the namespaced
    // type for same-window drops.
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.clearData();
    event.dataTransfer.setData('text/plain', taskId);
    event.dataTransfer.setData('text/task-id', taskId);
  }, []);

  const finishTaskDrag = useCallback(() => {
    draggingTaskRef.current = null;
    setDraggingTaskId(null);
    setDragOverStatus(null);
  }, []);

  // Auto-pull interval (15s) hits remote /api/sync when connected, local snapshot otherwise.
  useEffect(() => {
    if (!state.autoPull) return;
    const timer = window.setInterval(() => {
      if (remoteRef.current.token) {
        if (tab === 'tasks' && taskView === 'board') return;
        void runRemoteSync('pull', undefined, { silent: true }).then((ok) => { if (ok) setCloudProbeState('reachable'); });
      } else {
        setState((current) => (computeSyncDiff(current).toPull > 0 ? pullFromCloud(current, Date.now()).state : current));
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [state.autoPull, tab, taskView, runRemoteSync]);

  // Keep the board live while it is visible. The server returns the revision so unchanged polls stay cheap.
  useEffect(() => {
    if (!isRemoteConnected || tab !== 'tasks' || taskView !== 'board') return;
    let active = true;
    const poll = async () => {
      try {
        const payload = await pullRemoteBoard(remoteRef.current, remoteRevisionRef.current);
        if (!active) return;
        const nextRevision = payload.revision || remoteRevisionRef.current;
        const changed = payload.board?.changed !== false && nextRevision !== remoteRevisionRef.current;
        remoteRevisionRef.current = nextRevision;
        if (changed) setState((current) => applyRemoteSync(current, payload, Date.now(), { silent: true }));
        setCloudProbeState('reachable');
      } catch {
        if (active) setCloudProbeState('offline');
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 3_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isRemoteConnected, tab, taskView]);

  const handleAddTaskNote = async (task: EnterpriseTask) => {
    const note = (noteDrafts[task.id] || '').trim();
    if (!note) {
      notify('请填写备注内容', true);
      return;
    }
    if (remote.token) {
      setRemoteBusy(true);
      try {
        await addRemoteTaskNote(remote, task.id, note);
        setNoteDrafts((current) => ({ ...current, [task.id]: '' }));
        await runRemoteSync('pull', undefined, { silent: true });
        notify('备注已同步给团队');
      } catch (error) {
        notify(error instanceof Error ? error.message : '备注保存失败', true);
      } finally { setRemoteBusy(false); }
      return;
    }
    setState((current) => updateTask(current, task.id, { note }));
    setNoteDrafts((current) => ({ ...current, [task.id]: '' }));
    notify('备注已保存');
  };

  const myPendingReviewCount = useMemo(
    () => state.tasks.filter((task) => {
      if (task.status !== 'review' || !isReviewerForTask(task)) return false;
      if (workspaceFilter !== 'all' && task.workspaceId !== workspaceFilter) return false;
      return canDisplayTaskReview(task, workspaceOfTask(task), taskViewer);
    }).length,
    [state.tasks, isReviewerForTask, workspaceFilter, workspaceOfTask, taskViewer],
  );

  // Scope filters (workspace, assignee, priority, search) apply to both the board and the status summary cards;
  // the status filter itself only narrows the board so clicking a status card never zeroes out the others.
  const scopedTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const localWsId = localWorkspace?.id;
    return state.tasks.filter((task) => {
      if (workspaceFilter !== 'all') {
        const matchesWs = task.workspaceId === workspaceFilter || (localWsId === workspaceFilter && !task.workspaceId);
        if (!matchesWs) return false;
      }
      if (filter === 'mine' && task.assignee !== selfName) return false;
      if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false;
      if (q && !`${task.title} ${task.prompt} ${task.assignee} ${task.functionName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [state.tasks, filter, priorityFilter, workspaceFilter, query, selfName, localWorkspace]);

  const filteredTasks = useMemo(() => scopedTasks.filter((task) => {
    if (filter === 'toReview') return task.status === 'review' && isReviewerForTask(task);
    if (filter !== 'all' && filter !== 'mine') return task.status === filter;
    return true;
  }), [scopedTasks, filter, isReviewerForTask]);

  const functionSuggestions = useMemo(() => {
    const names = new Set(['产品研发', '前端工程', '平台工程', '代码质量', '产品设计']);
    state.tasks.forEach((task) => names.add(task.functionName));
    return [...names];
  }, [state.tasks]);

  const openCreateEditor = (status: TaskStatus = 'todo', workspaceId?: string) => {
    setEditingId(null);
    setEditorInitialStatus(status);
    setEditorWorkspaceId(workspaceId ?? (selectedGroupId !== 'all' ? selectedGroupId : workspaceFilter !== 'all' ? workspaceFilter : localWorkspace?.id || ''));
    setEditorOpen(true);
  };

  const openEditEditor = (task: EnterpriseTask) => {
    setEditingId(task.id);
    setEditorOpen(true);
  };

  const handleSaveTask = (values: TaskEditorValues, taskId: string | null) => {
    const targetWsId = values.workspaceId || editorWorkspaceId || '';
    const matchedMember = (state.cloudWorkspaces.find((ws) => ws.id === targetWsId)?.members || remoteMembers).find((member) => member.name === values.assignee);
    const enrichedValues = matchedMember ? { ...values, assigneeId: matchedMember.id } : values;
    if (taskId) {
      const current = stateRef.current;
      const target = current.tasks.find((task) => task.id === taskId);
      if (!target) return;
      const ws = workspaceOfTask(target);
      if (!canEditTaskContent(target, ws, reviewerIdentity)) {
        notify('该任务正在审核或已审核完成，仅组织者/管理员可二次编辑', true);
        return;
      }
      const reviewer = isReviewerForTask(target);
      const effectiveStatus: TaskStatus = values.status === 'done' && !reviewer
        ? (target.status === 'review' ? 'review' : 'review')
        : values.status;
      setState((currentState) => {
        let next = updateTask(currentState, taskId, { ...enrichedValues, status: target.status });
        if (effectiveStatus !== target.status) {
          if (effectiveStatus === 'review' && (target.status === 'todo' || target.status === 'doing')) {
            next = submitTaskForReview(next, taskId, { name: reviewerIdentity.name });
          } else if (effectiveStatus === 'done') {
            next = decideTaskReview(next, taskId, { approved: true, note: target.reviewNote || '' }, reviewerIdentity, ws);
          } else {
            next = setTaskStatus(next, taskId, effectiveStatus);
          }
        }
        return next;
      });
      if (values.status === 'done' && !reviewer) {
        notify('已保存并提交审核，待组织者或管理员审核通过后完成');
        pushReviewGroupMessage(target, `📋 ${reviewerIdentity.name} 提交了任务「${target.title}」等待审核`);
      } else {
        notify(target.status === 'review' || target.status === 'done' ? '二次编辑已保存' : '任务已更新');
        if (target.status === 'done' && values.assignee !== target.assignee) {
          pushReviewGroupMessage(target, `✏️ ${reviewerIdentity.name} 二次编辑了「${target.title}」，负责人调整为 ${values.assignee}`);
        }
      }
      setEditorOpen(false);
      setEditingId(null);
      if (remoteRef.current.token) void runRemoteSync('both', undefined, { silent: true });
      return;
    }
    setState((current) => addTask(current, enrichedValues));
    setEditorOpen(false);
    setEditingId(null);
    if (remoteRef.current.token) void runRemoteSync('both', undefined, { silent: true });
    notify('任务已加入群看板');
  };

  const RUNNING_STAGES: TaskRunStage[] = ['pull', 'folder', 'running', 'commit'];
  const STAGE_LABEL: Record<TaskRunStage, string> = {
    pull: '1 拉取', folder: '2 建目录', running: '3 AI 执行', commit: '4 自动提交', done: '已完成', error: '异常',
  };
  const [activeRuns, setActiveRuns] = useState<Record<string, TaskRunProgress>>({});
  const runningTaskIdsRef = useRef<Set<string>>(new Set());
  const workflow = state.taskWorkflow;
  const visibleRuns = useMemo(
    () => Object.values(activeRuns).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4),
    [activeRuns],
  );
  const isTaskRunning = (taskId: string) => {
    const run = activeRuns[taskId];
    return !!run && RUNNING_STAGES.includes(run.stage);
  };

  const executeTask = async (task: EnterpriseTask) => {
    if (runningTaskIdsRef.current.has(task.id)) {
      notify('该任务正在自动流水线中执行，请勿重复启动', true);
      return;
    }
    const model = getSelectedModel();
    if (!model) {
      notify('请先选择一个模型再执行任务', true);
      openSettings('providers');
      return;
    }
    runningTaskIdsRef.current.add(task.id);
    const connector = loadConnectorSettings().github;
    const gitApi = hasElectron ? window.electronAPI?.git ?? null : null;
    const fsApi = hasElectron ? window.electronAPI?.fs ?? null : null;
    try {
      await runTaskAutoWorkflow(task, stateRef.current.taskWorkflow, {
        rootPath: useWorkspaceStore.getState().rootPath,
        git: gitApi ? {
          info: (cwd) => gitApi.info(cwd),
          localBranches: (cwd) => gitApi.localBranches(cwd),
          pullProject: (opts) => gitApi.pullProject(opts),
          commitLocal: (opts) => gitApi.commitLocal(opts),
          pushProject: (opts) => gitApi.pushProject(opts),
        } : null,
        fs: fsApi ? {
          createDir: (dir) => fsApi.createDir(dir),
          writeFile: (file, content) => fsApi.writeFile(file, content),
        } : null,
        remoteConnected: !!remoteRef.current.token,
        githubRepo: connector.repo.trim() || undefined,
        githubBranch: connector.branch.trim() || undefined,
        pullRemoteBoard: () => runRemoteSync('pull', undefined, { silent: true }),
        pushRemoteBoard: () => runRemoteSync('both', undefined, { silent: true }),
        refreshFiles: () => useWorkspaceStore.getState().refreshFiles(),
        ...(workflow.autoReview && canManageTaskWorkspace(task, stateRef.current.cloudWorkspaces, { userId: remoteRef.current.userId, selfName: stateRef.current.profile.name, platformRole: remoteRef.current.role, isRemoteConnected: !!remoteRef.current.token }) && isTaskAssignedToSelf(task, remoteRef.current.userId, stateRef.current.profile.name)
          ? { completionStatus: 'done' as const }
          : {}),
        getModel: () => {
          const current = getSelectedModel();
          return current ? { providerId: current.providerId, id: current.id } : null;
        },
        newConversation: (providerId, modelId, folderPath) => useChatStore.getState().newConversation(providerId, modelId, folderPath),
        sendMessage: (content, providerId, modelId) => useChatStore.getState().sendMessage(content, providerId, modelId),
        getConversationError: (convId) => selectConversationError(useChatStore.getState(), convId),
      }, {
        onProgress: (progress) => setActiveRuns((current) => ({ ...current, [task.id]: progress })),
        onStatusChange: (taskId, status) => changeTaskStatus(taskId, status),
        onAppendNote: (taskId, body) => setState((current) => appendTaskNote(current, taskId, body)),
        onCompletion: async ({ taskId, progress, status, outcome }) => {
          const currentTask = stateRef.current.tasks.find((item) => item.id === taskId) || task;
          let conversation: Array<{ role: 'user' | 'assistant'; content: string }> = [];
          if (progress.conversationId) {
            try {
              const messages = await (window as any).electronAPI?.message?.list?.(progress.conversationId);
              if (Array.isArray(messages)) {
                conversation = messages
                  .filter((message: any) => (message?.role === 'user' || message?.role === 'assistant') && !message?.isToolResult && !message?.isLocalNotice && typeof message?.content === 'string')
                  .map((message: any) => ({ role: message.role, content: message.content }));
              }
            } catch {
              // The progress-only handoff remains useful when the transcript is unavailable.
            }
          }
          const markdown = buildTaskCompletionMarkdown({ task: currentTask, progress, status, outcome, conversation, now: Date.now() });
          if (progress.folderPath) {
            try {
              await (window as any).electronAPI?.fs?.writeFile?.(`${progress.folderPath.replace(/[\\/]$/, '')}/TASK-COMPLETION.md`, markdown);
            } catch {
              // The task thread and group message remain the durable handoff.
            }
          }
          setState((current) => appendTaskNote(current, taskId, markdown));
          const encryptedRemote = remoteRef.current.token && remoteRef.current.encryption === 'e2e';
          if (encryptedRemote) {
            try {
              const syncedTask = await addRemoteTaskNote(remoteRef.current, taskId, markdown);
              setState((current) => ({
                ...current,
                tasks: current.tasks.map((item) => item.id === taskId ? { ...item, ...syncedTask } : item),
              }));
            } catch {
              // The local handoff remains available if encrypted sync is offline.
            }
          } else if (remoteRef.current.token) {
            notify('已生成本地 Markdown 摘要。连接未启用端到端加密，摘要不会上传到服务器', true);
          }
          await pushTaskGroupMessage(currentTask, markdown, { encryptedOnly: true });
        },
      });
    } finally {
      runningTaskIdsRef.current.delete(task.id);
    }
  };

  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const updateWorkflow = (patch: Parameters<typeof setTaskWorkflow>[1]) => {
    setState((current) => setTaskWorkflow(current, patch));
  };
  const runStageIndex: Record<TaskRunStage, number> = { pull: 0, folder: 1, running: 2, commit: 3, done: 4, error: -1 };

  const handleLoadProviderModels = async (providerId: string) => {
    setBusyProvider(providerId);
    try {
      const ok = await fetchModels(providerId);
      if (!ok) notify('模型列表加载失败，请检查密钥或网络', true);
    } finally {
      setBusyProvider(null);
    }
  };

  const groups = useMemo(
    () => state.cloudWorkspaces.filter((ws) => !ws.isPersonal && !state.deletedWorkspaceIds[ws.id] && (!ws.rootPath || ws.deviceLabel === '组织群聊')),
    [state.cloudWorkspaces, state.deletedWorkspaceIds],
  );
  const activeGroup = useMemo(() => groups.find((group) => group.id === selectedGroupId) || null, [groups, selectedGroupId]);
  const autoSelectedGroupRef = useRef(false);
  useEffect(() => {
    const openTarget = (groupId: string, targetTab: EnterpriseGroupTab) => {
      setSelectedGroupId(groupId);
      setWorkspaceFilter(groupId === 'all' ? 'all' : groupId);
      setTab(groupId === 'all' ? 'tasks' : targetTab);
    };
    const clearPending = () => { try { window.localStorage.removeItem('conecode.enterprise.pendingGroup'); } catch {} };
    try {
      const raw = window.localStorage.getItem('conecode.enterprise.pendingGroup');
      if (raw) {
        clearPending();
        const parsed = JSON.parse(raw);
        if (parsed?.groupId) {
          autoSelectedGroupRef.current = true;
          const targetTab = parsed.targetTab === 'tasks' || parsed.targetTab === 'models' || parsed.targetTab === 'skills'
            ? parsed.targetTab
            : 'chat';
          openTarget(String(parsed.groupId), targetTab);
        }
      }
    } catch {}
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ groupId: string; targetTab: EnterpriseGroupTab }>).detail;
      if (!detail?.groupId) return;
      autoSelectedGroupRef.current = true;
      clearPending();
      const targetTab = detail.targetTab === 'tasks' || detail.targetTab === 'models' || detail.targetTab === 'skills'
        ? detail.targetTab
        : 'chat';
      openTarget(detail.groupId, targetTab);
    };
    window.addEventListener(OPEN_GROUP_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_GROUP_EVENT, onOpen);
  }, []);
  useEffect(() => {
    if (autoSelectedGroupRef.current || !groups.length) return;
    autoSelectedGroupRef.current = true;
    setSelectedGroupId(groups[0].id);
    setWorkspaceFilter(groups[0].id);
  }, [groups]);

  // Keep the composer model selector scoped to the group currently shown in
  // the dashboard. The selection is intentionally persisted so switching back
  // to Chat keeps the same group boundary until another group is chosen.
  useEffect(() => {
    if (selectedGroupId !== 'all' && groups.some((group) => group.id === selectedGroupId)) {
      setActiveGroupId(selectedGroupId);
    } else if (selectedGroupId === 'all' || !groups.length || !groups.some((group) => group.id === selectedGroupId)) {
      setActiveGroupId(null);
    }
  }, [groups, selectedGroupId]);

  const activeGroupId = activeGroup?.id || '';
  const activeMessages = activeGroup ? (state.groupMessages[activeGroup.id] || []) : [];
  const activeSharedModels = activeGroup ? (state.groupModels[activeGroup.id] || []) : [];
  const activeSharedSkills = activeGroup ? (state.groupSkills[activeGroup.id] || []) : [];
  const activeGroupMembers = useMemo(() => {
    if (!activeGroup) return state.members.map(({ id, name }) => ({ id, name }));
    const base = activeGroup.members?.length
      ? [...activeGroup.members]
      : state.members.filter((member) => (activeGroup.memberIds || []).includes(member.id)).map(({ id, name }) => ({ id, name }));
    const byId = new Map(base.map((member) => [member.id, member]));
    if (activeGroup.ownerId && !byId.has(activeGroup.ownerId)) byId.set(activeGroup.ownerId, { id: activeGroup.ownerId, name: activeGroup.owner });
    const selfId = remote.userId || 'local-self';
    if (![...byId.values()].some((member) => member.id === selfId)) {
      byId.set(selfId, { id: selfId, name: selfName, ...(remote.email ? { email: remote.email } : {}) });
    }
    return [...byId.values()];
  }, [activeGroup, state.members, remote.userId, remote.email, selfName]);

  // The pending-review entry is reserved for platform admins and team owners.
  // Keep isTaskReviewer below unchanged so existing sub-admin review actions
  // continue to work when a review card is opened from another surface.
  const canDisplayPendingReviewEntry = useMemo(() => {
    const visibleGroups = workspaceFilter === 'all'
      ? groups
      : groups.filter((group) => group.id === workspaceFilter);
    if (!visibleGroups.length) {
      return canDisplayTaskReview({ workspaceId: undefined }, undefined, taskViewer);
    }
    return visibleGroups.some((group) => canDisplayTaskReview({ workspaceId: group.id }, group, taskViewer));
  }, [groups, taskViewer, workspaceFilter]);

  useEffect(() => {
    if (filter === 'toReview' && !canDisplayPendingReviewEntry) setFilter('all');
  }, [canDisplayPendingReviewEntry, filter]);

  const canManageActiveGroup = canManageGroup(activeGroup, remote.userId, remote.role, isRemoteConnected);
  const isOwnerActiveGroup = !!activeGroup && isGroupOwner(activeGroup, remote.userId, isRemoteConnected);
  const activeJoinRequests = activeGroup ? (groupJoinRequests[activeGroup.id] || []) : [];

  const handleRefreshGroupJoinRequests = async () => {
    if (!activeGroup || !remote.token || !canManageActiveGroup) return;
    setGroupJoinRequestsBusy(true);
    try {
      const requests = await listRemoteGroupJoinRequests(remote, activeGroup.id);
      setGroupJoinRequests((current) => ({ ...current, [activeGroup.id]: requests }));
    } catch (error) {
      notify(error instanceof Error ? error.message : '加载入群申请失败', true);
    } finally {
      setGroupJoinRequestsBusy(false);
    }
  };

  const handleReviewGroupJoinRequest = async (requestId: string, decision: 'approve' | 'reject') => {
    if (!activeGroup || !remote.token || !canManageActiveGroup) return;
    try {
      const result = await reviewRemoteGroupJoinRequest(remote, requestId, decision);
      if (result.workspace) {
        setState((current) => ({
          ...current,
          cloudWorkspaces: current.cloudWorkspaces.map((ws) => ws.id === result.workspace?.id ? { ...ws, ...result.workspace } : ws),
        }));
      }
      setGroupJoinRequests((current) => ({
        ...current,
        [activeGroup.id]: (current[activeGroup.id] || []).filter((request) => request.id !== requestId),
      }));
      notify(decision === 'approve' ? '已通过入群申请' : '已拒绝入群申请');
    } catch (error) {
      notify(error instanceof Error ? error.message : '处理入群申请失败', true);
      throw error;
    }
  };

  const handleCreateGroupJoinQr = async () => {
    if (!activeGroup || !remote.token || !canManageActiveGroup) return;
    setGroupJoinQrBusy(true);
    try {
      const invite = await createRemoteGroupJoinQr(remote, activeGroup.id);
      setGroupJoinQr((current) => ({ ...current, [activeGroup.id]: invite }));
      notify('入群二维码已生成，扫码后仍需审核');
    } catch (error) {
      notify(error instanceof Error ? error.message : '生成入群二维码失败', true);
      throw error;
    } finally {
      setGroupJoinQrBusy(false);
    }
  };

  useEffect(() => {
    if (!groupDrawerOpen || !activeGroup || !remote.token || !canManageActiveGroup) return;
    void handleRefreshGroupJoinRequests();
    // Load once whenever the open drawer switches groups or manager access changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupDrawerOpen, activeGroup?.id, remote.token, canManageActiveGroup]);

  useEffect(() => {
    if (!activeGroupId || tab !== 'chat' || !remote.token) return;
    let cancelled = false;
    const pullMessages = async () => {
      try {
        const messages = await listRemoteGroupMessages(remote, activeGroupId);
        if (!cancelled) setState((current) => mergeIncomingGroupMessages(current, messages));
      } catch {
        // Local messages stay visible and sendable while the network recovers.
      }
    };
    void pullMessages();
    const timer = window.setInterval(() => void pullMessages(), 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [activeGroupId, tab, remote.token, remote.baseUrl]);

  useEffect(() => {
    if (!activeGroupId || !remote.token || (tab !== 'models' && tab !== 'skills')) return;
    let cancelled = false;
    const load = async () => {
      setGroupResourcesBusy(true);
      try {
        if (tab === 'models') {
          const result = await listRemoteGroupModels(remote, activeGroupId);
          if (!cancelled) setState((current) => ({ ...current, groupModels: { ...current.groupModels, [activeGroupId]: result.items } }));
        } else {
          const result = await listRemoteGroupSkills(remote, activeGroupId);
          if (!cancelled) setState((current) => ({ ...current, groupSkills: { ...current.groupSkills, [activeGroupId]: result.items } }));
        }
      } catch {
        // Offline cache remains available in the group panel.
      } finally {
        if (!cancelled) setGroupResourcesBusy(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [activeGroupId, tab, remote.token, remote.baseUrl]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    return groups
      .filter((group) => {
        if (!q) return true;
        const latestMessage = state.groupMessages[group.id]?.slice(-1)[0];
        const memberNames = (group.members || []).map((member) => member.name).join(' ');
        return `${group.name} ${group.announcement || ''} ${memberNames} ${latestMessage?.body || ''}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const pinnedA = pinnedGroupIds.includes(a.id) ? 1 : 0;
        const pinnedB = pinnedGroupIds.includes(b.id) ? 1 : 0;
        if (pinnedA !== pinnedB) return pinnedB - pinnedA;
        const lastA = state.groupMessages[a.id]?.slice(-1)[0]?.createdAt || a.lastSyncedAt || a.updatedAt;
        const lastB = state.groupMessages[b.id]?.slice(-1)[0]?.createdAt || b.lastSyncedAt || b.updatedAt;
        return lastB - lastA;
      });
  }, [groups, groupSearch, state.groupMessages, pinnedGroupIds]);

  const togglePinnedGroup = useCallback((groupId: string) => {
    setPinnedGroupIds((current) => {
      const next = current.includes(groupId) ? current.filter((id) => id !== groupId) : [...current, groupId];
      try { window.localStorage.setItem('conecode.enterprise.pinnedGroups', JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const markGroupRead = useCallback((groupId: string) => {
    const latest = stateRef.current.groupMessages[groupId]?.slice(-1)[0]?.createdAt || 0;
    if (!latest) return;
    setGroupReadAt((current) => {
      if ((current[groupId] || 0) >= latest) return current;
      const next = { ...current, [groupId]: latest };
      try { window.localStorage.setItem('conecode.enterprise.groupReadAt', JSON.stringify(next)); } catch {}
      return next;
    });
  }, [setGroupReadAt, stateRef]);

  useEffect(() => {
    if (tab === 'chat' && activeGroupId) markGroupRead(activeGroupId);
  }, [activeGroupId, activeMessages, markGroupRead, tab]);

  const handleGroupSelect = (groupId: string) => {
    setSelectedGroupId(groupId);
    setWorkspaceFilter(groupId === 'all' ? 'all' : groupId);
    if (groupId !== 'all') markGroupRead(groupId);
    if (groupId === 'all' && tab === 'chat') setTab('tasks');
  };

  const handleCreateGroup = async () => {
    const name = newGroup.name.trim();
    if (!name || creatingGroup) return;
    setCreatingGroup(true);
    try {
      const created = createLocalGroup(stateRef.current, {
        name,
        announcement: newGroup.announcement,
        ownerId: remote.userId || 'local-self',
        ownerName: remote.userName || stateRef.current.profile.name,
        ownerEmail: remote.email || undefined,
      });
      stateRef.current = created.state;
      setState(created.state);
      autoSelectedGroupRef.current = true;
      setSelectedGroupId(created.group.id);
      setWorkspaceFilter(created.group.id);
      setNewGroup({ name: '', announcement: '' });
      setCreateGroupOpen(false);
      setTab('chat');
      if (remote.token) {
        const synced = await runRemoteSync('both', undefined, { silent: true });
        notify(synced ? `已创建组织群「${name}」并同步到云端` : `组织群「${name}」已在本机创建，云端同步稍后重试`);
      } else {
        notify(`已创建组织群「${name}」，你现在是群主`);
      }
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleSaveGroupProfile = async (name: string, announcement: string) => {
    if (!activeGroup) return;
    try {
      if (remote.token) {
        const updated = await updateRemoteGroup(remote, { workspaceId: activeGroup.id, name, announcement });
        setState((current) => ({ ...current, cloudWorkspaces: current.cloudWorkspaces.map((ws) => ws.id === updated.id ? { ...ws, ...updated } : ws) }));
      } else {
        setState((current) => updateLocalGroup(current, activeGroup.id, { name, announcement }));
      }
      notify('群资料已更新');
    } catch (error) {
      notify(error instanceof Error ? error.message : '群资料保存失败', true);
      throw error;
    }
  };

  const handleGroupInvite = async (value: string) => {
    if (!activeGroup) return;
    try {
      if (remote.token) {
        const message = await inviteRemoteWorkspace(remote, activeGroup.id, value.trim());
        await runRemoteSync('pull', undefined, { silent: true });
        notify(message);
        return;
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '邀请失败，请检查网络后重试', true);
      throw error;
    }
    const trimmed = value.trim();
    const memberId = `local-member-${Date.now().toString(36)}`;
    const members = [...(activeGroup.members || []), { id: memberId, name: trimmed }];
    let next = updateLocalGroup(stateRef.current, activeGroup.id, { members, memberIds: members.map((member) => member.id) });
    next = appendLocalGroupMessage(next, {
      id: `msg-sys-${Date.now().toString(36)}`,
      workspaceId: activeGroup.id,
      senderId: '',
      senderName: '群助手',
      body: `${stateRef.current.profile.name} 邀请 ${trimmed} 加入了群聊`,
      kind: 'system',
      createdAt: Date.now(),
    });
    setState(next);
    notify(`已将 ${trimmed} 加入本机群聊`);
  };

  const handleGroupRemoveMember = async (memberId: string) => {
    if (!activeGroup || memberId === activeGroup.ownerId) return;
    try {
      if (remote.token) {
        const updated = await removeRemoteGroupMember(remote, activeGroup.id, memberId);
        setState((current) => ({ ...current, cloudWorkspaces: current.cloudWorkspaces.map((ws) => ws.id === updated.id ? { ...ws, ...updated } : ws) }));
      } else {
        setState((current) => removeLocalGroupMember(current, activeGroup.id, memberId));
      }
      notify('成员已移出团队');
    } catch (error) {
      notify(error instanceof Error ? error.message : '移除成员失败', true);
    }
  };

  const handleGroupChangeRole = async (memberId: string, role: 'admin' | 'member') => {
    if (!activeGroup || memberId === activeGroup.ownerId) return;
    try {
      if (remote.token) {
        const currentAdminIds = activeGroup.adminIds || [];
        const nextAdminIds = role === 'admin'
          ? Array.from(new Set([...currentAdminIds, memberId]))
          : currentAdminIds.filter((id) => id !== memberId);
        const updated = await updateRemoteGroup(remote, { workspaceId: activeGroup.id, adminIds: nextAdminIds });
        setState((current) => ({ ...current, cloudWorkspaces: current.cloudWorkspaces.map((ws) => ws.id === updated.id ? { ...ws, ...updated } : ws) }));
        await runRemoteSync('pull', undefined, { silent: true });
      } else {
        setState((current) => setLocalGroupMemberRole(current, activeGroup.id, memberId, role));
      }
      notify(role === 'admin' ? '已分配为分管理员，拥有与总管理员相同的管理功能' : '已调整为普通成员');
    } catch (error) {
      notify(error instanceof Error ? error.message : '角色分配失败', true);
      throw error;
    }
  };

  const handleSendGroupMessage = async ({ body, asTask, resourceRef }: { body: string; asTask: boolean; resourceRef?: GroupResourceRef }) => {
    if (!activeGroup) return;
    const now = Date.now();
    const localId = `msg-local-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const mentionedMember = activeGroupMembers.find((member) => body.includes(`@${member.name}`));
    let taskId: string | undefined;
    let next = stateRef.current;

    if (asTask) {
      const beforeIds = new Set(next.tasks.map((task) => task.id));
      next = addTask(next, {
        title: body.replace(/\s+/g, ' ').slice(0, 28),
        prompt: body,
        note: '',
        assignee: mentionedMember?.name || selfName,
        functionName: '群聊协作',
        priority: '中',
        workspaceId: activeGroup.id,
        status: 'todo',
      }, now);
      taskId = next.tasks.find((task) => !beforeIds.has(task.id))?.id;
    }

    const localMessage: GroupMessage = {
      id: localId,
      workspaceId: activeGroup.id,
      senderId: remote.userId || 'local-self',
      senderName: selfName,
      body,
      kind: asTask && taskId ? 'task' : 'text',
      ...(taskId ? { taskId } : {}),
      ...(resourceRef ? { resourceRef } : {}),
      createdAt: now,
      ...(remote.token ? { pending: true } : {}),
    };
    next = appendLocalGroupMessage(next, localMessage);
    stateRef.current = next;
    setState(next);

    if (remote.token) {
      try {
        const sent = await sendRemoteGroupMessage(remote, {
          workspaceId: activeGroup.id,
          body,
          kind: localMessage.kind === 'task' ? 'task' : 'text',
          ...(taskId ? { taskId } : {}),
          ...(resourceRef ? { resourceRef } : {}),
        });
        setState((current) => {
          const remaining = (current.groupMessages[activeGroup.id] || []).filter((message) => message.id !== localId);
          return {
            ...current,
            groupMessages: {
              ...current.groupMessages,
              [activeGroup.id]: [...remaining, sent].sort((a, b) => a.createdAt - b.createdAt),
            },
          };
        });
      } catch (error) {
        setState((current) => ({
          ...current,
          groupMessages: {
            ...current.groupMessages,
            [activeGroup.id]: (current.groupMessages[activeGroup.id] || []).map((message) => message.id === localId ? { ...message, pending: true } : message),
          },
        }));
        notify(error instanceof Error ? error.message : '云端发送失败，消息已保存在本机', true);
      }
    }
  };

  const handleUseResourceInChat = (kind: 'model' | 'skill', item: { id: string; name: string }) => {
    if (kind === 'model') {
      const shared = activeSharedModels.find((model) => model.id === item.id);
      if (shared) {
        const provider = providers.find((p) => p.id === shared.provider || p.name.toLowerCase() === shared.provider.toLowerCase());
        const model = provider ? (modelsByProvider.get(provider.id) || []).find((m) => m.id === shared.model || m.name === shared.name) : undefined;
        if (model) selectModel(model.id, model.providerId, false);
      }
    }
    setAttachment({ kind, id: item.id, name: item.name });
    setTab('chat');
  };

  const handleInstallGroupSkill = async (skill: GroupSharedSkill): Promise<boolean> => {
    const scope = rootPath ? 'project' : 'global';
    const existing = installedSkills.find((item) => item.name === skill.name && item.scope === scope);
    const ok = await saveCustomSkill({
      name: skill.name,
      description: skill.description || skill.name,
      body: skill.content,
      tags: ['group-shared'],
    }, scope, existing?.id);
    notify(ok ? `Skill「${skill.name}」已安装并放入群聊引用` : 'Skill 安装失败，请检查工作区权限或同名冲突', !ok);
    return ok;
  };

  const saveGroupModel = async (draft: { id?: string; name: string; provider: string; model: string; endpoint: string; enabled: boolean; assignedUserIds: string[] }) => {
    if (!activeGroup) return;
    if (remote.token) {
      try {
        const result = await saveRemoteGroupModel(remote, { ...draft, workspaceId: activeGroup.id });
        setState((current) => {
          let next = upsertGroupModel(current, result.model);
          if (result.message) next = mergeIncomingGroupMessages(next, [result.message]);
          return next;
        });
        notify(`共享模型「${draft.name}」已同步到本群`);
        return;
      } catch (error) {
        notify(error instanceof Error ? error.message : '共享模型保存失败', true);
        throw error;
      }
    }
    const localModel: GroupSharedModel = {
      id: draft.id || `local-gmodel-${Date.now().toString(36)}`,
      workspaceId: activeGroup.id,
      name: draft.name.trim(),
      provider: draft.provider.trim(),
      model: draft.model.trim(),
      endpoint: draft.endpoint.trim(),
      enabled: draft.enabled,
      assignedUserIds: draft.assignedUserIds,
      createdByName: selfName,
      updatedAt: Date.now(),
    };
    setState((current) => upsertGroupModel(current, localModel));
    notify(`共享模型「${localModel.name}」已保存到本机群配置`);
  };

  const removeGroupModel = async (id: string) => {
    if (!activeGroup) return;
    try {
      if (remote.token) await removeRemoteGroupModel(remote, activeGroup.id, id);
      setState((current) => removeGroupResource(current, 'model', activeGroup.id, id));
      notify('共享模型已从本群移除');
    } catch (error) {
      notify(error instanceof Error ? error.message : '移除失败', true);
    }
  };

  const saveGroupSkill = async (
    draft: { id?: string; name: string; description: string; content: string; assignedUserIds: string[] },
    targetGroup: CloudWorkspace | null = activeGroup,
  ) => {
    if (!targetGroup) return;
    if (remote.token) {
      try {
        const result = await saveRemoteGroupSkill(remote, { ...draft, workspaceId: targetGroup.id, enabled: true });
        setState((current) => {
          let next = upsertGroupSkill(current, result.skill);
          if (result.message) next = mergeIncomingGroupMessages(next, [result.message]);
          return next;
        });
        notify(`共享 Skill「${draft.name}」已同步到本群`);
        return;
      } catch (error) {
        notify(error instanceof Error ? error.message : '共享 Skill 保存失败', true);
        throw error;
      }
    }
    const localSkill: GroupSharedSkill = {
      id: draft.id || `local-gskill-${Date.now().toString(36)}`,
      workspaceId: targetGroup.id,
      name: draft.name.trim(),
      description: draft.description.trim(),
      content: draft.content,
      enabled: true,
      assignedUserIds: draft.assignedUserIds,
      createdByName: selfName,
      updatedAt: Date.now(),
    };
    setState((current) => upsertGroupSkill(current, localSkill));
    notify(`共享 Skill「${localSkill.name}」已保存到本机群配置`);
  };

  const publishTaskAsSkill = async (draft: { name: string; description: string; content: string }, workspaceId?: string) => {
    const targetWorkspaceId = workspaceId || editingTask?.workspaceId || activeGroup?.id || '';
    const taskGroup = targetWorkspaceId ? groups.find((group) => group.id === targetWorkspaceId) || null : null;
    const canManageTaskGroup = canManageGroup(taskGroup, remote.userId, remote.role, isRemoteConnected);
    if (!taskGroup || !canManageTaskGroup) {
      throw new Error('请先选择一个可管理的组织群');
    }
    // Empty assignedUserIds means the Skill is visible to every group member.
    await saveGroupSkill({ ...draft, assignedUserIds: [] }, taskGroup);
  };

  const removeGroupSkill = async (id: string) => {
    if (!activeGroup) return;
    try {
      if (remote.token) await removeRemoteGroupSkill(remote, activeGroup.id, id);
      setState((current) => removeGroupResource(current, 'skill', activeGroup.id, id));
      notify('共享 Skill 已从本群移除');
    } catch (error) {
      notify(error instanceof Error ? error.message : '移除失败', true);
    }
  };

  const editingTask = editingId ? state.tasks.find((task) => task.id === editingId) || null : null;
  const statusCounts = useMemo(() => {
    const counts: Record<TaskStatus, number> = { todo: 0, doing: 0, review: 0, done: 0 };
    for (const task of scopedTasks) counts[task.status] += 1;
    return counts;
  }, [scopedTasks]);
  const completionRate = scopedTasks.length ? Math.round((statusCounts.done / scopedTasks.length) * 100) : 0;
  const groupTasks = activeGroup ? state.tasks.filter((task) => task.workspaceId === activeGroup.id) : [];

  const localModelsSection = (
    <div className="ed-stack">
      {enabledProviders.length === 0 ? (
        <div className="ed-inline-empty">还没有已启用的模型提供商，可在设置 → 模型服务中添加并启用。</div>
      ) : enabledProviders.map((provider) => {
        const list = (modelsByProvider.get(provider.id) || []).filter((m) => m.supportsText !== false);
        return (
          <div key={provider.id} className="ed-local-provider">
            <div className="ed-panel-head ed-provider-head">
              <div><h3 className="ed-h3">{provider.name}</h3><span className="ed-sub">{provider.type}{provider.baseUrl ? ` · ${provider.baseUrl}` : ''}</span></div>
              {hasElectron && <button type="button" className="ed-btn ed-btn-ghost ed-btn-sm" disabled={busyProvider === provider.id} onClick={() => void handleLoadProviderModels(provider.id)}><FiRefreshCw size={13} className={busyProvider === provider.id ? 'ed-spin' : ''} />{list.length ? '刷新模型' : '加载模型'}</button>}
            </div>
            {list.length === 0 ? <div className="ed-inline-empty">尚未加载模型列表，点击右上角加载。</div> : (
              <div className="ed-model-list">
                {list.map((model) => {
                  const key = `${provider.id}/${model.id}`;
                  const shared = !!state.sharedModels[key];
                  const isCurrent = selectedModelId === model.id && selectedProviderId === provider.id;
                  return (
                    <div key={key} className="ed-model-row">
                      <div className="ed-model-info"><span className="ed-model-name">{model.name || model.id}</span><span className="ed-model-meta">{formatContext(model.contextWindow)}{shared && <span className="ed-shared-tag">本机共享标记</span>}</span></div>
                      <div className="ed-model-actions">
                        {isCurrent ? <span className="ed-current-badge">当前使用</span> : <button type="button" className="ed-btn ed-btn-ghost ed-btn-sm" onClick={() => { selectModel(model.id, provider.id); notify(`已切换到 ${model.name || model.id}`); }}>切换</button>}
                        <button type="button" role="switch" aria-checked={shared} aria-label={`${model.name || model.id} 共享标记`} className={`ed-switch${shared ? ' on' : ''}`} onClick={() => setState((current) => toggleSharedModel(current, key))}><span /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const priorityFilterOptions = [
    { value: 'all', label: '全部优先级' },
    { value: '高', label: '高优先级' },
    { value: '中', label: '中优先级' },
    { value: '低', label: '低优先级' },
  ];

  const statusDotClass: Record<TaskStatus, string> = {
    todo: 'bg-[#8A8178]',
    doing: 'bg-[var(--confirm-blue)]',
    review: 'bg-[var(--warning)]',
    done: 'bg-[var(--success)]',
  };
  const priorityBadgeClass: Record<TaskPriority, string> = {
    高: 'bg-[var(--error-bg)] text-[var(--error)]',
    中: 'bg-[var(--warning-bg)] text-[var(--warning)]',
    低: 'bg-muted text-muted-foreground',
  };
  const statusSelectOptions = STATUS_SEQUENCE.map((value) => ({ value, label: STATUS_LABEL[value] }));

  const tasksPane = (
    <section className="flex h-full min-h-0 w-full flex-col overflow-hidden px-3 py-2 sm:px-4" aria-label="任务看板">
      <div className="grid grid-cols-4 gap-2">
        {STATUS_SEQUENCE.map((status) => {
          const active = filter === status;
          return (
            <button
              key={status}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(active ? 'all' : status)}
              className={`flex w-full min-w-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'border-border bg-card hover:bg-muted/60'}`}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
                <i className={`size-2.5 shrink-0 rounded-full ${statusDotClass[status]}`} />
                <span className="truncate">{STATUS_LABEL[status]}</span>
              </span>
              <b className="shrink-0 text-[26px] leading-none font-semibold tracking-tight text-foreground tabular-nums" style={{ fontFamily: '"Songti SC", "STSong", "SimSun", serif' }}>{statusCounts[status]}</b>
            </button>
          );
        })}
      </div>

      <div className="mt-2 rounded-lg border border-border bg-card px-3 py-2">
        <Progress value={completionRate} className="w-full" aria-label="完成进度">
          <ProgressLabel className="text-[12px] text-muted-foreground">完成进度</ProgressLabel>
          <ProgressValue />
        </Progress>
      </div>

      <div className="mt-2 mb-2 w-full overflow-x-auto pb-1">
        <div className="flex w-max min-w-full flex-nowrap items-center gap-1.5 whitespace-nowrap">
        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          <ToggleGroup
            value={filter === 'mine' ? ['mine'] : filter === 'all' ? ['all'] : []}
            onValueChange={(next) => { if (next[0]) setFilter(next[0] as TaskFilter); }}
            spacing={0}
            className="h-9 shrink-0 flex-nowrap rounded-xl p-0.5"
            aria-label="负责人筛选"
          >
            <ToggleGroupItem value="all" className="h-8 px-2.5 text-[12px]">全部</ToggleGroupItem>
            <ToggleGroupItem value="mine" className="h-8 px-2.5 text-[12px]">我的</ToggleGroupItem>
          </ToggleGroup>

          {canDisplayPendingReviewEntry && (
            <Button
              type="button"
              variant={filter === 'toReview' ? 'default' : 'outline'}
              size="sm"
              className="h-9 shrink-0 text-[12px]"
              aria-pressed={filter === 'toReview'}
              title="查看待我审核（组织者/管理员审核成员提交的任务）"
              onClick={() => setFilter(filter === 'toReview' ? 'all' : 'toReview')}
            >
              <LucideShieldCheck data-icon="inline-start" />
              待我审核{myPendingReviewCount > 0 ? ` (${myPendingReviewCount})` : ''}
            </Button>
          )}

          <InputGroup className="h-9 w-36 shrink-0">
            <InputGroupAddon><LucideSearch className="size-3.5" /></InputGroupAddon>
            <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务" aria-label="搜索任务" />
          </InputGroup>

          <Select items={priorityFilterOptions} value={priorityFilter} onValueChange={(value) => { if (typeof value === 'string') setPriorityFilter(value as 'all' | TaskPriority); }}>
            <SelectTrigger size="sm" className="h-9 w-32 shrink-0 text-[12px] data-[size=sm]:text-[12px]" aria-label="优先级筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {priorityFilterOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>

          {activeGroup && workspaceFilter !== 'all' && workspaceFilter !== activeGroup.id && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setWorkspaceFilter(activeGroup.id)}>只看本群</Button>
          )}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          <Popover open={workflowMenuOpen} onOpenChange={setWorkflowMenuOpen}>
            <PopoverTrigger
              render={<Button type="button" variant="outline" size="sm" className="shrink-0 text-[12px]" aria-label="自动流水线设置" title={describeTaskWorkflowFlow(workflow)} />}
            >
              <LucideWorkflow data-icon="inline-start" />
              自动流水线
              <LucideChevronDown data-icon="inline-end" className="size-3.5 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent align="end" side="bottom" sideOffset={6} aria-label="自动流水线配置" className="w-[320px] gap-3 p-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-[13px] font-semibold text-foreground">自动执行流水线</span>
                <span className="text-[11px] text-muted-foreground">点击「执行」时生效</span>
              </div>
              <ol className="m-0 flex list-none flex-col gap-1 p-0">
                <li>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60">
                    <Checkbox checked={workflow.autoPull} onCheckedChange={(checked) => updateWorkflow({ autoPull: checked === true })} aria-label="执行前先拉取" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-foreground">先拉取最新</span>
                      <span className="block text-[12px] text-muted-foreground">看板与 Git 分支；脏工作区自动跳过</span>
                    </span>
                  </label>
                </li>
                <li>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60">
                    <Checkbox checked={workflow.createFolder} onCheckedChange={(checked) => updateWorkflow({ createFolder: checked === true })} aria-label="新建任务文件夹" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-foreground">新建任务文件夹</span>
                      <span className="block text-[12px] text-muted-foreground">独立目录存放产出，附 TASK.md 说明</span>
                    </span>
                  </label>
                </li>
                <li className="flex items-center gap-2.5 rounded-lg bg-muted/60 px-2 py-1.5" aria-current="step">
                  <span className="flex size-4 items-center justify-center rounded bg-card text-foreground"><LucidePlay className="size-2.5" /></span>
                  <span className="min-w-0 flex-1 text-[13px] font-medium text-foreground">AI 执行</span>
                  <span className="text-[11px] text-muted-foreground">固定步骤</span>
                </li>
                <li>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60">
                    <Checkbox checked={workflow.autoCommit} onCheckedChange={(checked) => updateWorkflow({ autoCommit: checked === true })} aria-label="完成后自动提交" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-foreground">完成后自动提交</span>
                      <span className="block text-[12px] text-muted-foreground">本地 commit，有远端时再推送</span>
                    </span>
                  </label>
                </li>
              </ol>
              {workflow.createFolder && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-2.5 py-2">
                  <label htmlFor="wf-folder-parent" className="shrink-0 text-[12px] text-muted-foreground">目录前缀</label>
                  <Input
                    id="wf-folder-parent"
                    key={workflow.folderParent}
                    defaultValue={workflow.folderParent}
                    aria-label="任务文件夹父目录"
                    className="h-7 w-32 px-2 text-[12px]"
                    onBlur={(event) => { if (event.currentTarget.value !== workflow.folderParent) updateWorkflow({ folderParent: event.currentTarget.value }); }}
                    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                  />
                </div>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
                <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={describeTaskWorkflowFlow(workflow)}>
                  {workflow.autoReview ? '完成后自动移至待审核' : '完成后保留当前列（不自动移列）'}
                </span>
                <Button type="button" variant="ghost" size="xs" className="shrink-0 text-[12px]" onClick={() => { setWorkflowMenuOpen(false); openAccountSettingsTab('sync'); }}>
                  详细设置
                  <LucideChevronRight data-icon="inline-end" />
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          <ToggleGroup value={[taskView]} onValueChange={(next) => { if (next[0]) setTaskView(next[0] as TaskView); }} spacing={0} className="h-9 shrink-0 flex-nowrap rounded-xl p-0.5" aria-label="任务视图">
            <ToggleGroupItem value="board" className="h-8 px-2.5 text-[12px]"><LayoutGrid className="size-3.5" />看板</ToggleGroupItem>
            <ToggleGroupItem value="list" className="h-8 px-2.5 text-[12px]"><List className="size-3.5" />列表</ToggleGroupItem>
          </ToggleGroup>
          <Button type="button" size="sm" className="shrink-0" onClick={() => openCreateEditor()}>
            <LucidePlus data-icon="inline-start" />
            新建任务
          </Button>
        </div>
        </div>
      </div>

      {visibleRuns.length > 0 && (
        <div aria-label="自动执行进度" className="mb-2 flex shrink-0 gap-2 overflow-x-auto pb-1">
          {visibleRuns.map((run) => {
            const running = RUNNING_STAGES.includes(run.stage);
            const stageIdx = runStageIndex[run.stage];
            const subline = run.warnings[0] || (run.folderPath ? run.folderPath.split(/[\\/]/).slice(-2).join('/') : run.commitSummary || run.detail);
            return (
              <div key={run.taskId} className={`w-[272px] shrink-0 rounded-xl border p-2.5 ${run.stage === 'error' ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-card'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {running && <Spinner className="size-3.5 shrink-0" />}
                    <span className="truncate text-[12px] font-semibold text-foreground" title={run.title}>{run.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {run.conversationId && (
                      <Button type="button" variant="ghost" size="xs" className="h-6 px-1.5 text-[11px]" onClick={() => { void useChatStore.getState().setActiveConversation(run.conversationId!); }}>对话</Button>
                    )}
                    {!running && (
                      <Button type="button" variant="ghost" size="icon-xs" className="size-6" aria-label={`关闭 ${run.title} 的进度提示`} title="关闭提示（不会中断任务）" onClick={() => setActiveRuns((current) => { const next = { ...current }; delete next[run.taskId]; return next; })}>
                        <LucideX className="size-3.5" />
                      </Button>
                    )}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <div className="grid flex-1 grid-cols-4 gap-1" aria-hidden="true">
                    {[0, 1, 2, 3].map((index) => {
                      const filled = run.stage === 'done' || (stageIdx >= 0 && index <= stageIdx);
                      return <span key={index} className={`h-1 rounded-full ${filled ? (run.stage === 'error' && index === 3 ? 'bg-destructive' : 'bg-[var(--accent)]') : 'bg-muted'}`} />;
                    })}
                  </div>
                  <span className={`shrink-0 text-[11px] tabular-nums ${run.stage === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{STAGE_LABEL[run.stage]}</span>
                </div>
                <p className={`mt-1.5 m-0 truncate text-[11px] ${run.warnings.length || run.stage === 'error' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`} title={run.detail}>{subline}</p>
              </div>
            );
          })}
        </div>
      )}

      {taskView === 'board' && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-auto overflow-y-hidden pb-1">
          <div className="grid min-h-0 min-w-[720px] flex-1 grid-cols-4 gap-1.5">
            {STATUS_SEQUENCE.map((status) => {
              const columnTasks = filteredTasks.filter((task) => task.status === status);
              return (
                <section
                  key={status}
                  aria-label={STATUS_LABEL[status]}
                  onDragEnter={(event) => {
                    event.preventDefault();
                    if (draggingTaskRef.current || draggingTaskId) setDragOverStatus(status);
                  }}
                  onDragOver={(event) => {
                    // Preventing the default is required for drop to fire. Do
                    // this on every child hover so scrolling and empty columns
                    // behave the same as populated columns.
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    if (draggingTaskRef.current || draggingTaskId) setDragOverStatus(status);
                  }}
                  onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOverStatus((current) => current === status ? null : current); }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const id = event.dataTransfer.getData('text/task-id')
                      || event.dataTransfer.getData('text/plain')
                      || draggingTaskRef.current
                      || draggingTaskId;
                    if (id) requestTaskStatus(id, status);
                    finishTaskDrag();
                  }}
                  className={`flex min-h-0 min-w-0 flex-col rounded-lg bg-[var(--bg-1)] p-1.5 transition-shadow ${dragOverStatus === status ? 'ring-2 ring-[var(--accent)]' : ''}`}
                >
                  <header className="mb-1 flex items-center justify-between px-1 py-0.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <i className={`size-2 shrink-0 rounded-full ${statusDotClass[status]}`} />
                      <h3 className="truncate text-[13px] font-semibold text-foreground">{STATUS_LABEL[status]}</h3>
                      <span className="text-[12px] text-muted-foreground tabular-nums">{columnTasks.length}</span>
                    </div>
                    <Button type="button" variant="ghost" size="icon-xs" className="size-7" aria-label={`在${STATUS_LABEL[status]}列新建任务`} title="新建任务" onClick={() => openCreateEditor(status)}>
                      <LucidePlus className="size-3.5" />
                    </Button>
                  </header>

                  <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
                    {columnTasks.length === 0 ? (
                      <Empty className="flex-1 py-8">
                        <EmptyHeader><EmptyTitle className="text-[12px] font-normal text-muted-foreground">暂无任务</EmptyTitle></EmptyHeader>
                        <EmptyContent>
                          <Button type="button" variant="outline" size="sm" className="h-7 text-[12px]" onClick={() => openCreateEditor(status)}>添加任务</Button>
                        </EmptyContent>
                      </Empty>
                    ) : columnTasks.map((task) => (
                      <Card
                        key={task.id}
                        draggable
                        aria-grabbed={draggingTaskId === task.id}
                        onDragStart={(event) => startTaskDrag(event, task.id)}
                        onDragEnd={finishTaskDrag}
                        className={`cursor-grab select-none gap-1.5 p-2.5 transition-shadow hover:shadow-sm active:cursor-grabbing ${draggingTaskId === task.id ? 'opacity-50' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="secondary" className={`h-5 px-2 text-[11px] ${priorityBadgeClass[task.priority]}`}>{task.priority}</Badge>
                          <Button type="button" variant="ghost" size="icon-xs" disabled={isTaskRunning(task.id)} className="size-7 text-muted-foreground hover:text-foreground" title={isTaskRunning(task.id) ? '自动流水线执行中' : '交给 AI 执行（自动拉取 → 建目录 → 执行 → 提交）'} aria-label={`执行 ${task.title}`} onClick={() => void executeTask(task)}>
                            {isTaskRunning(task.id) ? <Spinner className="size-3.5" /> : <LucidePlay className="size-3" />}
                          </Button>
                        </div>
                        <button type="button" onClick={() => openEditEditor(task)} className="block w-full text-left outline-none focus-visible:underline">
                          <span className="line-clamp-2 text-[14px] font-semibold leading-snug text-foreground">{task.title}</span>
                          <span className="mt-1 block line-clamp-1 text-[12px] leading-relaxed text-muted-foreground">{task.prompt}</span>
                        </button>
                        {(() => {
                          const completionNote = [...(task.notes || [])].reverse().find((note) => note.body.startsWith('# 任务完成摘要'));
                          return completionNote ? (
                            <div className="rounded-lg border border-[var(--accent-border)]/60 bg-[var(--accent-bg)]/30 px-2 py-1.5">
                              <p className="m-0 text-[10px] font-semibold text-muted-foreground">任务完成上下文（Markdown）</p>
                              <p className="m-0 mt-1 line-clamp-4 whitespace-pre-wrap text-[11px] leading-relaxed text-foreground">{completionNote.body}</p>
                            </div>
                          ) : null;
                        })()}
                        {task.status === 'review' && (
                          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-[var(--warning-bg)]/40 px-2 py-1.5 text-[11px] text-muted-foreground">
                            <span>{isReviewerForTask(task) ? '待你审核' : '待组织者/管理员审核'}</span>
                            {isReviewerForTask(task) && (
                              <span className="flex items-center gap-1">
                                <Button type="button" variant="outline" size="xs" className="h-6 px-2 text-[11px]" onClick={() => openEditEditor(task)}>审核</Button>
                                <Button type="button" size="xs" className="h-6 px-2 text-[11px]" onClick={() => handleReviewDecision(task.id, true, '')}>通过</Button>
                              </span>
                            )}
                          </div>
                        )}
                        {task.status !== 'done' && task.status !== 'review' && task.reviewNote && (
                          <p className="m-0 rounded-lg bg-[var(--warning-bg)]/40 px-2 py-1 text-[11px] leading-relaxed text-muted-foreground line-clamp-2">退回意见：{task.reviewNote}</p>
                        )}
                        {task.status === 'done' && task.reviewedBy && (
                          <p className="m-0 text-[11px] text-muted-foreground line-clamp-1">审核人：{task.reviewedBy}{canEditTaskContent(task, workspaceOfTask(task), reviewerIdentity) ? ' · 可二次编辑' : ''}</p>
                        )}
                        <div className="mt-0.5 flex items-center justify-between gap-2 pt-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <MemberAvatar name={task.assignee || selfName} size={22} />
                            <span className="truncate text-[12px] font-medium text-foreground">{task.assignee || '未分配'}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-0.5">
                            {canSkipReviewForTask(task, groups, taskViewer) && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                className="size-7 text-muted-foreground hover:text-foreground"
                                title={task.assignee === selfName || (remote.userId && task.assigneeId === remote.userId) ? '管理员自己的任务免审核，直接移至已完成' : '免审核，直接移至已完成'}
                                aria-label={`将 ${task.title} 直接移至已完成（免审核）`}
                                onClick={() => requestTaskStatus(task.id, 'done')}
                              >
                                <LucideCheckCircle2 className="size-3.5" />
                              </Button>
                            )}
                            {task.status !== 'done' && (
                              <Button type="button" variant="ghost" size="icon-xs" className="size-7 text-muted-foreground hover:text-foreground" title={NEXT_STATUS[task.status] === 'review' ? '提交审核（移至待审核）' : `移至${STATUS_LABEL[NEXT_STATUS[task.status]]}`} aria-label={NEXT_STATUS[task.status] === 'review' ? `将 ${task.title} 提交审核` : `将 ${task.title} 移至下一阶段`} onClick={() => requestTaskStatus(task.id, NEXT_STATUS[task.status])}>
                                <LucideArrowRight className="size-3.5" />
                              </Button>
                            )}
                          </span>
                        </div>
                      </Card>
                    ))}
                  </div>

                  <Button type="button" variant="ghost" className="mt-1 h-7 w-full justify-start text-[12px] text-muted-foreground hover:text-foreground" onClick={() => openCreateEditor(status)}>
                    <LucidePlus className="size-3.5" data-icon="inline-start" />
                    添加任务
                  </Button>
                </section>
              );
            })}
          </div>
        </div>
      )}

      {taskView === 'list' && (
        <Card className="min-h-0 flex-1 overflow-y-auto">
          {filteredTasks.length === 0 ? (
            <Empty className="py-14">
              <EmptyHeader>
                <EmptyTitle>当前筛选下没有任务</EmptyTitle>
                <EmptyDescription>调整筛选条件，或新建一条任务加入看板。</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" size="lg" onClick={() => openCreateEditor()}><LucidePlus data-icon="inline-start" />新建任务</Button>
              </EmptyContent>
            </Empty>
          ) : filteredTasks.map((task) => (
            <div key={task.id} className="flex flex-wrap items-center gap-4 border-b border-border px-5 py-4 last:border-b-0">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openEditEditor(task)}>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[16px] font-semibold text-foreground">{task.title}</span>
                  <Badge variant="secondary" className={`h-6 px-2.5 text-[13px] ${priorityBadgeClass[task.priority]}`}>{task.priority}</Badge>
                </div>
                <p className="mt-1 line-clamp-1 text-[14px] text-muted-foreground">{task.prompt}</p>
              </button>
              <span className="flex items-center gap-2 text-[14px] font-medium">
                <MemberAvatar name={task.assignee || selfName} size={28} />
                {task.assignee || '未分配'}
              </span>
              <Select items={statusSelectOptions} value={task.status} onValueChange={(value) => { if (typeof value === 'string') requestTaskStatus(task.id, value as TaskStatus); }}>
                <SelectTrigger size="sm" className="w-32" aria-label={`${task.title} 的状态`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {statusSelectOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" size="sm" disabled={isTaskRunning(task.id)} onClick={() => void executeTask(task)}>
                {isTaskRunning(task.id) ? <Spinner data-icon="inline-start" /> : null}
                {isTaskRunning(task.id) ? '执行中' : '执行'}
              </Button>
            </div>
          ))}
        </Card>
      )}
    </section>
  );

  const groupTabItems: Array<{ id: DashboardTab; label: string; meta?: number }> = activeGroup ? [
    { id: 'overview', label: '概览' },
    { id: 'chat', label: '群聊' },
    { id: 'tasks', label: '看板', meta: groupTasks.filter((t) => t.status !== 'done').length },
    { id: 'models', label: '共享模型', meta: activeSharedModels.length },
    { id: 'skills', label: '共享 Skill', meta: activeSharedSkills.length },
  ] : [];
  const validTabValues: DashboardTab[] = activeGroup ? ['overview', 'chat', 'tasks', 'models', 'skills'] : ['tasks'];

  return (
    <div className="org-workspace flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent text-foreground">
      <div className="org-shell flex min-h-0 flex-1">
        <aside className="org-rail flex w-[232px] shrink-0 flex-col border-r border-border bg-card" aria-label="组织群列表">
          <div className="px-3 pt-4 pb-2">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-foreground">工作台</h1>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground" aria-label={`${groups.length} 个组织群`}>
                {groups.length} 个群
              </span>
            </div>
            <Button type="button" size="default" className="mt-3 w-full rounded-lg" onClick={() => setCreateGroupOpen(true)} aria-expanded={createGroupOpen}>
              <LucidePlus data-icon="inline-start" />
              新建组织
            </Button>
          </div>

          <div className="px-3 pb-2">
            <InputGroup>
              <InputGroupAddon><LucideSearch className="size-4" /></InputGroupAddon>
              <InputGroupInput value={groupSearch} onChange={(event) => setGroupSearch(event.target.value)} placeholder="搜索组织群" aria-label="搜索组织群" />
              {groupSearch && (
                <InputGroupAddon align="inline-end" className="pr-2">
                  <button type="button" className="rounded-md p-1 text-muted-foreground hover:text-foreground" aria-label="清空组织搜索" onClick={() => setGroupSearch('')}>
                    <LucideX className="size-4" />
                  </button>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>

          <div className="org-group-list min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-1">
            {filteredGroups.length === 0 ? (
              <div className="px-3 py-8 text-center text-[14px] text-muted-foreground">
                {groups.length ? '没有匹配的组织群' : '还没有组织群'}
              </div>
            ) : filteredGroups.map((group) => {
              const groupMsgs = state.groupMessages[group.id] || [];
              const lastMessage = groupMsgs[groupMsgs.length - 1];
              const preview = lastMessage
                ? `${lastMessage.kind === 'system' ? '' : `${lastMessage.senderName}：`}${lastMessage.body}`
                : group.announcement || `${group.memberIds?.length || group.members?.length || 1} 位成员`;
              const selfId = remote.userId || 'local-self';
              const unreadCount = groupMsgs.filter((message) => message.createdAt > (groupReadAt[group.id] || 0) && message.senderId !== selfId).length;
              const memberCount = Math.max(group.memberIds?.length || 0, group.members?.length || 0, 1);
              const taskCount = state.tasks.filter((task) => task.workspaceId === group.id).length;
              const pinned = pinnedGroupIds.includes(group.id);
              return (
                <div
                  key={group.id}
                  className={`group mb-1 flex w-full items-center gap-1 rounded-lg px-1.5 py-1 transition-colors ${selectedGroupId === group.id ? 'bg-muted text-foreground' : 'text-foreground hover:bg-muted/60'}`}
                >
                  <button
                    type="button"
                    onClick={() => handleGroupSelect(group.id)}
                    aria-current={selectedGroupId === group.id ? 'page' : undefined}
                    title={`${group.name} · ${memberCount} 位成员 · ${taskCount} 项任务`}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                  >
                  <GroupAvatar group={group} size={38} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5 leading-5">
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{group.name}</span>
                      {unreadCount > 0 && (
                        <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-semibold text-white tabular-nums" aria-label={`${unreadCount} 条未读消息`}>
                          {unreadCount > 99 ? '99+' : unreadCount}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[11px] leading-4 text-muted-foreground">{preview}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[10px] leading-4 text-muted-foreground/80">
                      <span>{memberCount} 位成员</span>
                      <span aria-hidden="true">·</span>
                      <span>{taskCount} 项任务</span>
                    </span>
                  </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => togglePinnedGroup(group.id)}
                    aria-pressed={pinned}
                    aria-label={pinned ? `取消置顶 ${group.name}` : `置顶 ${group.name}`}
                    title={pinned ? '取消置顶' : '置顶组织群'}
                    className={`flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring ${pinned ? 'opacity-100 text-[var(--accent)]' : 'opacity-0 group-hover:opacity-100'}`}
                  >
                    <LucideStar className="size-3.5" fill={pinned ? 'currentColor' : 'none'} />
                  </button>
                </div>
              );
            })}
          </div>

        </aside>

        <main className="flex min-w-0 flex-1 flex-col bg-[var(--bg-0)]">
          {activeGroup ? (
            <header className="shrink-0 border-b border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-3 pb-0.5">
                <div className="flex min-w-0 items-center gap-3">
                  <button type="button" onClick={() => setGroupDrawerOpen(true)} title="查看群资料" aria-label="查看群资料" className="shrink-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
                    <GroupAvatar group={activeGroup} size={38} />
                  </button>
                  <h2 className="truncate text-[18px] font-semibold tracking-tight text-foreground">{activeGroup.name}</h2>
                </div>
                <div className="flex items-center gap-2">
                  {isRemoteConnected ? (
                    <Button type="button" variant="outline" size="sm" disabled={remoteBusy} title={cloudProbeState === 'offline' ? '云端连接异常，点击重试同步' : '与云端同步最新进度'} onClick={() => void runRemoteSync('both')}>
                      <LucideRefreshCw data-icon="inline-start" className={remoteBusy ? 'animate-spin' : ''} />
                      同步
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
                      <FiCloud data-icon="inline-start" />
                      连接云端
                    </Button>
                  )}
                  <Button type="button" variant="outline" size="sm" onClick={() => setGroupDrawerOpen(true)}>
                    <LucideUserPlus data-icon="inline-start" />
                    邀请成员
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" className="size-8" title="群聊信息" aria-label="打开群聊信息" onClick={() => setGroupDrawerOpen(true)}>
                    <Settings2 className="size-4" />
                  </Button>
                </div>
              </div>
              <div className="px-5">
                <Tabs value={validTabValues.includes(tab) ? tab : 'tasks'} onValueChange={(value) => { if (typeof value === 'string' && validTabValues.includes(value as DashboardTab)) setTab(value as DashboardTab); }}>
                  <TabsList variant="line" aria-label="群功能切换" className="h-auto">
                    {groupTabItems.map((item) => (
                      <TabsTrigger key={item.id} value={item.id} className="text-[13px]">
                        {item.label}
                        {item.meta !== undefined && item.meta > 0 && <span className="text-[13px] font-normal text-muted-foreground tabular-nums">{item.meta}</span>}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
            </header>
          ) : (
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-5 py-3">
              <h2 className="text-[18px] font-semibold tracking-tight text-foreground">全部组织看板</h2>
              {isRemoteConnected ? (
                <Button type="button" variant="outline" size="sm" disabled={remoteBusy} onClick={() => void runRemoteSync('both')}>
                  <LucideRefreshCw data-icon="inline-start" className={remoteBusy ? 'animate-spin' : ''} />
                  同步
                </Button>
              ) : (
                <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
                  <FiCloud data-icon="inline-start" />
                  连接云端
                </Button>
              )}
            </header>
          )}

          {notice && (
            <div role="status" className={`flex shrink-0 items-center justify-between gap-4 border-b border-border px-5 py-2 text-[12px] font-medium ${noticeIsError ? 'bg-[var(--error-bg)] text-[var(--error)]' : 'bg-[var(--accent-bg)] text-foreground'}`}>
              <span>{notice}</span>
              <button type="button" aria-label="关闭提示" className="rounded-md p-1 hover:bg-black/5" onClick={() => setNotice('')}><LucideX className="size-4" /></button>
            </div>
          )}

          <div className={`flex min-h-0 flex-1 flex-col ${(tab === 'chat' && activeGroup) || tab === 'tasks' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
            {tab === 'overview' && activeGroup && (
              <GroupOverviewPanel
                group={activeGroup}
                members={activeGroupMembers}
                tasks={groupTasks}
                messages={activeMessages}
                modelCount={activeSharedModels.length}
                skillCount={activeSharedSkills.length}
                canManage={canManageActiveGroup}
                onOpenTab={(nextTab) => setTab(nextTab)}
                onOpenSettings={() => setGroupDrawerOpen(true)}
              />
            )}

            {tab === 'chat' && activeGroup && (
              <GroupChatPanel
                group={activeGroup}
                messages={activeMessages}
                members={activeGroupMembers}
                sharedModels={activeSharedModels}
                sharedSkills={activeSharedSkills}
                selfId={remote.userId || 'local-self'}
                selfName={selfName}
                attachment={attachment}
                onAttachmentChange={setAttachment}
                onSend={handleSendGroupMessage}
                onOpenTask={(taskId) => {
                  const task = state.tasks.find((item) => item.id === taskId);
                  if (task) { setWorkspaceFilter(task.workspaceId || activeGroup.id); openEditEditor(task); setTab('tasks'); }
                  else notify('关联任务已不在本机看板中', true);
                }}
              />
            )}

            {tab === 'chat' && !activeGroup && (
              <Empty className="flex-1 py-24">
                <EmptyHeader>
                  <EmptyTitle className="text-[20px]">选择一个组织群开始聊天</EmptyTitle>
                  <EmptyDescription>新建组织群后，你将成为群主并可以共享模型与 Skill。</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button type="button" size="lg" onClick={() => setCreateGroupOpen(true)}><LucidePlus data-icon="inline-start" />新建组织</Button>
                </EmptyContent>
              </Empty>
            )}

            {tab === 'tasks' && tasksPane}

            {tab === 'models' && activeGroup && (
              <div className="pb-6">
                <GroupResourcesPanel
                  kind="model"
                  group={activeGroup}
                  canManage={canManageActiveGroup}
                  remoteConnected={isRemoteConnected}
                  members={activeGroupMembers}
                  models={activeSharedModels}
                  skills={[]}
                  installedSkillNames={installedSkills.map((item) => item.name)}
                  busy={groupResourcesBusy}
                  onSaveModel={saveGroupModel}
                  onRemoveModel={removeGroupModel}
                  onSaveSkill={saveGroupSkill}
                  onRemoveSkill={removeGroupSkill}
                  onInstallSkill={handleInstallGroupSkill}
                  onUseInChat={handleUseResourceInChat}
                  onOpenLocalModels={() => openSettings('providers')}
                />
                <details className="mx-auto w-full max-w-[1180px] px-6 pb-8">
                  <summary className="cursor-pointer py-2 text-[14px] font-medium text-muted-foreground outline-none hover:text-foreground">查看本机模型库</summary>
                  <div className="pt-3">{localModelsSection}</div>
                </details>
              </div>
            )}

            {tab === 'skills' && activeGroup && (
              <GroupResourcesPanel
                kind="skill"
                group={activeGroup}
                canManage={canManageActiveGroup}
                remoteConnected={isRemoteConnected}
                members={activeGroupMembers}
                models={[]}
                skills={activeSharedSkills}
                installedSkillNames={installedSkills.map((item) => item.name)}
                busy={groupResourcesBusy}
                onSaveModel={saveGroupModel}
                onRemoveModel={removeGroupModel}
                onSaveSkill={saveGroupSkill}
                onRemoveSkill={removeGroupSkill}
                onInstallSkill={handleInstallGroupSkill}
                onUseInChat={handleUseResourceInChat}
                onOpenLocalModels={() => openSettings('providers')}
              />
            )}

          </div>
        </main>
      </div>

      <Sheet open={createGroupOpen} onOpenChange={(open) => { if (!creatingGroup) setCreateGroupOpen(open); }}>
        <SheetContent side="right" className="w-full sm:max-w-[480px]">
          <SheetHeader>
            <SheetTitle>新建组织群聊</SheetTitle>
          </SheetHeader>
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => { event.preventDefault(); void handleCreateGroup(); }}
          >
            <div className="flex-1 px-6 py-6">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="ed-new-group-name">组织群名称</FieldLabel>
                  <Input id="ed-new-group-name" className="h-11 text-[15px]" autoFocus value={newGroup.name} onChange={(event) => setNewGroup({ ...newGroup, name: event.target.value })} placeholder="例如：产品研发协作群" maxLength={120} required />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ed-new-group-ann">群公告（可选）</FieldLabel>
                  <Textarea id="ed-new-group-ann" className="min-h-28 text-[14px]" rows={4} value={newGroup.announcement} onChange={(event) => setNewGroup({ ...newGroup, announcement: event.target.value })} placeholder="本群协作目标或约定" maxLength={500} />
                </Field>
              </FieldGroup>
            </div>
            <SheetFooter>
              <Button type="button" variant="outline" size="lg" onClick={() => setCreateGroupOpen(false)}>取消</Button>
              <Button type="submit" size="lg" disabled={!newGroup.name.trim() || creatingGroup}>
                {creatingGroup && <Spinner data-icon="inline-start" />}
                创建组织群
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>

      {activeGroup && (
        <GroupSettingsDrawer
          open={groupDrawerOpen}
          group={activeGroup}
          modelCount={activeSharedModels.length}
          skillCount={activeSharedSkills.length}
          taskCount={groupTasks.length}
          remoteConnected={isRemoteConnected}
          canManage={canManageActiveGroup}
          isOwner={isOwnerActiveGroup}
          busy={remoteBusy}
          onClose={() => setGroupDrawerOpen(false)}
          onSaveProfile={handleSaveGroupProfile}
          onInvite={handleGroupInvite}
          joinQr={activeGroup ? groupJoinQr[activeGroup.id] : undefined}
          joinQrBusy={groupJoinQrBusy}
          onCreateJoinQr={handleCreateGroupJoinQr}
          joinRequests={activeJoinRequests}
          joinRequestsBusy={groupJoinRequestsBusy}
          onRefreshJoinRequests={handleRefreshGroupJoinRequests}
          onReviewJoinRequest={handleReviewGroupJoinRequest}
          onRemoveMember={handleGroupRemoveMember}
          onChangeRole={handleGroupChangeRole}
          onOpenTab={(nextTab) => { setGroupDrawerOpen(false); setTab(nextTab); }}
        />
      )}

      {editorOpen && (
        <TaskEditorDrawer
          key={`${editingId || 'new'}-${editorInitialStatus}-${editorWorkspaceId}`}
          open={editorOpen}
          task={editingTask}
          initialStatus={editorInitialStatus}
          defaultWorkspaceId={editorWorkspaceId}
          groups={groups}
          localWorkspace={localWorkspace ? { id: localWorkspace.id, name: localWorkspace.name } : null}
          assignees={activeGroup ? activeGroupMembers.map((member) => member.name) : state.members.map((member) => member.name)}
          functionSuggestions={functionSuggestions}
          selfName={selfName}
          workflow={state.taskWorkflow}
          rootPath={rootPath}
          remoteConnected={isRemoteConnected}
          remoteMembers={activeGroup ? activeGroupMembers : remoteMembers}
          noteDraft={editingTask ? (noteDrafts[editingTask.id] || '') : ''}
          onNoteDraftChange={(value) => { if (editingTask) setNoteDrafts((current) => ({ ...current, [editingTask.id]: value })); }}
          onClose={() => { setEditorOpen(false); setEditingId(null); }}
          onSubmit={handleSaveTask}
          canReview={editingTask
            ? isReviewerForTask(editingTask)
            : isTaskReviewer({ workspaceId: editorWorkspaceId }, editorWorkspaceId ? state.cloudWorkspaces.find((ws) => ws.id === editorWorkspaceId) : undefined, reviewerIdentity)}
          canEditContent={editingTask ? canEditTaskContent(editingTask, workspaceOfTask(editingTask), reviewerIdentity) : true}
          onSubmitReview={(taskId) => { handleSubmitTaskReview(taskId); setEditorOpen(false); setEditingId(null); }}
          onReviewDecision={handleReviewDecision}
          onAddNote={(taskId) => { const target = state.tasks.find((item) => item.id === taskId); if (target) void handleAddTaskNote(target); }}
          canSkipReview={editingTask ? canSkipReviewForTask(editingTask, groups, taskViewer) : false}
          onPublishAsSkill={publishTaskAsSkill}
          canPublishAsSkill={canManageGroup(
            (editingTask?.workspaceId || editorWorkspaceId)
              ? groups.find((group) => group.id === (editingTask?.workspaceId || editorWorkspaceId))
              : activeGroup,
            remote.userId,
            remote.role,
            isRemoteConnected,
          )}
          {...(isRemoteConnected && editingTask && canManageTaskWorkspace(editingTask, groups, taskViewer) ? {
            onAssign: async (taskId: string, assigneeId: string, prompt: string, status?: TaskStatus) => {
              try {
                await assignRemoteTask(remote, taskId, assigneeId, prompt, status ? { status } : {});
                await runRemoteSync('pull', undefined, { silent: true });
                notify(status === 'review' ? '任务已指派并移至待审核' : status === 'done' ? '任务已指派并直接完成（免审核）' : '任务已指派给群成员');
              } catch (error) {
                notify(error instanceof Error ? error.message : '指派失败', true);
                throw error;
              }
            },
            onClaim: async (taskId: string) => {
              try {
                await claimRemoteTask(remote, taskId);
                await runRemoteSync('pull', undefined, { silent: true });
                notify('已领取这项任务');
              } catch (error) {
                notify(error instanceof Error ? error.message : '领取失败', true);
              }
            },
          } : {})}
          onExecute={(task) => void executeTask(task)}
        />
      )}
    </div>
  );
}
