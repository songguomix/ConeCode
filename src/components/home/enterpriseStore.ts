import { normalizeTaskWorkflowSettings, type TaskWorkflowSettings } from './taskAutoRun';

export type { TaskWorkflowSettings } from './taskAutoRun';
export type TaskStatus = 'todo' | 'doing' | 'review' | 'done';
export type TaskPriority = '高' | '中' | '低';

export interface EnterpriseNote {
  id: string;
  body: string;
  authorId?: string;
  authorName?: string;
  createdAt: number;
}

export interface EnterpriseTask {
  id: string;
  title: string;
  prompt: string;
  assignee: string;
  assigneeId?: string;
  assignmentPrompt?: string;
  claimedAt?: number;
  note?: string;
  notes?: EnterpriseNote[];
  functionName: string;
  status: TaskStatus;
  priority: TaskPriority;
  workspaceId?: string;
  /** Absolute path or logical path used as the task's working context. */
  contextPath?: string;
  reviewedBy?: string;
  reviewedById?: string;
  reviewedAt?: number;
  reviewNote?: string;
  updatedAt: number;
}

export interface CloudWorkspace {
  id: string;
  name: string;
  rootPath: string;
  owner: string;
  deviceLabel: string;
  lastSyncedAt: number;
  updatedAt: number;
  ownerId?: string;
  memberIds?: string[];
  adminIds?: string[];
  isPersonal?: boolean;
  role?: 'owner' | 'admin' | 'member';
  announcement?: string;
  createdAt?: number;
  invitedCount?: number;
  /** Number of pending join requests visible to the current group manager. */
  pendingJoinCount?: number;
  joinMethods?: Array<'qr' | 'email' | 'accountId'>;
  members?: Array<{ id: string; name: string; email?: string; accountId?: string }>;
}

export type GroupJoinMethod = 'qr' | 'email' | 'accountId';
export type GroupJoinRequestStatus = 'pending' | 'approved' | 'rejected';

export interface GroupJoinRequest {
  id: string;
  workspaceId: string;
  method: GroupJoinMethod;
  identifier?: string;
  requesterId?: string;
  requesterName: string;
  requesterEmail?: string;
  requesterAccountId?: string;
  status: GroupJoinRequestStatus;
  createdAt: number;
  reviewedAt?: number;
  reviewedBy?: string;
}

export interface GroupResourceRef {
  kind: 'model' | 'skill';
  id: string;
  name: string;
}

export interface GroupMessage {
  id: string;
  /** Stable client event ID used by direct delivery and server bridging. */
  eventId?: string;
  workspaceId: string;
  senderId: string;
  senderName: string;
  body: string;
  kind?: 'text' | 'system' | 'task';
  taskId?: string;
  resourceRef?: GroupResourceRef;
  createdAt: number;
  pending?: boolean;
}

