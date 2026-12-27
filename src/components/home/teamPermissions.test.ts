import { describe, expect, it } from 'vitest';
import type { CloudWorkspace, EnterpriseState, EnterpriseTask } from './enterpriseStore';
import { createLocalGroup, removeLocalGroupMember, setLocalGroupMemberRole } from './enterpriseStore';
import {
  canDisplayTaskReview,
  canManageGroup,
  canSkipReviewForTask,
  groupMemberRole,
  groupRoleBadgeLabel,
  normalizeTaskCreationStatus,
  parseGroupRoleInput,
  resolveGroupRoleTarget,
} from './teamPermissions';

const baseGroup: CloudWorkspace = {
  id: 'ws-g1',
  name: '研发团队',
  rootPath: '',
  deviceLabel: '组织群聊',
  lastSyncedAt: 100,
  owner: '张三',
  ownerId: 'u-owner',
  memberIds: ['u-owner', 'u-sub', 'u-m1', 'u-m2'],
  adminIds: ['u-sub'],
  role: 'member',
  members: [
    { id: 'u-owner', name: '张三', email: 'owner@a.com' },
    { id: 'u-sub', name: '李四', email: 'sub@a.com', accountId: 'lisi' },
    { id: 'u-m1', name: '王五' },
    { id: 'u-m2', name: '王五' },
  ],
  updatedAt: 100,
};

describe('teamPermissions', () => {
  it('parses direct-input role text and rejects unknown roles', () => {
    expect(parseGroupRoleInput('分管理员')).toBe('admin');
    expect(parseGroupRoleInput(' 管理员 ')).toBe('admin');
    expect(parseGroupRoleInput('admin')).toBe('admin');
    expect(parseGroupRoleInput('普通成员')).toBe('member');
    expect(parseGroupRoleInput('成员')).toBe('member');
    expect(parseGroupRoleInput('')).toBeNull();
    expect(parseGroupRoleInput('架构师')).toBeNull();
  });

  it('resolves direct-input member targets by name, email, accountId or ID and guards duplicates/owner', () => {
    expect(resolveGroupRoleTarget(baseGroup, '李四').memberId).toBe('u-sub');
    expect(resolveGroupRoleTarget(baseGroup, 'SUB@A.COM').memberId).toBe('u-sub');
    expect(resolveGroupRoleTarget(baseGroup, 'lisi').memberId).toBe('u-sub');
    expect(resolveGroupRoleTarget(baseGroup, 'u-m1').memberId).toBe('u-m1');
    expect(resolveGroupRoleTarget(baseGroup, '王五').error).toContain('同名');
    expect(resolveGroupRoleTarget(baseGroup, '不存在的人').error).toContain('未在群成员中找到');
  });

  it('treats owner (总管理员) and sub-admin (分管理员) as equally capable managers', () => {
    const connectedOwner = { ...baseGroup, role: 'owner' as const };
    expect(canManageGroup(connectedOwner, 'u-owner', 'member', true)).toBe(true);
    expect(canManageGroup({ ...baseGroup, role: 'admin' as const }, 'u-sub', 'member', true)).toBe(true);
    expect(canManageGroup({ ...baseGroup, adminIds: ['u-m1'] }, 'u-m1', 'member', true)).toBe(true);
    expect(canManageGroup(baseGroup, 'u-m1', 'member', true)).toBe(false);
    expect(groupMemberRole(baseGroup, 'u-owner')).toBe('owner');
    expect(groupRoleBadgeLabel(groupMemberRole(baseGroup, 'u-sub'))).toBe('分管理员');
    expect(groupRoleBadgeLabel(groupMemberRole(baseGroup, 'u-owner'))).toBe('总管理员');
  });

  it('allows admins to move tasks straight to done without review, while regular members cannot skip', () => {
    const task: EnterpriseTask = { id: 't1', title: '任务', prompt: 'p', note: '', assignee: '李四', assigneeId: 'u-sub', functionName: '研发', status: 'doing', priority: '中', workspaceId: 'ws-g1', updatedAt: 1 };
    const opts = { userId: 'u-sub', selfName: '李四', platformRole: 'member', isRemoteConnected: true };
    expect(canSkipReviewForTask(task, [baseGroup], opts)).toBe(true);
    expect(canSkipReviewForTask(task, [baseGroup], { ...opts, userId: 'u-m1', selfName: '王五' })).toBe(false);
  });

  it('clamps a regular member creating from the done column to review', () => {
    expect(normalizeTaskCreationStatus('done', baseGroup, {
      userId: 'u-m1', platformRole: 'member', isRemoteConnected: true,
    })).toBe('review');
    expect(normalizeTaskCreationStatus('done', baseGroup, {
      userId: 'u-owner', platformRole: 'member', isRemoteConnected: true,
    })).toBe('done');
    expect(normalizeTaskCreationStatus('done', baseGroup, {
      userId: 'u-m1', platformRole: 'admin', isRemoteConnected: true,
    })).toBe('done');
  });

  it('shows pending review only to platform admins and team owners', () => {
    const ownerGroup = { ...baseGroup, role: 'owner' as const };
    const task = { workspaceId: baseGroup.id };
    expect(canDisplayTaskReview(task, ownerGroup, { userId: 'u-owner', platformRole: 'member', isRemoteConnected: true })).toBe(true);
    expect(canDisplayTaskReview(task, baseGroup, { userId: 'u-owner', platformRole: 'member', isRemoteConnected: true })).toBe(true);
    expect(canDisplayTaskReview(task, baseGroup, { userId: 'u-sub', platformRole: 'member', isRemoteConnected: true })).toBe(false);
    expect(canDisplayTaskReview(task, baseGroup, { userId: 'u-m1', platformRole: 'admin', isRemoteConnected: true })).toBe(true);
    expect(canDisplayTaskReview(task, baseGroup, { userId: 'u-m1', platformRole: 'member', isRemoteConnected: true })).toBe(false);
    expect(canDisplayTaskReview({ workspaceId: undefined }, undefined, { platformRole: 'member', isRemoteConnected: false })).toBe(true);
  });

  it('updates local adminIds and cleans memberIds/adminIds/members on removal without removing owner', () => {
    const { state } = createLocalGroup({ cloudWorkspaces: [], groupMessages: {}, profile: { name: '我', email: '', role: '' }, activity: [], tasks: [] } as unknown as EnterpriseState, {
      name: '本机组', ownerId: 'local-self', ownerName: '我',
    });
    const group = state.cloudWorkspaces[0];
    const member = { id: 'm-bob', name: '小博' };
    const withMember = {
      ...state,
      cloudWorkspaces: [{ ...group, members: [...(group.members || []), member], memberIds: [group.ownerId!, member.id] }],
    };
    const promoted = setLocalGroupMemberRole(withMember, group.id, member.id, 'admin', 200);
    expect(promoted.cloudWorkspaces[0].adminIds).toEqual([member.id]);

    const removed = removeLocalGroupMember(promoted, group.id, member.id, 300);
    const after = removed.cloudWorkspaces[0];
    expect(after.adminIds).toEqual([]);
    expect(after.memberIds).toEqual(['local-self']);
    expect(after.members?.some((m) => m.id === member.id)).toBe(false);

    const ownerProtected = removeLocalGroupMember(removed, group.id, 'local-self', 400);
    expect(ownerProtected.cloudWorkspaces[0].memberIds).toEqual(['local-self']);
  });
});
