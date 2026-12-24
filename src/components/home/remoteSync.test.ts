import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMOTE_URL,
  loadRemoteConfig,
  loginRemote,
  normalizeBaseUrl,
  pullRemoteSync,
  pushRemoteSync,
} from './remoteSync';
import {
  applyRemoteSync,
  buildLocalWorkspace,
  computeSyncDiff,
  loadEnterpriseState,
  pullFromCloud,
  pushToCloud,
  removeTask,
  type CloudWorkspace,
  type EnterpriseTask,
} from './enterpriseStore';

const T0 = 1_760_000_000_000;

describe('enterprise remote sync merge', () => {
  it('keeps deletion tombstones from resurrecting deleted tasks on pull', () => {
    const base = loadEnterpriseState(null, T0);
    const id = base.tasks[0].id;
    const afterPush = pushToCloud(base, T0 + 1000).state;
    expect(afterPush.cloudTasks.some((t) => t.id === id)).toBe(true);

    const afterDelete = removeTask(afterPush, id, T0 + 2000);
    expect(afterDelete.deletedTasks[id]).toBeGreaterThanOrEqual(afterDelete.cloudTasks.find((t) => t.id === id)!.updatedAt);
    expect(computeSyncDiff(afterDelete).toPush).toBeGreaterThan(0);

    const afterPull = pullFromCloud(afterDelete, T0 + 3000).state;
    expect(afterPull.tasks.some((t) => t.id === id)).toBe(false);
  });

  it('merges remote workspaces and tasks while preserving tombstones', () => {
    const base = loadEnterpriseState(null, T0);
    const remoteWs: CloudWorkspace = {
      id: 'ws-remote', name: '同事的前端仓库', rootPath: '/Users/alice/web', owner: 'Alice', deviceLabel: 'Mac', lastSyncedAt: T0 + 5000, updatedAt: T0 + 5000,
    };
    const remoteTask: EnterpriseTask = {
      id: 'rt-1', title: '同事的任务', prompt: '在远端工作区检查登录', assignee: 'Alice', functionName: '前端', status: 'review', priority: '高', workspaceId: 'ws-remote', updatedAt: T0 + 6000,
    };
    const deletedBase = removeTask(base, base.tasks[1].id, T0 + 7000);
    const merged = applyRemoteSync(deletedBase, {
      tasks: [...remoteTasksFix(remoteTask), deletedBase.cloudTasks[0]],
      workspaces: [remoteWs],
      deletedIds: {},
      deletedWorkspaceIds: {},
    }, T0 + 8000);

    expect(merged.cloudWorkspaces.map((w) => w.name)).toContain('同事的前端仓库');
    expect(merged.tasks.find((t) => t.id === 'rt-1')?.workspaceId).toBe('ws-remote');
    expect(merged.tasks.find((t) => t.id === 'rt-1')?.status).toBe('review');
    // Local task deleted after remote version must not come back from remote snapshot.
    const deletedId = Object.keys(deletedBase.deletedTasks)[0];
    expect(merged.tasks.some((t) => t.id === deletedId)).toBe(false);
  });

  it('builds deterministic workspace identity from local path', () => {
    const ws1 = buildLocalWorkspace('/Users/test/code/my-app', '我', T0);
    const ws2 = buildLocalWorkspace('/Users/test/code/my-app/', '我', T0 + 1000);
    expect(ws1.id).toBe(ws2.id);
    expect(ws1.name).toBe('my-app');
  });

  it('authenticates and talks to /api/sync with Bearer token', async () => {
    const calls: Array<{ url: string; method: string; token: string; body: any }> = [];
    const mockTransport = async (url: string, method: 'GET' | 'POST', token: string, body?: unknown) => {
      calls.push({ url, method, token, body });
      if (url.endsWith('/api/auth/login')) {
        if ((body as any).password !== 'good-pass') return { ok: false, status: 401, data: { ok: false, error: '邮箱或密码不正确' } };
        return { ok: true, status: 200, data: { ok: true, token: 'jwt-like-token', email: 'admin@conecode.dev' } };
      }
      if (token !== 'jwt-like-token') return { ok: false, status: 401, data: { ok: false, error: '未授权或登录已过期' } };
      return { ok: true, status: 200, data: { ok: true, revision: 3, tasks: [], workspaces: [], deletedIds: {}, deletedWorkspaceIds: {} } };
    };

    await expect(loginRemote(DEFAULT_REMOTE_URL, 'admin@conecode.dev', 'bad', mockTransport)).rejects.toThrow('邮箱或密码不正确');
    const cfg = await loginRemote(DEFAULT_REMOTE_URL + '/', 'Admin@ConeCode.dev', 'good-pass', mockTransport);
    expect(cfg.baseUrl).toBe(DEFAULT_REMOTE_URL);
    expect(cfg.email).toBe('admin@conecode.dev');

    const pushRes = await pushRemoteSync(cfg, { tasks: [], workspaces: [], deletedIds: {} }, mockTransport);
    expect(pushRes.revision).toBe(3);
    await pullRemoteSync(cfg, mockTransport);
    expect(calls[2]).toMatchObject({ method: 'POST', token: 'jwt-like-token', url: `${DEFAULT_REMOTE_URL}/api/sync` });
    expect(calls[3]).toMatchObject({ method: 'GET', token: 'jwt-like-token', url: `${DEFAULT_REMOTE_URL}/api/sync` });
  });

  it('rejects insecure non-https remote URLs and handles missing token', async () => {
    expect(() => normalizeBaseUrl('http://example.com')).toThrow('HTTPS');
    expect(normalizeBaseUrl('http://localhost:3002/')).toBe('http://localhost:3002');
    expect(normalizeBaseUrl('https://teams.agibase.dev/')).toBe(DEFAULT_REMOTE_URL);
    expect(loadRemoteConfig({
      getItem: () => JSON.stringify({ baseUrl: 'https://teams.agibase.dev', email: 'old@example.com', token: 'old-token' }),
      setItem: () => {},
    }).baseUrl).toBe(DEFAULT_REMOTE_URL);
    await expect(pullRemoteSync({ baseUrl: DEFAULT_REMOTE_URL, email: '', token: '' })).rejects.toThrow('尚未登录');
  });
});

function remoteTasksFix(t: EnterpriseTask) { return [t]; }