export interface GroupSharedModel {
  id: string;
  workspaceId: string;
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

export interface GroupSharedSkill {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  assignedUserIds: string[];
  createdBy?: string;
  createdByName?: string;
  updatedAt: number;
}

export interface EnterpriseMember {
  id: string;
  name: string;
  role: string;
  color: string;
}

export interface EnterpriseActivity {
  id: string;
  text: string;
  time: number;
}

export interface EnterpriseProfile {
  name: string;
  email: string;
  role: string;
}

export interface EnterpriseState {
  version: 1;
  tasks: EnterpriseTask[];
  cloudTasks: EnterpriseTask[];
  cloudWorkspaces: CloudWorkspace[];
  deletedTasks: Record<string, number>;
  deletedWorkspaceIds: Record<string, number>;
  members: EnterpriseMember[];
  profile: EnterpriseProfile;
  sharedModels: Record<string, boolean>;
  groupMessages: Record<string, GroupMessage[]>;
  /** Durable messages waiting for a server bridge acknowledgement. */
  groupOutbox?: Record<string, GroupMessage[]>;
  groupModels: Record<string, GroupSharedModel[]>;
  groupSkills: Record<string, GroupSharedSkill[]>;
  autoPull: boolean;
  taskWorkflow: TaskWorkflowSettings;
  lastSyncAt: number | null;
  activity: EnterpriseActivity[];
}

export interface RemoteSnapshot {
  tasks: EnterpriseTask[];
  workspaces: CloudWorkspace[];
  messages?: GroupMessage[];
  skills?: GroupSharedSkill[];
  models?: Array<{
    id: string;
    workspaceId?: string;
    name: string;
    provider: string;
    providerType?: string;
    model: string;
    endpoint?: string;
    apiKey?: string;
    enabled?: boolean;
    assignedUserIds?: string[];
    updatedAt?: number;
  }>;
  user?: { id: string; email: string; name: string; accountId?: string; role?: string };
  deletedIds?: Record<string, number>;
  deletedWorkspaceIds?: Record<string, number>;
  connectors?: Array<{
    id: string;
    provider: 'google-drive' | 'github';
    scope: 'user' | 'team';
    workspaceId?: string;
    target: string;
    label?: string;
    status: string;
    updatedAt: number;
  }>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ENTERPRISE_STORAGE_KEY = ['conecode', 'enterprise', 'workspace', 'v1'].join('.');

export const MEMBER_COLORS = ['#99442E', '#28683F', '#855116', '#5C4A3D', '#7A3B4F', '#3E5C58'];

// These entries were only local demonstration data. Keep their identifiers in
// one place so an existing profile cache is cleaned when the app upgrades.
const DISTRIBUTION_TEST_TASK_IDS = new Set(['task-login-states', 'task-workspace-audit']);

function isDistributionTestTask(task: Pick<EnterpriseTask, 'id'>): boolean {
  return DISTRIBUTION_TEST_TASK_IDS.has(task.id);
}

function stripDistributionTestTasks(tasks: EnterpriseTask[]): EnterpriseTask[] {
  return tasks.filter((task) => !isDistributionTestTask(task));
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待开始',
  doing: '进行中',
  review: '待审核',
  done: '已完成',
};

export const NEXT_STATUS: Record<TaskStatus, TaskStatus> = {
  todo: 'doing',
  doing: 'review',
  review: 'done',
  done: 'todo',
};

export interface NewTaskInput {
  title: string;
  prompt: string;
  note?: string;
  assignee: string;
  assigneeId?: string;
  functionName: string;
  priority: TaskPriority;
  workspaceId?: string;
  contextPath?: string;
  status?: TaskStatus;
}

function createSeedState(now: number): EnterpriseState {
  const tasks: EnterpriseTask[] = [
    {
      id: 'task-model-pricing',
      title: '同步共享模型价格配置',
      prompt: '从共享模型配置读取价格与上下文限制，核对成本提示是否准确。',
      assignee: '周宁',
      functionName: '平台工程',
      status: 'todo',
      priority: '中',
      updatedAt: now - 65 * 60_000,
    },
  ];
  const cloudTasks: EnterpriseTask[] = [
    {
      id: 'task-docs-onboarding',
      title: '整理新成员接入文档',
      prompt: '总结环境搭建、共享模型配置和团队任务推送流程，写成一页入门指南。',
      assignee: '林默',
      functionName: '团队协作',
      status: 'doing',
      priority: '低',
      updatedAt: now - 8 * 60_000,
    },
  ];
  return {
    version: 1,
    tasks,
    cloudTasks,
    cloudWorkspaces: [],
    // Keep the removed demo IDs tombstoned so an older synced snapshot cannot
    // restore them after an upgrade.
    deletedTasks: {
      'task-login-states': now,
      'task-workspace-audit': now,
    },
    deletedWorkspaceIds: {},
    members: [
      { id: 'm-self', name: '我', role: '工作区管理员', color: MEMBER_COLORS[0] },
      { id: 'm-seed-0', name: '林默', role: '前端工程', color: MEMBER_COLORS[1] },
      { id: 'm-seed-1', name: '周宁', role: '平台工程', color: MEMBER_COLORS[2] },
      { id: 'm-seed-2', name: '沈乔', role: '产品设计', color: MEMBER_COLORS[3] },
    ],
    profile: { name: '我', email: '', role: '工作区管理员' },
    sharedModels: {},
    groupMessages: {},
    groupOutbox: {},
    groupModels: {},
    groupSkills: {},
    autoPull: false,
    taskWorkflow: normalizeTaskWorkflowSettings(),
    lastSyncAt: null,
    activity: [{ id: `act-init-${now}`, text: '已初始化本地团队工作空间', time: now }],
  };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadEnterpriseState(storage: StorageLike | null = defaultStorage(), now = Date.now()): EnterpriseState {
  try {
    const raw = storage?.getItem(ENTERPRISE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EnterpriseState>;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.tasks) && Array.isArray(parsed.cloudTasks)) {
        const fallback = createSeedState(now);
        const deletedTasks = {
          ...fallback.deletedTasks,
          ...(parsed.deletedTasks && typeof parsed.deletedTasks === 'object' ? parsed.deletedTasks : {}),
        };
        for (const task of [...parsed.tasks, ...parsed.cloudTasks]) {
          if (isDistributionTestTask(task)) deletedTasks[task.id] = Math.max(Number(deletedTasks[task.id]) || 0, now);
        }
        return {
          ...fallback,
          ...parsed,
          tasks: stripDistributionTestTasks(parsed.tasks),
          cloudTasks: stripDistributionTestTasks(parsed.cloudTasks),
          profile: { ...fallback.profile, ...(parsed.profile || {}) },
          members: Array.isArray(parsed.members) && parsed.members.length ? parsed.members : fallback.members,
          activity: Array.isArray(parsed.activity) ? parsed.activity : [],
          sharedModels: parsed.sharedModels && typeof parsed.sharedModels === 'object' ? parsed.sharedModels : {},
          groupMessages: normalizeGroupMessageMap(parsed.groupMessages),
          groupOutbox: normalizeGroupMessageMap(parsed.groupOutbox, true),
          groupModels: parsed.groupModels && typeof parsed.groupModels === 'object' ? parsed.groupModels : {},
          groupSkills: parsed.groupSkills && typeof parsed.groupSkills === 'object' ? parsed.groupSkills : {},
          cloudWorkspaces: Array.isArray(parsed.cloudWorkspaces) ? parsed.cloudWorkspaces : [],
          deletedTasks,
          deletedWorkspaceIds: parsed.deletedWorkspaceIds && typeof parsed.deletedWorkspaceIds === 'object' ? parsed.deletedWorkspaceIds : {},
          taskWorkflow: normalizeTaskWorkflowSettings(parsed.taskWorkflow),
        };
      }
    }
  } catch {
    // Corrupted local cache falls back to a clean workspace.
  }
  return createSeedState(now);
}

export function saveEnterpriseState(state: EnterpriseState, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(ENTERPRISE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage quota or private mode: state still works in memory.
  }
}

let idCounter = 0;
function makeId(prefix: string, now: number): string {
  idCounter = (idCounter + 1) % 100000;
  return `${prefix}-${now.toString(36)}-${idCounter}`;
}

function pushActivity(state: EnterpriseState, text: string, now: number): EnterpriseActivity[] {
  return [{ id: makeId('act', now), text, time: now }, ...state.activity].slice(0, 50);
}

function touchTask(task: EnterpriseTask, now: number): EnterpriseTask {
  return { ...task, updatedAt: Math.max(now, task.updatedAt + 1) };
}

export function addTask(state: EnterpriseState, input: NewTaskInput, now = Date.now()): EnterpriseState {
  const task: EnterpriseTask = {
    id: makeId('task', now),
    title: input.title.trim(),
    prompt: input.prompt.trim(),
    note: input.note?.trim() || '',
    assignee: input.assignee || state.profile.name,
    functionName: input.functionName.trim() || '未分类',
    priority: input.priority,
    status: input.status && STATUS_LABEL[input.status] ? input.status : 'todo',
    updatedAt: now,
  };
  if (input.workspaceId && input.workspaceId !== 'all') task.workspaceId = input.workspaceId;
  const contextPath = input.contextPath?.trim();
  if (contextPath) task.contextPath = contextPath;
  if (input.assigneeId) task.assigneeId = input.assigneeId;
  if (!task.title || !task.prompt) return state;
  return { ...state, tasks: [task, ...state.tasks], activity: pushActivity(state, `创建了任务「${task.title}」`, now) };
}

export function updateTask(state: EnterpriseState, id: string, patch: Partial<NewTaskInput> & Partial<Pick<EnterpriseTask, 'assigneeId' | 'reviewNote'>>, now = Date.now()): EnterpriseState {
  const target = state.tasks.find((task) => task.id === id);
  if (!target) return state;
  const updated = touchTask({ ...target, ...patch }, now);
  if (patch.contextPath !== undefined) {
    const contextPath = patch.contextPath.trim();
    if (contextPath) updated.contextPath = contextPath;
    else delete updated.contextPath;
  }
  if (patch.workspaceId === undefined && target.workspaceId) updated.workspaceId = target.workspaceId;
  return {
    ...state,
    tasks: state.tasks.map((task) => (task.id === id ? updated : task)),
    activity: pushActivity(state, `更新了任务「${updated.title}」`, now),
  };
}

export function setTaskStatus(state: EnterpriseState, id: string, status: TaskStatus, now = Date.now()): EnterpriseState {
  const target = state.tasks.find((task) => task.id === id);
  if (!target || target.status === status) return state;
  const updated = touchTask({ ...target, status }, now);
  return {
    ...state,
    tasks: state.tasks.map((task) => (task.id === id ? updated : task)),
    activity: pushActivity(state, `将「${target.title}」标记为${STATUS_LABEL[status]}`, now),
  };
}

export type TaskWorkspaceRef = Pick<CloudWorkspace, 'ownerId' | 'adminIds' | 'isPersonal' | 'role'> | null | undefined;

/**
 * Group tasks are reviewed by the group organizer/admins (or platform admins).
 * Local/personal tasks outside a group workspace are self-reviewed so solo work is not blocked.
 */
export function isTaskReviewer(
  task: Pick<EnterpriseTask, 'workspaceId'>,
  workspace: TaskWorkspaceRef,
  user: { id?: string; role?: string },
): boolean {
  if (workspace && workspace.isPersonal) return true;
  if (!workspace) return true;
  if (user.role === 'admin') return true;
  if (workspace.role === 'owner' || workspace.role === 'admin') return true;
  const uid = user.id || '';
  if (!uid) return false;
  if (workspace.ownerId && workspace.ownerId === uid) return true;
  return Array.isArray(workspace.adminIds) && workspace.adminIds.includes(uid);
}

/** Tasks awaiting review or already approved (done) are content-locked to reviewers only. */
export function canEditTaskContent(
  task: EnterpriseTask,
  workspace: TaskWorkspaceRef,
  user: { id?: string; role?: string },
): boolean {
  if (task.status === 'review' || task.status === 'done') return isTaskReviewer(task, workspace, user);
  return true;
}

export function submitTaskForReview(state: EnterpriseState, id: string, actor: { name?: string }, now = Date.now()): EnterpriseState {
  const target = state.tasks.find((task) => task.id === id);
  if (!target || (target.status !== 'todo' && target.status !== 'doing')) return state;
  const updated = touchTask({ ...target, status: 'review' as TaskStatus, reviewNote: '', reviewedBy: undefined, reviewedById: undefined, reviewedAt: undefined }, now);
  const actorName = actor.name?.trim() || state.profile.name;
  return {
    ...state,
    tasks: state.tasks.map((task) => (task.id === id ? updated : task)),
    activity: pushActivity(state, `${actorName} 提交了「${target.title}」等待审核`, updated.updatedAt),
  };
}

export function decideTaskReview(
  state: EnterpriseState,
  id: string,
  decision: { approved: boolean; note?: string },
  reviewer: { id?: string; name?: string; role?: string },
  workspace: TaskWorkspaceRef,
  now = Date.now(),
): EnterpriseState {
  const target = state.tasks.find((task) => task.id === id);
  if (!target || !isTaskReviewer(target, workspace, reviewer)) return state;
  if (decision.approved && target.status === 'done') return state;
  if (!decision.approved && target.status !== 'review' && target.status !== 'done') return state;

  const trimmedNote = decision.note?.trim() || '';
  const updated = touchTask({
    ...target,
    status: (decision.approved ? 'done' : 'doing') as TaskStatus,
    reviewedBy: reviewer.name?.trim() || '管理员',
    reviewedById: reviewer.id || '',
    reviewedAt: now,
    reviewNote: decision.approved ? trimmedNote : (trimmedNote || '请根据审核意见修改后重新提交'),
  }, now);
  const actionText = decision.approved ? '审核通过' : '审核退回';
  return {
    ...state,
    tasks: state.tasks.map((task) => (task.id === id ? updated : task)),
    activity: pushActivity(state, `${updated.reviewedBy} ${actionText}了「${target.title}」`, updated.updatedAt),
  };
}

export function removeTask(state: EnterpriseState, id: string, now = Date.now()): EnterpriseState {
  const target = state.tasks.find((task) => task.id === id);
  if (!target) return state;
  return {
    ...state,
    tasks: state.tasks.filter((task) => task.id !== id),
    deletedTasks: { ...state.deletedTasks, [id]: Math.max(now, target.updatedAt + 1) },
    activity: pushActivity(state, `删除了任务「${target.title}」`, now),
  };
}

function taskSignature(task: EnterpriseTask): string {
  return [task.title, task.prompt, task.note || '', JSON.stringify(task.notes || []), task.assignmentPrompt || '', task.assignee, task.functionName, task.priority, task.status, task.workspaceId || '', task.contextPath || '', task.reviewedBy || '', task.reviewedById || '', task.reviewedAt || 0, task.reviewNote || '', task.updatedAt].join('\u0000');
}

function tombstoneFor(tombstones: Record<string, number>, id: string): number {
  const ts = tombstones[id];
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : 0;
}

function isDeletedBy(tombstones: Record<string, number>, task: EnterpriseTask): boolean {
  return tombstoneFor(tombstones, task.id) >= task.updatedAt;
}

export interface SyncDiff {
  toPush: number;
  toPull: number;
}

/** Local diff against the last known remote snapshot (cloudTasks / cloudWorkspaces). */
export function computeSyncDiff(state: Pick<EnterpriseState, 'tasks' | 'cloudTasks' | 'deletedTasks' | 'cloudWorkspaces'> & Partial<Pick<EnterpriseState, 'deletedWorkspaceIds'>>): SyncDiff {
  const localById = new Map(state.tasks.map((task) => [task.id, task]));
  const cloudById = new Map(state.cloudTasks.map((task) => [task.id, task]));
  let toPush = 0;
  let toPull = 0;
  for (const task of state.tasks) {
    if (isDeletedBy(state.deletedTasks || {}, task)) continue;
    const remote = cloudById.get(task.id);
    if (!remote || task.updatedAt > remote.updatedAt || (task.updatedAt === remote.updatedAt && taskSignature(task) !== taskSignature(remote))) {
      toPush += 1;
    }
  }
  for (const [id, ts] of Object.entries(state.deletedTasks || {})) {
    const remote = cloudById.get(id);
    if (remote && ts >= remote.updatedAt) toPush += 1;
  }
  for (const task of state.cloudTasks) {
    const local = localById.get(task.id);
    if (!local && tombstoneFor(state.deletedTasks || {}, task.id) < task.updatedAt) toPull += 1;
    else if (local && task.updatedAt > local.updatedAt) toPull += 1;
  }
  // Workspaces known locally in tasks but never registered in cloudWorkspaces.
  const cloudWsIds = new Set(state.cloudWorkspaces.map((ws) => ws.id));
  const localWsIds = new Set(state.tasks.map((t) => t.workspaceId).filter((id): id is string => !!id));
  for (const wsId of localWsIds) if (!cloudWsIds.has(wsId)) toPush += 1;
  return { toPush, toPull };
}

export function pushToCloud(state: EnterpriseState, now = Date.now()): { state: EnterpriseState; count: number } {
  const { toPush } = computeSyncDiff(state);
  const merged = new Map(state.cloudTasks
    .filter((t) => !isDistributionTestTask(t) && !isDeletedBy(state.deletedTasks, t))
    .map((task) => [task.id, task]));
  for (const task of state.tasks) {
    const remote = merged.get(task.id);
    if (!isDistributionTestTask(task) && !isDeletedBy(state.deletedTasks, task) && (!remote || task.updatedAt > remote.updatedAt || taskSignature(task) !== taskSignature(remote))) {
      merged.set(task.id, { ...task });
    }
  }
  const next: EnterpriseState = {
    ...state,
    cloudTasks: [...merged.values()],
    lastSyncAt: now,
    activity: pushActivity(state, toPush > 0 ? `推送了 ${toPush} 项变更到团队空间` : '团队空间已是最新', now),
  };
  return { state: next, count: toPush };
}

export function pullFromCloud(state: EnterpriseState, now = Date.now()): { state: EnterpriseState; count: number } {
  const { toPull } = computeSyncDiff(state);
  const localById = new Map(state.tasks.map((task) => [task.id, task]));
  const addedIds: string[] = [];
  for (const task of state.cloudTasks) {
    if (isDistributionTestTask(task) || isDeletedBy(state.deletedTasks, task)) continue;
    const local = localById.get(task.id);
    if (!local) { localById.set(task.id, { ...task }); addedIds.push(task.id); }
    else if (task.updatedAt > local.updatedAt) localById.set(task.id, { ...task });
  }
  const ordered = state.tasks.map((task) => localById.get(task.id)!);
  const added = addedIds.map((id) => localById.get(id)!);
  const next: EnterpriseState = {
    ...state,
    tasks: [...ordered.filter(Boolean), ...added.filter((task) => !ordered.some((o) => o.id === task.id))],
    lastSyncAt: now,
    activity: pushActivity(state, toPull > 0 ? `从团队空间拉取了 ${toPull} 项任务更新` : '团队空间暂无需要拉取的新更新', now),
  };
  return { state: next, count: toPull };
}

export function mergeGroupMessages(current: GroupMessage[] = [], incoming: GroupMessage[] = []): GroupMessage[] {
  const byId = new Map<string, GroupMessage>();
  for (const message of [...current, ...incoming]) {
    if (!message || !message.id || !message.workspaceId || typeof message.body !== 'string') continue;
    const key = message.eventId ? `event:${message.eventId}` : `id:${message.id}`;
    const existing = byId.get(key);
    if (!existing || (existing.pending && !message.pending) || message.createdAt >= existing.createdAt) {
      byId.set(key, { ...message, body: message.body.slice(0, 4000) });
    }
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-500);
}

/** Drop malformed local-cache entries before they reach UI and sync loops. */
function normalizeGroupMessageMap(value: unknown, forcePending = false): Record<string, GroupMessage[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, GroupMessage[]> = {};
  for (const [workspaceId, messages] of Object.entries(value)) {
    if (!workspaceId || !Array.isArray(messages)) continue;
    const merged = mergeGroupMessages([], (messages as GroupMessage[]).filter((message) => message?.workspaceId === workspaceId));
    result[workspaceId] = forcePending
      ? merged.map((message) => ({ ...message, pending: true }))
      : merged;
  }
  return result;
}

export function queueGroupBridgeMessage(state: EnterpriseState, message: GroupMessage): EnterpriseState {
  if (!message.workspaceId || !message.id) return state;
  const current = state.groupOutbox?.[message.workspaceId] || [];
  const key = message.eventId || message.id;
  if (current.some((item) => (item.eventId || item.id) === key)) return state;
  return {
    ...state,
    groupOutbox: {
      ...(state.groupOutbox || {}),
      [message.workspaceId]: [...current, { ...message, pending: true }].slice(-500),
    },
  };
}

export function acknowledgeGroupBridgeMessage(state: EnterpriseState, workspaceId: string, eventId: string): EnterpriseState {
  const current = state.groupOutbox?.[workspaceId] || [];
  if (!current.length) return state;
  const remaining = current.filter((item) => (item.eventId || item.id) !== eventId);
  const nextOutbox = { ...(state.groupOutbox || {}) };
  if (remaining.length) nextOutbox[workspaceId] = remaining;
  else delete nextOutbox[workspaceId];
  return {
    ...state,
    groupOutbox: nextOutbox,
  };
}

export function mergeIncomingGroupMessages(state: EnterpriseState, messages: GroupMessage[]): EnterpriseState {
  if (!Array.isArray(messages) || !messages.length) return state;
  const byWorkspace = new Map<string, GroupMessage[]>();
  for (const message of messages) {
    if (!message?.workspaceId || !message.id) continue;
    byWorkspace.set(message.workspaceId, [...(byWorkspace.get(message.workspaceId) || []), message]);
  }
  const nextMessages = { ...state.groupMessages };
  for (const [workspaceId, batch] of byWorkspace) {
    nextMessages[workspaceId] = mergeGroupMessages(state.groupMessages[workspaceId] || [], batch);
  }
  return { ...state, groupMessages: nextMessages };
}

export function appendLocalGroupMessage(state: EnterpriseState, message: GroupMessage): EnterpriseState {
  const current = state.groupMessages[message.workspaceId] || [];
  return {
    ...state,
    groupMessages: {
      ...state.groupMessages,
      [message.workspaceId]: mergeGroupMessages(current, [message]),
    },
  };
}

export function createLocalGroup(
  state: EnterpriseState,
  input: { name: string; announcement?: string; ownerId?: string; ownerName?: string; ownerEmail?: string },
  now = Date.now(),
): { state: EnterpriseState; group: CloudWorkspace } {
  const name = input.name.trim().slice(0, 120);
  const ownerId = input.ownerId || 'local-self';
  const ownerName = (input.ownerName || state.profile.name || '我').trim();
  const id = `ws-group-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const group: CloudWorkspace = {
    id,
    name: name || '未命名组织群',
    rootPath: '',
    owner: ownerName,
    deviceLabel: '组织群聊',
    announcement: (input.announcement || '').trim().slice(0, 500) || '在这个群里同步进展、共享模型与 Skill。',
    ownerId,
    memberIds: [ownerId],
    adminIds: [],
    isPersonal: false,
    role: 'owner',
    createdAt: now,
    lastSyncedAt: now,
    updatedAt: now,
    members: [{ id: ownerId, name: ownerName, ...(input.ownerEmail ? { email: input.ownerEmail } : {}) }],
  };
  const next: EnterpriseState = {
    ...state,
    cloudWorkspaces: [group, ...state.cloudWorkspaces],
    activity: pushActivity(state, `创建了组织群「${group.name}」`, now),
  };
  return {
    group,
    state: appendLocalGroupMessage(next, {
      id: `msg-welcome-${now.toString(36)}`,
      workspaceId: group.id,
      senderId: '',
      senderName: '群助手',
      body: `${ownerName} 创建了组织群「${group.name}」。你可以邀请成员进群，并在共享面板里配置模型和 Skill。`,
      kind: 'system',
      createdAt: now,
    }),
  };
}

export function updateLocalGroup(
  state: EnterpriseState,
  workspaceId: string,
  patch: Partial<Pick<CloudWorkspace, 'name' | 'announcement' | 'members' | 'memberIds' | 'adminIds'>>,
  now = Date.now(),
): EnterpriseState {
  return {
    ...state,
    cloudWorkspaces: state.cloudWorkspaces.map((ws) => ws.id === workspaceId ? { ...ws, ...patch, updatedAt: now } : ws),
  };
}

export function setLocalGroupMemberRole(
  state: EnterpriseState,
  workspaceId: string,
  memberId: string,
  role: 'admin' | 'member',
  now = Date.now(),
): EnterpriseState {
  const ws = state.cloudWorkspaces.find((item) => item.id === workspaceId);
  if (!ws || memberId === ws.ownerId) return state;
  const memberIds = ws.memberIds?.includes(memberId) ? ws.memberIds : [...(ws.memberIds || []), memberId];
  const adminIds = role === 'admin'
    ? Array.from(new Set([...(ws.adminIds || []), memberId]))
    : (ws.adminIds || []).filter((id) => id !== memberId);
  return updateLocalGroup(state, workspaceId, { memberIds, adminIds }, now);
}

export function removeLocalGroupMember(
  state: EnterpriseState,
  workspaceId: string,
  memberId: string,
  now = Date.now(),
): EnterpriseState {
  const ws = state.cloudWorkspaces.find((item) => item.id === workspaceId);
  if (!ws || !memberId || memberId === ws.ownerId) return state;
  const removedName = (ws.members || []).find((member) => member.id === memberId)?.name || memberId;
  const members = (ws.members || []).filter((member) => member.id !== memberId);
  const memberIds = (ws.memberIds || []).filter((id) => id !== memberId);
  const adminIds = (ws.adminIds || []).filter((id) => id !== memberId);
  const next = updateLocalGroup(state, workspaceId, { members, memberIds, adminIds }, now);
  return appendLocalGroupMessage(next, {
    id: `msg-remove-${now.toString(36)}-${memberId}`,
    workspaceId,
    senderId: '',
    senderName: '群助手',
    body: `成员 ${removedName} 已被移出群聊`,
    kind: 'system',
    createdAt: now,
  });
}

/** Remove a local group and all group-scoped cached records after dissolution. */
export function dissolveLocalGroup(
  state: EnterpriseState,
  workspaceId: string,
  now = Date.now(),
): EnterpriseState {
  const group = state.cloudWorkspaces.find((workspace) => workspace.id === workspaceId);
  if (!group) return state;
  const nextMessages = { ...state.groupMessages };
  const nextModels = { ...state.groupModels };
  const nextSkills = { ...state.groupSkills };
  const nextOutbox = { ...(state.groupOutbox || {}) };
  delete nextMessages[workspaceId];
  delete nextModels[workspaceId];
  delete nextSkills[workspaceId];
  delete nextOutbox[workspaceId];
  return {
    ...state,
    cloudWorkspaces: state.cloudWorkspaces.filter((workspace) => workspace.id !== workspaceId),
    tasks: state.tasks.filter((task) => task.workspaceId !== workspaceId),
    cloudTasks: state.cloudTasks.filter((task) => task.workspaceId !== workspaceId),
    groupMessages: nextMessages,
    groupModels: nextModels,
    groupSkills: nextSkills,
    groupOutbox: nextOutbox,
    activity: pushActivity(state, `解散了组织群「${group.name}」`, now),
  };
}

/** Clear account-owned collaboration data when a cloud account signs out. */
export function clearAccountScopedEnterpriseState(state: EnterpriseState, now = Date.now()): EnterpriseState {
  const hasAccountData = state.cloudWorkspaces.length > 0
    || state.cloudTasks.length > 0
    || state.tasks.some((task) => !!task.workspaceId)
    || Object.keys(state.groupMessages).length > 0
    || Object.keys(state.groupOutbox || {}).length > 0
    || Object.keys(state.groupModels).length > 0
    || Object.keys(state.groupSkills).length > 0;
  if (!hasAccountData) return state;
  return {
    ...state,
    tasks: state.tasks.filter((task) => !task.workspaceId),
    cloudTasks: [],
    cloudWorkspaces: [],
    deletedTasks: {},
    deletedWorkspaceIds: {},
    members: [{ id: 'm-self', name: state.profile.name || '我', role: state.profile.role || '工作区管理员', color: MEMBER_COLORS[0] }],
    sharedModels: {},
    groupMessages: {},
    groupOutbox: {},
    groupModels: {},
    groupSkills: {},
    activity: pushActivity(state, '已退出云端账号，清理账号群组数据', now),
  };
}

export function upsertGroupModel(state: EnterpriseState, model: GroupSharedModel): EnterpriseState {
  const list = state.groupModels[model.workspaceId] || [];
  return {
    ...state,
    groupModels: {
      ...state.groupModels,
      [model.workspaceId]: [model, ...list.filter((item) => item.id !== model.id)],
    },
  };
}

export function upsertGroupSkill(state: EnterpriseState, skill: GroupSharedSkill): EnterpriseState {
  const list = state.groupSkills[skill.workspaceId] || [];
  return {
    ...state,
    groupSkills: {
      ...state.groupSkills,
      [skill.workspaceId]: [skill, ...list.filter((item) => item.id !== skill.id)],
    },
  };
}

export function removeGroupResource(state: EnterpriseState, kind: 'model' | 'skill', workspaceId: string, id: string): EnterpriseState {
  if (kind === 'model') {
    return { ...state, groupModels: { ...state.groupModels, [workspaceId]: (state.groupModels[workspaceId] || []).filter((item) => item.id !== id) } };
  }
  return { ...state, groupSkills: { ...state.groupSkills, [workspaceId]: (state.groupSkills[workspaceId] || []).filter((item) => item.id !== id) } };
}

export function workspaceIdForPath(rootPath: string): string {
  const normalized = rootPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  let hash = 5381;
  for (let i = 0; i < normalized.length; i++) hash = ((hash * 33) ^ normalized.charCodeAt(i)) >>> 0;
  return `ws-${hash.toString(36)}`;
}

export function workspaceNameFromPath(rootPath: string): string {
  return rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath || '工作区';
}

export function buildLocalWorkspace(rootPath: string, owner: string, now = Date.now()): CloudWorkspace {
  return {
    id: workspaceIdForPath(rootPath),
    name: workspaceNameFromPath(rootPath),
    rootPath,
    owner,
    deviceLabel: 'ConeCode 桌面端',
    lastSyncedAt: now,
    updatedAt: now,
  };
}

/** Merge a canonical snapshot from the server into local state without losing local changes or tombstones. */
export function applyRemoteSync(
  state: EnterpriseState,
  snapshot: RemoteSnapshot,
  now = Date.now(),
  options?: { silent?: boolean; authoritativeWorkspaces?: boolean },
): EnterpriseState {
  const deletedTasks = { ...state.deletedTasks };
  const deletedWorkspaceIds = { ...state.deletedWorkspaceIds };
  for (const [id, ts] of Object.entries(snapshot.deletedIds || {})) {
    if (typeof ts === 'number' && Number.isFinite(ts) && (deletedTasks[id] || 0) < ts) deletedTasks[id] = ts;
  }
  for (const [id, ts] of Object.entries(snapshot.deletedWorkspaceIds || {})) {
    if (typeof ts === 'number' && Number.isFinite(ts) && (deletedWorkspaceIds[id] || 0) < ts) deletedWorkspaceIds[id] = ts;
  }

  const mergedTasks = new Map<string, EnterpriseTask>();
  for (const task of state.tasks) if (!isDistributionTestTask(task) && !isDeletedBy(deletedTasks, task)) mergedTasks.set(task.id, task);
  for (const task of snapshot.tasks) {
    if (isDistributionTestTask(task)) {
      deletedTasks[task.id] = Math.max(Number(deletedTasks[task.id]) || 0, now);
      continue;
    }
    if (isDeletedBy(deletedTasks, task)) continue;
    const local = mergedTasks.get(task.id);
    if (!local || task.updatedAt > local.updatedAt || (task.updatedAt === local.updatedAt && taskSignature(task) >= taskSignature(local))) {
      mergedTasks.set(task.id, task);
    }
  }

  const wsMap = new Map<string, CloudWorkspace>();
  for (const ws of state.cloudWorkspaces) if ((deletedWorkspaceIds[ws.id] || 0) < ws.updatedAt) wsMap.set(ws.id, ws);
  for (const ws of snapshot.workspaces) {
    if ((deletedWorkspaceIds[ws.id] || 0) >= ws.updatedAt) continue;
    const existing = wsMap.get(ws.id);
    if (!existing || ws.updatedAt >= existing.updatedAt) wsMap.set(ws.id, { ...ws, lastSyncedAt: Math.max(ws.lastSyncedAt, existing?.lastSyncedAt || 0) });
    else if (ws.lastSyncedAt > existing.lastSyncedAt) wsMap.set(ws.id, { ...existing, lastSyncedAt: ws.lastSyncedAt });
  }

  let next: EnterpriseState = {
    ...state,
    tasks: [...mergedTasks.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    cloudTasks: snapshot.tasks.filter((task) => !isDistributionTestTask(task) && !isDeletedBy(deletedTasks, task)),
    cloudWorkspaces: [...wsMap.values()].sort((a, b) => b.lastSyncedAt - a.lastSyncedAt),
    groupModels: { ...state.groupModels },
    groupSkills: { ...state.groupSkills },
    deletedTasks,
    deletedWorkspaceIds,
    lastSyncAt: now,
    activity: options?.silent
      ? state.activity
      : pushActivity(state, `已从云端同步 ${snapshot.workspaces.length} 个工作区、${snapshot.tasks.length} 项任务`, now),
  };

  // E2E snapshots are decrypted on the client, so the server cannot apply the
  // per-member resource filter used by the plain sync endpoint. Apply the same
  // visibility rule here before group models and skills enter local state.
  // This also removes a resource that was previously cached after its scope is
  // narrowed by a group manager.
  const visibleWorkspaceIds = options?.authoritativeWorkspaces
    ? new Set(snapshot.workspaces.map((workspace) => workspace.id))
    : null;
  const viewerId = typeof snapshot.user?.id === 'string' ? snapshot.user.id : '';
  const visibleWorkspaceMap = new Map(snapshot.workspaces.map((workspace) => [workspace.id, workspace]));
  const resourceVisibleToViewer = (resource: { workspaceId?: string; enabled?: boolean; assignedUserIds?: string[] }) => {
    if (!resource.workspaceId) return false;
    if (visibleWorkspaceIds && !visibleWorkspaceIds.has(resource.workspaceId)) return false;
    // Older local snapshots and unit-test fixtures do not carry user metadata.
    // Keep their historical merge behavior while real remote snapshots always
    // include the authenticated user.
    if (!viewerId) return true;
    const workspace = visibleWorkspaceMap.get(resource.workspaceId);
    const manager = snapshot.user?.role === 'admin'
      || workspace?.ownerId === viewerId
      || workspace?.adminIds?.includes(viewerId);
    if (manager) return true;
    if (resource.enabled === false) return false;
    const assigned = Array.isArray(resource.assignedUserIds) ? resource.assignedUserIds : [];
    return !assigned.length || assigned.includes(viewerId);
  };
  const incomingModels = Array.isArray(snapshot.models)
    ? snapshot.models.filter(resourceVisibleToViewer)
    : [];
  const incomingSkills = Array.isArray(snapshot.skills)
    ? snapshot.skills.filter(resourceVisibleToViewer)
    : [];
  if (options?.authoritativeWorkspaces && Array.isArray(snapshot.models)) {
    const visibleModelKeys = new Set(incomingModels.map((model) => `${model.workspaceId}\u0000${model.id}`));
    next.groupModels = Object.fromEntries(
      Object.entries(next.groupModels).map(([workspaceId, models]) => [
        workspaceId,
        models.filter((model) => visibleModelKeys.has(`${workspaceId}\u0000${model.id}`)),
      ]),
    );
  }
  if (options?.authoritativeWorkspaces && Array.isArray(snapshot.skills)) {
    const visibleSkillKeys = new Set(incomingSkills.map((skill) => `${skill.workspaceId}\u0000${skill.id}`));
    next.groupSkills = Object.fromEntries(
      Object.entries(next.groupSkills).map(([workspaceId, skills]) => [
        workspaceId,
        skills.filter((skill) => visibleSkillKeys.has(`${workspaceId}\u0000${skill.id}`)),
      ]),
    );
  }

  // A remote snapshot is the complete visibility boundary for the signed-in
  // account. When requested by the session sync path, remove local records
  // for workspaces that are no longer visible (for example after leaving a
  // group or switching account). Local/offline callers keep the historical
  // merge behavior unless they opt into this authoritative mode.
  if (visibleWorkspaceIds) {
    next.cloudWorkspaces = next.cloudWorkspaces.filter((workspace) => visibleWorkspaceIds.has(workspace.id));
    next.tasks = next.tasks.filter((task) => !task.workspaceId || visibleWorkspaceIds.has(task.workspaceId));
    next.cloudTasks = next.cloudTasks.filter((task) => !task.workspaceId || visibleWorkspaceIds.has(task.workspaceId));
    next.groupModels = Object.fromEntries(
      Object.entries(next.groupModels).filter(([workspaceId]) => visibleWorkspaceIds.has(workspaceId)),
    );
    next.groupSkills = Object.fromEntries(
      Object.entries(next.groupSkills).filter(([workspaceId]) => visibleWorkspaceIds.has(workspaceId)),
    );
    next.groupMessages = Object.fromEntries(
      Object.entries(next.groupMessages).filter(([workspaceId]) => visibleWorkspaceIds.has(workspaceId)),
    );
    next.groupOutbox = Object.fromEntries(
      Object.entries(next.groupOutbox || {}).filter(([workspaceId]) => visibleWorkspaceIds.has(workspaceId)),
    );
    // Models and skills are complete collections in the current sync
    // protocol. Clear each visible workspace before applying the snapshot so
    // resources removed remotely do not remain in the picker. Keep the cache
    // when an older endpoint omits a collection entirely.
    if (Array.isArray(snapshot.models)) {
      for (const workspaceId of visibleWorkspaceIds) delete next.groupModels[workspaceId];
    }
    if (Array.isArray(snapshot.skills)) {
      for (const workspaceId of visibleWorkspaceIds) delete next.groupSkills[workspaceId];
    }
  }
  for (const model of incomingModels) {
    if (model.workspaceId) {
      next = upsertGroupModel(next, model as GroupSharedModel);
    }
  }
  for (const skill of incomingSkills) {
    if (skill.workspaceId) {
      next = upsertGroupSkill(next, skill);
    }
  }
  if (Array.isArray(snapshot.messages) && snapshot.messages.length) {
    const visibleMessages = visibleWorkspaceIds
      ? snapshot.messages.filter((message) => visibleWorkspaceIds.has(message.workspaceId))
      : snapshot.messages;
    next = mergeIncomingGroupMessages(next, visibleMessages);
  }
  return next;
}

export function importTasksBundle(state: EnterpriseState, incoming: unknown, now = Date.now()): { state: EnterpriseState; count: number } {
  if (!Array.isArray(incoming)) return { state, count: 0 };
  const valid = incoming.filter((item): item is EnterpriseTask => (
    !!item && typeof item === 'object'
    && typeof (item as EnterpriseTask).id === 'string'
    && typeof (item as EnterpriseTask).title === 'string'
    && typeof (item as EnterpriseTask).prompt === 'string'
  ));
  const byId = new Map(state.tasks.map((task) => [task.id, task]));
  let changed = 0;
  for (const task of valid) {
    if (isDistributionTestTask(task)) continue;
    if (isDeletedBy(state.deletedTasks, task)) continue;
    const local = byId.get(task.id);
    const status: TaskStatus = task.status === 'doing' || task.status === 'done' || task.status === 'review' ? task.status : 'todo';
    const normalized: EnterpriseTask = {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      note: typeof task.note === 'string' ? task.note : '',
      ...(Array.isArray(task.notes) ? { notes: task.notes.filter((note) => note && typeof note.body === 'string').slice(-200) } : {}),
      assignee: typeof task.assignee === 'string' && task.assignee ? task.assignee : state.profile.name,
      functionName: typeof task.functionName === 'string' && task.functionName ? task.functionName : '未分类',
      status,
      priority: task.priority === '高' || task.priority === '低' ? task.priority : '中',
      updatedAt: typeof task.updatedAt === 'number' ? task.updatedAt : now,
      ...(task.workspaceId ? { workspaceId: task.workspaceId } : {}),
      ...(typeof task.contextPath === 'string' && task.contextPath.trim() ? { contextPath: task.contextPath.trim() } : {}),
      ...(typeof task.assignmentPrompt === 'string' ? { assignmentPrompt: task.assignmentPrompt } : {}),
    };
    if (!local || normalized.updatedAt > local.updatedAt) {
      byId.set(task.id, normalized);
      changed += 1;
    }
  }
  if (!changed) return { state, count: 0 };
  const mergedIds = new Set(state.tasks.map((task) => task.id));
  const added = [...byId.values()].filter((task) => !mergedIds.has(task.id));
  const updatedList = state.tasks.map((task) => byId.get(task.id)!);
  return {
    state: {
      ...state,
      tasks: [...added, ...updatedList],
      activity: pushActivity(state, `导入了 ${changed} 项团队任务`, now),
    },
    count: changed,
  };
}

export function toggleSharedModel(state: EnterpriseState, key: string): EnterpriseState {
  return { ...state, sharedModels: { ...state.sharedModels, [key]: !state.sharedModels[key] } };
}

export function setAutoPull(state: EnterpriseState, enabled: boolean): EnterpriseState {
  return { ...state, autoPull: enabled };
}

export function setTaskWorkflow(state: EnterpriseState, patch: Partial<TaskWorkflowSettings>): EnterpriseState {
  return { ...state, taskWorkflow: normalizeTaskWorkflowSettings({ ...state.taskWorkflow, ...patch }) };
}

export function appendTaskNote(state: EnterpriseState, taskId: string, body: string, authorName = state.profile.name, now = Date.now()): EnterpriseState {
  const clean = body.trim();
  const target = state.tasks.find((task) => task.id === taskId);
  if (!clean || !target) return state;
  const entry = {
    id: `note-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    body: clean,
    authorName,
    createdAt: now,
  };
  const notes = [...(target.notes || []), entry].slice(-200);
  const updated = touchTask({ ...target, notes }, now);
  return { ...state, tasks: state.tasks.map((task) => (task.id === taskId ? updated : task)) };
}

