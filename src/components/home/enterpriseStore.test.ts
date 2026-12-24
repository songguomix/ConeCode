import { describe, expect, it } from 'vitest';
import {
  ENTERPRISE_STORAGE_KEY,
  addMember,
  addTask,
  computeSyncDiff,
  importTasksBundle,
  loadEnterpriseState,
  pullFromCloud,
  pushToCloud,
  removeMember,
  removeTask,
  saveEnterpriseState,
  saveProfile,
  setTaskStatus,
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

  it('falls back to seed state on corrupted storage', () => {
    const storage = memoryStorage('{broken json');
    const state = loadEnterpriseState(storage, 5000);
    expect(state.tasks.length).toBeGreaterThan(0);
    expect(state.version).toBe(1);
  });

  it('computes real push/pull diffs and merges by updatedAt', () => {
    const base = loadEnterpriseState(null, 1_700_000_000_000);
    expect(computeSyncDiff(base)).toEqual({ toPush: 2, toPull: 1 });

    const afterPush = pushToCloud(base, 1_700_000_011_000);
    expect(afterPush.count).toBe(2);
    expect(computeSyncDiff(afterPush.state)).toEqual({ toPush: 0, toPull: 1 });

    const afterPull = pullFromCloud(afterPush.state, 1_700_000_012_000);
    expect(afterPull.count).toBe(1);
    expect(computeSyncDiff(afterPull.state)).toEqual({ toPush: 0, toPull: 0 });
    expect(afterPull.state.tasks.some((t) => t.id === 'task-docs-onboarding')).toBe(true);

    // A newer remote edit should surface as a pull; a newer local edit as a push.
    const remoteNewer = {
      ...afterPull.state,
      cloudTasks: afterPull.state.cloudTasks.map((t) => (t.id === 'task-workspace-audit' ? { ...t, prompt: '远端新提示词', updatedAt: 1_700_000_050_000 } : t)),
    };
    expect(computeSyncDiff(remoteNewer)).toEqual({ toPush: 0, toPull: 1 });
    const pulledRemote = pullFromCloud(remoteNewer, 1_700_000_051_000).state;
    expect(pulledRemote.tasks.find((t) => t.id === 'task-workspace-audit')?.prompt).toBe('远端新提示词');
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
    const base = loadEnterpriseState(null, 1000);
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
