import { describe, expect, it } from 'vitest';
import {
  ENTERPRISE_STORAGE_KEY,
  addMember,
  addTask,
  applyRemoteSync,
  canEditTaskContent,
  clearAccountScopedEnterpriseState,
  computeSyncDiff,
  decideTaskReview,
  importTasksBundle,
  isTaskReviewer,
  loadEnterpriseState,
  pullFromCloud,
  pushToCloud,
  removeMember,
  removeTask,
  saveEnterpriseState,
  saveProfile,
  setTaskStatus,
  submitTaskForReview,
  updateTask,
  type StorageLike,
} from './enterpriseStore';

function memoryStorage(initial?: string): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(initial ? [[ENTERPRISE_STORAGE_KEY, initial]] : []);
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

describe('enterpriseStore', () => {
  it('persists and reloads workspace state', () => {
    const storage = memoryStorage();
    const base = loadEnterpriseState(storage, 1000);
    const next = addTask(base, { title: '新任务', prompt: '执行某件事', assignee: '我', functionName: '研发', priority: '高' }, 2000);
    saveEnterpriseState(next, storage);
    const reloaded = loadEnterpriseState(storage, 3000);
    expect(reloaded.tasks[0].title).toBe('新任务');
    expect(reloaded.tasks[0].id).toBe(next.tasks[0].id);
  });

  it('persists, edits and imports a task working context path', () => {
    const storage = memoryStorage();
    const base = loadEnterpriseState(storage, 1000);
    const created = addTask(base, {
      title: '上下文任务',
      prompt: '在指定工作上下文中执行',
      assignee: '我',
      functionName: '研发',
      priority: '中',
      contextPath: '  /workspaces/conecode  ',
    }, 2000);
    const createdTask = created.tasks[0];
    expect(createdTask.contextPath).toBe('/workspaces/conecode');

    const edited = updateTask(created, createdTask.id, { contextPath: ' /workspaces/feature-a ' }, 3000);
    expect(edited.tasks[0].contextPath).toBe('/workspaces/feature-a');
    saveEnterpriseState(edited, storage);
    expect(loadEnterpriseState(storage, 4000).tasks[0].contextPath).toBe('/workspaces/feature-a');

    const imported = importTasksBundle(edited, [{
      id: 'context-import-1', title: '导入任务', prompt: '使用导入的上下文', assignee: '外部', functionName: 'QA',
      status: 'todo', priority: '低', contextPath: ' /workspaces/imported ', updatedAt: 5000,
    }], 5000);
    expect(imported.state.tasks.find((task) => task.id === 'context-import-1')?.contextPath).toBe('/workspaces/imported');
  });

  it('falls back to seed state on corrupted storage', () => {
    const storage = memoryStorage('{broken json');
    const state = loadEnterpriseState(storage, 5000);
    expect(state.tasks.length).toBeGreaterThan(0);
    expect(state.version).toBe(1);
  });

  it('removes legacy demo tasks from persisted state while keeping the model pricing task', () => {
    const seed = loadEnterpriseState(null, 1000);
    const storage = memoryStorage(JSON.stringify({
      ...seed,
      tasks: [
        ...seed.tasks,
        { id: 'task-login-states', title: '旧登录演示', prompt: '旧演示', assignee: '我', functionName: '测试', status: 'doing', priority: '高', updatedAt: 900 },
        { id: 'task-workspace-audit', title: '旧工作区演示', prompt: '旧演示', assignee: '我', functionName: '测试', status: 'todo', priority: '中', updatedAt: 900 },
      ],
      cloudTasks: [
        ...seed.cloudTasks,
        { id: 'task-workspace-audit', title: '旧工作区演示', prompt: '旧演示', assignee: '我', functionName: '测试', status: 'todo', priority: '中', updatedAt: 900 },
      ],
    }));
    const cleaned = loadEnterpriseState(storage, 2000);
    expect(cleaned.tasks.map((task) => task.id)).toEqual(['task-model-pricing']);
    expect(cleaned.cloudTasks.some((task) => task.id === 'task-workspace-audit')).toBe(false);
    expect(cleaned.deletedTasks['task-login-states']).toBe(2000);
    expect(cleaned.tasks.some((task) => task.title === '同步共享模型价格配置')).toBe(true);
  });

  it('computes real push/pull diffs and merges by updatedAt', () => {
    const base = loadEnterpriseState(null, 1_700_000_000_000);
    expect(computeSyncDiff(base)).toEqual({ toPush: 1, toPull: 1 });

    const afterPush = pushToCloud(base, 1_700_000_011_000);
    expect(afterPush.count).toBe(1);
    expect(computeSyncDiff(afterPush.state)).toEqual({ toPush: 0, toPull: 1 });

    const afterPull = pullFromCloud(afterPush.state, 1_700_000_012_000);
    expect(afterPull.count).toBe(1);
    expect(computeSyncDiff(afterPull.state)).toEqual({ toPush: 0, toPull: 0 });
    expect(afterPull.state.tasks.some((t) => t.id === 'task-docs-onboarding')).toBe(true);

    // A newer remote edit should surface as a pull; a newer local edit as a push.
    const remoteNewer = {
      ...afterPull.state,
      cloudTasks: afterPull.state.cloudTasks.map((t) => (t.id === 'task-model-pricing' ? { ...t, prompt: '远端新提示词', updatedAt: 1_700_000_050_000 } : t)),
    };
    expect(computeSyncDiff(remoteNewer)).toEqual({ toPush: 0, toPull: 1 });
    const pulledRemote = pullFromCloud(remoteNewer, 1_700_000_051_000).state;
    expect(pulledRemote.tasks.find((t) => t.id === 'task-model-pricing')?.prompt).toBe('远端新提示词');
  });

  it('treats a same-timestamp context path edit as a sync change', () => {
    const base = loadEnterpriseState(null, 1000);
    const source = base.tasks[0];
    const state = {
      ...base,
      tasks: [{ ...source, updatedAt: 2000, contextPath: '/workspaces/local' }],
      cloudTasks: [{ ...source, updatedAt: 2000, contextPath: '/workspaces/remote' }],
      cloudWorkspaces: [],
    };
    expect(computeSyncDiff(state)).toEqual({ toPush: 1, toPull: 0 });
  });

  it('supports status transitions, edits and deletion with monotonic timestamps', () => {
    const base = loadEnterpriseState(null, 1000);
    const id = base.tasks[0].id;
    const doing = setTaskStatus(base, id, 'done', 1000);
    expect(doing.tasks[0].status).toBe('done');
    expect(doing.tasks[0].updatedAt).toBeGreaterThan(base.tasks[0].updatedAt);
    expect(doing.tasks[0].updatedAt).toBeGreaterThanOrEqual(1000);

    const edited = updateTask(doing, id, { title: '改名后的任务', priority: '低' }, 1000);
    expect(edited.tasks[0].title).toBe('改名后的任务');
    expect(edited.tasks[0].priority).toBe('低');

    const removed = removeTask(edited, id, 2000);
    expect(removed.tasks.some((t) => t.id === id)).toBe(false);
  });

  it('clears account-owned groups on sign out while retaining unscoped local tasks', () => {
    const base = loadEnterpriseState(null, 1000);
    const state = {
      ...base,
      tasks: [
        ...base.tasks,
        { ...base.tasks[0], id: 'group-task', workspaceId: 'ws-account', updatedAt: 1100 },
      ],
      cloudTasks: [{ ...base.cloudTasks[0], workspaceId: 'ws-account' }],
      cloudWorkspaces: [{
        id: 'ws-account', name: '账号群', rootPath: '', owner: '我', deviceLabel: '组织群聊',
        lastSyncedAt: 1000, updatedAt: 1000, ownerId: 'u-me', memberIds: ['u-me'], isPersonal: false,
      }],
      groupMessages: { 'ws-account': [{ id: 'm', workspaceId: 'ws-account', senderId: 'u-me', senderName: '我', body: '消息', createdAt: 1000 }] },
    };
    const cleared = clearAccountScopedEnterpriseState(state, 2000);
    expect(cleared.cloudWorkspaces).toEqual([]);
    expect(cleared.tasks.map((task) => task.id)).toEqual(base.tasks.map((task) => task.id));
    expect(cleared.cloudTasks).toEqual([]);
    expect(cleared.groupMessages).toEqual({});
    expect(cleared.members).toHaveLength(1);
  });

  it('imports bundles idempotently without duplicating existing newer tasks', () => {
    const base = loadEnterpriseState(null, 1_700_000_000_000);
    const bundle = [{ ...base.tasks[0], title: '旧版本', updatedAt: base.tasks[0].updatedAt - 100 }, {
      id: 'imported-1', title: '外部任务', prompt: '做测试', assignee: '外部', functionName: 'QA', status: 'todo', priority: '高', updatedAt: 1_700_000_100_000,
    }];
    const result = importTasksBundle(base, bundle, 1_700_000_200_000);
    expect(result.count).toBe(1);
    expect(result.state.tasks.find((t) => t.id === base.tasks[0].id)?.title).not.toBe('旧版本');
    expect(importTasksBundle(result.state, bundle, 1_700_000_300_000).count).toBe(0);
    expect(importTasksBundle(base, 'not-an-array').count).toBe(0);
  });

  it('manages profile rename and member membership safely', () => {
    const base = addTask(loadEnterpriseState(null, 1000), {
      title: '个人任务', prompt: '用于验证资料变更', assignee: '我', functionName: '研发', priority: '中',
    }, 1500);
    const renamed = saveProfile(base, { name: '林老板', email: 'boss@test.dev', role: '管理员' }, 2000);
    expect(renamed.profile.name).toBe('林老板');
    expect(renamed.tasks.filter((t) => t.assignee === '林老板').length).toBeGreaterThan(0);
    expect(renamed.members.some((m) => m.name === '我')).toBe(false);

    const withMember = addMember(renamed, '陈设计', '产品设计', 3000);
    expect(withMember.members.some((m) => m.name === '陈设计')).toBe(true);
    expect(addMember(withMember, '陈设计', '重复').members.length).toBe(withMember.members.length);

    // Cannot remove current profile user.
    const selfId = withMember.members.find((m) => m.name === '林老板')!.id;
    expect(removeMember(withMember, selfId).members.length).toBe(withMember.members.length);
  });
});

