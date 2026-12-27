import type { CloudWorkspace, EnterpriseTask, TaskStatus, TaskWorkspaceRef } from './enterpriseStore';

export type GroupPermissionRole = 'owner' | 'admin' | 'member';

export const GROUP_ROLE_OPTIONS = [
  { value: '分管理员', label: '分管理员（拥有总管理员相同功能）' },
  { value: '普通成员', label: '普通成员' },
];

/** 群主/总管理员（本地未连接时本机创建的群主也算）。 */
export function isGroupOwner(
  group: Pick<CloudWorkspace, 'ownerId' | 'owner' | 'role'>,
  userId?: string,
  isRemoteConnected = false,
): boolean {
  if (isRemoteConnected) return group.role === 'owner' || (!!userId && group.ownerId === userId);
  return group.role === 'owner' || group.ownerId === 'local-self' || !group.ownerId;
}

/**
 * 总管理员（群主）与分管理员拥有相同管理功能：
 * 分配/移除分管理员、移除成员、指派任务、免审移至已完成。
 */
export function canManageGroup(
  group: Pick<CloudWorkspace, 'ownerId' | 'role' | 'adminIds' | 'isPersonal'> | null | undefined,
  userId?: string,
  platformRole?: string,
  isRemoteConnected = false,
): boolean {
  if (!group || group.isPersonal) return false;
  if (platformRole === 'admin') return true;
  if (isRemoteConnected) {
    return group.role === 'owner'
      || group.role === 'admin'
      || (!!userId && group.ownerId === userId)
      || (!!userId && !!group.adminIds?.includes(userId));
  }
  return group.role === 'owner'
    || group.role === 'admin'
    || group.ownerId === 'local-self'
    || !group.ownerId
    || (!!userId && !!group.adminIds?.includes(userId));
}

/** 解析直接输入的角色文本：分管理员 / 管理员 / admin / 普通成员 / 成员 等。 */
export function parseGroupRoleInput(input: string): 'admin' | 'member' | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (['分管理员', '子管理员', '副管理员', '管理员', 'admin', 'administrator', 'group-admin'].includes(value)) return 'admin';
  if (['普通成员', '成员', '组员', 'member', 'user'].includes(value)) return 'member';
  return null;
}

export function groupMemberRole(group: Pick<CloudWorkspace, 'ownerId' | 'owner' | 'adminIds'>, memberId: string, memberName?: string): GroupPermissionRole {
  if (memberId === group.ownerId || (!group.ownerId && memberName && memberName === group.owner)) return 'owner';
  return group.adminIds?.includes(memberId) ? 'admin' : 'member';
}

export function groupRoleBadgeLabel(role: GroupPermissionRole): string {
  return role === 'owner' ? '总管理员' : role === 'admin' ? '分管理员' : '普通成员';
}

/**
 * 直接输入成员姓名 / 邮箱 / 账号 ID / 用户 ID 定位群成员。
 * 同名多人时要求改用邮箱或 ID，避免误分配角色。
 */
export function resolveGroupRoleTarget(
  group: Pick<CloudWorkspace, 'members' | 'ownerId' | 'owner'>,
  input: string,
): { memberId?: string; name?: string; error?: string } {
  const query = input.trim().toLowerCase();
  if (!query) return { error: '请输入成员姓名、邮箱或账号 ID' };
  const members = group.members || [];
  const exactById = members.filter((m) =>
    m.id.toLowerCase() === query
    || (m.email && m.email.toLowerCase() === query)
    || (m.accountId && m.accountId.toLowerCase() === query));
  if (exactById.length === 1) return { memberId: exactById[0].id, name: exactById[0].name };
  const byName = members.filter((m) => m.name.trim().toLowerCase() === query);
  if (byName.length > 1) return { error: `存在多个同名成员「${input.trim()}」，请输入对方邮箱或账号 ID` };
  if (byName.length === 1) return { memberId: byName[0].id, name: byName[0].name };
  if (exactById.length > 1) return { error: `匹配到多个成员，请输入完整邮箱或账号 ID` };
  // 群主可能未出现在 members 列表里
  if (group.ownerId && (group.ownerId.toLowerCase() === query || (group.owner || '').toLowerCase() === query)) {
    return { memberId: group.ownerId, name: group.owner };
  }
  return { error: `未在群成员中找到「${input.trim()}」，可先邀请对方入群` };
}

/** 判断当前用户是否可对该任务所在看板执行管理操作（含免审直达已完成）。 */
export function canManageTaskWorkspace(
  task: EnterpriseTask,
  groups: CloudWorkspace[],
  options: { userId?: string; selfName?: string; platformRole?: string; isRemoteConnected?: boolean },
): boolean {
  const { userId, selfName, platformRole, isRemoteConnected = false } = options;
  if (platformRole === 'admin') return true;
  const group = task.workspaceId ? groups.find((item) => item.id === task.workspaceId) : undefined;
  if (group) return canManageGroup(group, userId, platformRole, isRemoteConnected);
  if (!isRemoteConnected) return true;
  // 未归属到具体组织群的本地/个人任务：本机创建者（或自己名下任务）可自行管理。
  return task.assignee === selfName || !task.assigneeId || task.assigneeId === userId;
}

export function isTaskAssignedToSelf(
  task: Pick<EnterpriseTask, 'assignee' | 'assigneeId'>,
  userId?: string,
  selfName?: string,
): boolean {
  if (userId && task.assigneeId) return task.assigneeId === userId;
  return !!selfName && task.assignee === selfName;
}

/**
 * Controls whether the pending-review entry/count is exposed for a task.
 * Review permissions remain separate in isTaskReviewer so group sub-admins
 * keep their existing ability to act on a review card.
 */
export function canDisplayTaskReview(
  task: Pick<EnterpriseTask, 'workspaceId'>,
  workspace: TaskWorkspaceRef,
  viewer: { userId?: string; platformRole?: string; isRemoteConnected?: boolean },
): boolean {
  if (viewer.platformRole === 'admin') return true;
  // Local tasks have no remote team identity and belong to the current user.
  if (!workspace) return viewer.isRemoteConnected === false;
  if (workspace.isPersonal) return viewer.isRemoteConnected === false || (!!viewer.userId && viewer.userId === workspace.ownerId);
  if (workspace.role === 'owner') return true;
  return !!viewer.userId && !!workspace.ownerId && workspace.ownerId === viewer.userId;
}

/** 管理员自己的任务可免审核直接完成。 */
export function canSkipReviewForTask(
  task: EnterpriseTask,
  groups: CloudWorkspace[],
  options: { userId?: string; selfName?: string; platformRole?: string; isRemoteConnected?: boolean },
): boolean {
  if (!canManageTaskWorkspace(task, groups, options)) return false;
  if (task.status === 'done') return false;
  return true;
}

/**
 * Normalize the status selected while creating a task.
 *
 * A regular member may submit a task for review, but only a platform admin,
 * group owner, or group admin may create a group task already marked done.
 * Local and personal tasks retain the existing self-review behavior.
 */
export function normalizeTaskCreationStatus(
  status: TaskStatus,
  workspace: TaskWorkspaceRef,
  viewer: { userId?: string; platformRole?: string; isRemoteConnected?: boolean },
): TaskStatus {
  if (status !== 'done' || !workspace || workspace.isPersonal) return status;
  return canManageGroup(workspace, viewer.userId, viewer.platformRole, viewer.isRemoteConnected) ? status : 'review';
}