export function saveProfile(state: EnterpriseState, profile: EnterpriseProfile, now = Date.now()): EnterpriseState {
  const name = profile.name.trim() || '我';
  const previousSelf = state.profile.name;
  const members = state.members.map((m) => (m.name === previousSelf ? { ...m, name, role: profile.role } : m));
  const tasks = state.tasks.map((task) => (task.assignee === previousSelf ? touchTask({ ...task, assignee: name }, now) : task));
  return {
    ...state,
    profile: { name, email: profile.email.trim(), role: profile.role },
    members,
    tasks,
    activity: pushActivity(state, '更新了账号资料', now),
  };
}

export function addMember(state: EnterpriseState, nameInput: string, roleInput: string, now = Date.now()): EnterpriseState {
  const name = nameInput.trim();
  if (!name || state.members.some((m) => m.name === name)) return state;
  const color = MEMBER_COLORS[state.members.length % MEMBER_COLORS.length];
  const member: EnterpriseMember = { id: makeId('m', now), name, role: roleInput.trim() || '团队成员', color };
  return {
    ...state,
    members: [...state.members, member],
    activity: pushActivity(state, `添加了团队成员「${name}」`, now),
  };
}

export function removeMember(state: EnterpriseState, id: string, now = Date.now()): EnterpriseState {
  const target = state.members.find((m) => m.id === id);
  if (!target || target.name === state.profile.name) return state;
  return {
    ...state,
    members: state.members.filter((m) => m.id !== id),
    activity: pushActivity(state, `移除了成员「${target.name}」`, now),
  };
}

export function memberInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  if (/^[A-Za-z]/.test(trimmed)) {
    const parts = trimmed.split(/\s+/);
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
  }
  return trimmed.slice(0, 1);
}

export function memberColor(name: string, members: EnterpriseMember[]): string {
  const found = members.find((m) => m.name === name);
  if (found) return found.color;
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return MEMBER_COLORS[hash % MEMBER_COLORS.length];
}