describe('organization group helpers', async () => {
  const GT = 1_760_000_000_000;
  const { createLocalGroup, appendLocalGroupMessage, acknowledgeGroupBridgeMessage, applyRemoteSync, mergeGroupMessages, queueGroupBridgeMessage, upsertGroupModel, upsertGroupSkill, removeGroupResource } = await import('./enterpriseStore');

  it('creates an owned organization group with a welcome message and persists it locally', () => {
    const base = loadEnterpriseState(null, GT);
    const { state, group } = createLocalGroup(base, { name: '客户端研发群', announcement: '聚焦桌面端', ownerId: 'u-1', ownerName: '阿澄' }, GT + 1000);
    expect(group.id.startsWith('ws-group-')).toBe(true);
    expect(group.isPersonal).toBe(false);
    expect(group.role).toBe('owner');
    expect(group.memberIds).toEqual(['u-1']);
    expect(state.groupMessages[group.id]?.[0]?.kind).toBe('system');

    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
    saveEnterpriseState(state, storage);
    expect(loadEnterpriseState(storage, GT + 2000).groupMessages[group.id]).toHaveLength(1);
  });

  it('deduplicates and orders group messages while keeping offline messages', () => {
    const base = loadEnterpriseState(null, GT);
    const { state: withGroup, group } = createLocalGroup(base, { name: '测试群' }, GT);
    const one = { id: 'm1', workspaceId: group.id, senderId: 'u1', senderName: 'A', body: '一', createdAt: 10 };
    const two = { id: 'm2', workspaceId: group.id, senderId: 'u2', senderName: 'B', body: '二', createdAt: 20 };
    const next = appendLocalGroupMessage(appendLocalGroupMessage(withGroup, two), one);
    expect(mergeGroupMessages(next.groupMessages[group.id], [two]).slice(0, 2).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(next.groupMessages[group.id].slice(0, 2).map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('deduplicates direct and server bridge copies by stable event ID and acknowledges the outbox', () => {
    const base = loadEnterpriseState(null, GT);
    const { state, group } = createLocalGroup(base, { name: '桥接群' }, GT);
    const local = { id: 'local-copy', eventId: 'event-1', workspaceId: group.id, senderId: 'u1', senderName: 'A', body: '同一条消息', createdAt: 10, pending: true };
    const server = { ...local, id: 'server-copy', pending: false, createdAt: 11 };
    const queued = queueGroupBridgeMessage(appendLocalGroupMessage(state, local), local);
    expect(mergeGroupMessages(queued.groupMessages[group.id], [server])).toHaveLength(2);
    const storage = memoryStorage();
    saveEnterpriseState(queued, storage);
    expect(loadEnterpriseState(storage, GT + 1).groupOutbox?.[group.id]?.[0]?.eventId).toBe('event-1');
    const acknowledged = acknowledgeGroupBridgeMessage(queued, group.id, 'event-1');
    expect(acknowledged.groupOutbox?.[group.id]).toBeUndefined();
  });

  it('supports creating a task in a specific column and upserting group resources', () => {
    const base = loadEnterpriseState(null, GT);
    const withTask = addTask(base, { title: '审核', prompt: '审核 PR', assignee: '我', functionName: '质量', priority: '高', status: 'review', workspaceId: 'ws-g' }, GT + 1);
    expect(withTask.tasks[0].status).toBe('review');

    const model = { id: 'gm1', workspaceId: 'ws-g', name: '群模型', provider: 'openai', model: 'gpt', enabled: true, assignedUserIds: [], updatedAt: GT + 2 };
    const withModel = upsertGroupModel(withTask, model);
    expect(withModel.groupModels['ws-g']).toHaveLength(1);
    expect(upsertGroupModel(withModel, { ...model, name: '改名模型' }).groupModels['ws-g'][0].name).toBe('改名模型');
    expect(removeGroupResource(withModel, 'model', 'ws-g', 'gm1').groupModels['ws-g']).toHaveLength(0);

    const merged = applyRemoteSync(withModel, {
      tasks: [],
      workspaces: [],
      models: [model],
      skills: [{ id: 'gs1', workspaceId: 'ws-g', name: '群技能', description: '', content: '# hi', enabled: true, assignedUserIds: [], updatedAt: GT + 3 }],
      messages: [{ id: 'msg-1', workspaceId: 'ws-g', senderId: 'u', senderName: 'U', body: '云端消息', createdAt: GT + 4 }],
    }, GT + 5);
    expect(merged.groupModels['ws-g']).toHaveLength(1);
    expect(merged.groupSkills['ws-g'][0].id).toBe('gs1');
    expect(merged.groupMessages['ws-g'][0].id).toBe('msg-1');
  });

  it('clears resources and workspace data outside an authoritative remote visibility set', () => {
    const base = loadEnterpriseState(null, GT);
    const visible = {
      id: 'ws-visible', name: '可见群', rootPath: '', owner: '群主', deviceLabel: '组织群聊',
      lastSyncedAt: GT, updatedAt: GT, ownerId: 'u-owner', memberIds: ['u-owner'], isPersonal: false as const,
    };
    const hidden = { ...visible, id: 'ws-hidden', name: '已退群', updatedAt: GT + 1 };
    const staleVisibleModel = { id: 'stale-visible-model', workspaceId: visible.id, name: '已移除模型', provider: 'openai', model: 'gpt-stale', enabled: true, assignedUserIds: [], updatedAt: GT + 1 };
    const visibleModel = { id: 'visible-model', workspaceId: visible.id, name: '可见模型', provider: 'openai', model: 'gpt-visible', enabled: true, assignedUserIds: [], updatedAt: GT + 2 };
    const hiddenModel = { id: 'hidden-model', workspaceId: hidden.id, name: '不可见模型', provider: 'openai', model: 'gpt-hidden', enabled: true, assignedUserIds: [], updatedAt: GT + 2 };
    const withResources = upsertGroupModel(
      upsertGroupModel({
        ...base,
        cloudWorkspaces: [visible, hidden],
        groupMessages: {
          [hidden.id]: [{ id: 'hidden-message', workspaceId: hidden.id, senderId: 'u', senderName: 'U', body: 'private', createdAt: GT }],
        },
      }, hiddenModel),
      visibleModel,
    );
    const withStaleVisible = upsertGroupModel(withResources, staleVisibleModel);

    const merged = applyRemoteSync(withStaleVisible, {
      tasks: [],
      workspaces: [visible],
      models: [visibleModel, hiddenModel],
      messages: [],
    }, GT + 10, { authoritativeWorkspaces: true, silent: true });

    expect(merged.cloudWorkspaces.map((workspace) => workspace.id)).toEqual([visible.id]);
    expect(merged.groupModels[hidden.id]).toBeUndefined();
    expect(merged.groupModels[visible.id]?.map((model) => model.id)).toEqual([visibleModel.id]);
    expect(merged.groupMessages[hidden.id]).toBeUndefined();
  });

  it('filters E2E group resources by member scope before caching them', () => {
    const base = loadEnterpriseState(null, GT);
    const group = {
      id: 'ws-scoped', name: '权限群', rootPath: '', owner: '群主', deviceLabel: '端到端加密',
      lastSyncedAt: GT, updatedAt: GT, ownerId: 'u-owner', memberIds: ['u-owner', 'u-bob', 'u-carol'],
      adminIds: ['u-owner'], isPersonal: false as const,
    };
    const scoped = (id: string, assignedUserIds: string[], enabled = true) => ({
      id, workspaceId: group.id, name: id, provider: 'openai', model: id, enabled, assignedUserIds, updatedAt: GT + 1,
    });
    const stale = upsertGroupModel(base, scoped('only-alice', ['u-alice']));
    const merged = applyRemoteSync(stale, {
      tasks: [],
      workspaces: [group],
      models: [scoped('only-bob', ['u-bob']), scoped('only-alice', ['u-alice']), scoped('disabled', [], false)],
      user: { id: 'u-bob', email: 'bob@example.com', name: 'Bob', role: 'member' },
    }, GT + 2, { authoritativeWorkspaces: true, silent: true });

    expect(merged.groupModels[group.id]?.map((model) => model.id)).toEqual(['only-bob']);
  });
});

describe('团队任务审核状态机与二次编辑权限', () => {
  const groupWs = { ownerId: 'u-owner', adminIds: ['u-admin'], isPersonal: false, role: 'member' as const };
  const memberUser = { id: 'u-member', name: '成员小林' };
  const ownerUser = { id: 'u-owner', name: '群主阿岚' };

  const baseWithGroupTask = (status: 'todo' | 'doing' | 'review' | 'done' = 'doing') => {
    const base = { ...loadEnterpriseState(memoryStorage(), 1_000), cloudWorkspaces: [{ ...groupWs, id: 'ws-g', name: '研发群', rootPath: '', owner: '群主阿岚', deviceLabel: '组织群聊', lastSyncedAt: 1_000, updatedAt: 1_000 }] };
    const withTask = addTask(base, { title: '支付对账接口', prompt: '实现并自测', assignee: '成员小林', functionName: '后端', priority: '高', workspaceId: 'ws-g', status }, 2_000);
    const task = withTask.tasks[0];
    return { base: withTask, task };
  };

  it('区分组织者/分管理员与普通成员的审核权', () => {
    expect(isTaskReviewer({ workspaceId: 'ws-g' }, { ...groupWs }, { id: 'u-owner' })).toBe(true);
    expect(isTaskReviewer({ workspaceId: 'ws-g' }, { ...groupWs }, { id: 'u-admin' })).toBe(true);
    expect(isTaskReviewer({ workspaceId: 'ws-g' }, { ...groupWs }, { id: 'u-member' })).toBe(false);
    expect(isTaskReviewer({ workspaceId: 'ws-g' }, { ...groupWs }, { id: 'any', role: 'admin' })).toBe(true);
    expect(isTaskReviewer({ workspaceId: 'ws-g' }, { ...groupWs, role: 'owner' }, { id: 'u-owner' })).toBe(true);
    // 个人空间/本机无群任务允许自审，避免单人流程卡死
    expect(isTaskReviewer({ workspaceId: 'ws-p' }, { isPersonal: true, ownerId: 'u-member' }, memberUser)).toBe(true);
    expect(isTaskReviewer({}, undefined, memberUser)).toBe(true);
  });

  it('成员提交审核后锁定内容；组织者审核通过后记录审核人与意见', () => {
    const { base, task } = baseWithGroupTask('doing');
    const submitted = submitTaskForReview(base, task.id, memberUser, 3_000);
    const reviewing = submitted.tasks.find((t) => t.id === task.id)!;
    expect(reviewing.status).toBe('review');
    expect(canEditTaskContent(reviewing, groupWs, memberUser)).toBe(false);
    expect(canEditTaskContent(reviewing, groupWs, ownerUser)).toBe(true);

    // 普通成员不能直接调用审核决定
    expect(decideTaskReview(submitted, task.id, { approved: true }, memberUser, groupWs, 4_000)).toBe(submitted);

    const approved = decideTaskReview(submitted, task.id, { approved: true, note: ' 验收通过 ' }, { ...ownerUser, id: 'u-owner' }, groupWs, 5_000);
    const done = approved.tasks.find((t) => t.id === task.id)!;
    expect(done.status).toBe('done');
    expect(done.reviewedBy).toBe('群主阿岚');
    expect(done.reviewedById).toBe('u-owner');
    expect(done.reviewedAt).toBe(5_000);
    expect(done.reviewNote).toBe('验收通过');
    expect(canEditTaskContent(done, groupWs, memberUser)).toBe(false);
    expect(canEditTaskContent(done, groupWs, ownerUser)).toBe(true);
  });

  it('退回修改回到进行中并携带退回意见，重新提交时清空旧审核记录', () => {
    const { base, task } = baseWithGroupTask('review');
    const rejected = decideTaskReview(base, task.id, { approved: false, note: '缺少边界单测' }, ownerUser, groupWs, 6_000);
    const returned = rejected.tasks.find((t) => t.id === task.id)!;
    expect(returned.status).toBe('doing');
    expect(returned.reviewNote).toBe('缺少边界单测');
    expect(returned.reviewedBy).toBe('群主阿岚');

    const resubmitted = submitTaskForReview(rejected, task.id, memberUser, 7_000).tasks.find((t) => t.id === task.id)!;
    expect(resubmitted.status).toBe('review');
    expect(resubmitted.reviewNote).toBe('');
    expect(resubmitted.reviewedBy).toBeUndefined();
  });

  it('applyRemoteSync 合并远端审核字段且同时间戳按签名区分', () => {
    const { base, task } = baseWithGroupTask('review');
    const remoteTask = { ...task, status: 'done' as const, reviewedBy: '群主阿岚', reviewedById: 'u-owner', reviewedAt: task.updatedAt + 1, reviewNote: '远端通过', updatedAt: task.updatedAt + 1 };
    const merged = applyRemoteSync(base, { tasks: [remoteTask], workspaces: [], messages: [] }, task.updatedAt + 10);
    const mergedTask = merged.tasks.find((t) => t.id === task.id)!;
    expect(mergedTask.status).toBe('done');
    expect(mergedTask.reviewedBy).toBe('群主阿岚');
    expect(mergedTask.reviewNote).toBe('远端通过');
  });
});
