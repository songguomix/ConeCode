import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMOTE_URL,
  loadRemoteConfig,
  listRemoteTeamModels,
  saveRemoteConfig,
  saveRemoteAdminModel,
  assignRemoteTask,
  claimRemoteTask,
  loginRemote,
  normalizeBaseUrl,
  pullRemoteSync,
  pushRemoteSync,
  requestRemoteGroupJoinByQr,
  dissolveRemoteGroup,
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
    const deletedBase = removeTask(base, base.tasks[0].id, T0 + 7000);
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
        return {
          ok: true,
          status: 200,
          data: {
            ok: true,
            token: 'jwt-like-token',
            email: 'admin@conecode.dev',
            user: { id: 'u-admin', email: 'admin@conecode.dev', name: '管理员', accountId: 'admin', role: 'admin' },
          },
        };
      }
      if (token !== 'jwt-like-token') return { ok: false, status: 401, data: { ok: false, error: '未授权或登录已过期' } };
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          revision: 3,
          tasks: [],
          workspaces: [],
          deletedIds: {},
          deletedWorkspaceIds: {},
          user: { id: 'u-admin', email: 'admin@conecode.dev', name: '管理员', accountId: 'admin', role: 'admin' },
        },
      };
    };

    await expect(loginRemote(DEFAULT_REMOTE_URL, 'admin@conecode.dev', 'bad', mockTransport)).rejects.toThrow('邮箱或密码不正确');
    const cfg = await loginRemote(DEFAULT_REMOTE_URL + '/', 'Admin@ConeCode.dev', 'good-pass', mockTransport);
    expect(cfg.baseUrl).toBe(DEFAULT_REMOTE_URL);
    expect(cfg.email).toBe('admin@conecode.dev');
    expect(cfg.accountId).toBe('admin');

    const pushRes = await pushRemoteSync(cfg, { tasks: [], workspaces: [], deletedIds: {} }, mockTransport);
    expect(pushRes.revision).toBe(3);
    expect(pushRes.user?.accountId).toBe('admin');
    await pullRemoteSync(cfg, mockTransport);
    expect(calls[2]).toMatchObject({ method: 'POST', token: 'jwt-like-token', url: `${DEFAULT_REMOTE_URL}/api/sync` });
    expect(calls[3]).toMatchObject({ method: 'GET', token: 'jwt-like-token', url: `${DEFAULT_REMOTE_URL}/api/sync` });
  });

  it('rejects insecure non-https remote URLs and handles missing token', async () => {
    expect(() => normalizeBaseUrl('http://example.com')).toThrow('HTTPS');
    expect(normalizeBaseUrl('http://localhost:3002/')).toBe('http://localhost:3002');
    expect(normalizeBaseUrl('https://teams.agibase.dev/')).toBe(DEFAULT_REMOTE_URL);
    const storage = {
      value: '',
      getItem: () => JSON.stringify({ baseUrl: 'https://teams.agibase.dev', email: 'old@example.com', token: 'old-token' }),
      setItem: (_key: string, value: string) => { storage.value = value; },
    };
    expect(loadRemoteConfig(storage).baseUrl).toBe(DEFAULT_REMOTE_URL);
    expect(loadRemoteConfig({
      getItem: () => JSON.stringify({ baseUrl: DEFAULT_REMOTE_URL, email: 'a@b.co', accountId: 'account-1' }),
      setItem: () => {},
    }).accountId).toBe('account-1');
    saveRemoteConfig({ baseUrl: DEFAULT_REMOTE_URL, email: 'old@example.com', accountId: 'old-account', token: 'secret-token' }, storage);
    expect(JSON.parse(storage.value)).not.toHaveProperty('token');
    expect(JSON.parse(storage.value).accountId).toBe('old-account');
    await expect(pullRemoteSync({ baseUrl: DEFAULT_REMOTE_URL, email: '', token: '' })).rejects.toThrow('尚未登录');
  });

  it('submits QR join requests and calls the owner-only dissolution endpoint', async () => {
    const calls: Array<{ url: string; method: string; token: string; body: any }> = [];
    const transport = async (url: string, method: 'GET' | 'POST', token: string, body?: unknown) => {
      calls.push({ url, method, token, body });
      if (url.endsWith('/api/groups/join-qr')) return { ok: true, status: 201, data: { ok: true, message: '已提交申请' } };
      return { ok: true, status: 200, data: { ok: true } };
    };
    const cfg = { baseUrl: DEFAULT_REMOTE_URL, email: 'member@example.com', token: 'member-token', userId: 'u-member' };
    await expect(requestRemoteGroupJoinByQr(cfg, 'qr-token-1', transport)).resolves.toBe('已提交申请');
    await expect(dissolveRemoteGroup(cfg, 'ws-group-1', transport)).resolves.toBeUndefined();
    expect(calls).toEqual([
      { url: `${DEFAULT_REMOTE_URL}/api/groups/join-qr`, method: 'POST', token: 'member-token', body: { token: 'qr-token-1' } },
      { url: `${DEFAULT_REMOTE_URL}/api/workspaces/dissolve`, method: 'POST', token: 'member-token', body: { workspaceId: 'ws-group-1' } },
    ]);
  });

  it('keeps administrator task and model operations on the authenticated desktop API', async () => {
    const calls: Array<{ url: string; method: string; token: string; body: any }> = [];
    const transport = async (url: string, method: 'GET' | 'POST', token: string, body?: unknown) => {
      calls.push({ url, method, token, body });
      if (url.endsWith('/api/team/models')) return { ok: true, status: 200, data: { ok: true, models: [{ id: 'm-1', name: '团队模型', provider: 'openai', model: 'gpt-4.1', enabled: true, assignedUserIds: [], updatedAt: T0 }] } };
      if (url.endsWith('/api/admin/models')) return { ok: true, status: 200, data: { ok: true, model: { ...(body as any), enabled: true, assignedUserIds: [], updatedAt: T0 } } };
      return { ok: true, status: 200, data: { ok: true, task: { id: 'task-1', title: '任务', prompt: '提示词', assignee: 'Alice', functionName: '研发', status: 'todo', priority: '中', updatedAt: T0 } } };
    };
    const cfg = { baseUrl: DEFAULT_REMOTE_URL, email: 'admin@example.com', token: 'desktop-token', role: 'admin' };
    expect((await listRemoteTeamModels(cfg, transport))[0].id).toBe('m-1');
    expect((await saveRemoteAdminModel(cfg, { id: 'm-1', name: '团队模型', provider: 'openai', model: 'gpt-4.1' }, transport)).name).toBe('团队模型');
    expect((await assignRemoteTask(cfg, 'task-1', 'u-1', '请完成登录流程', transport)).assignee).toBe('Alice');
    expect((await claimRemoteTask(cfg, 'task-1', transport)).id).toBe('task-1');
    expect(calls.map((call) => call.url)).toEqual([
      `${DEFAULT_REMOTE_URL}/api/team/models`,
      `${DEFAULT_REMOTE_URL}/api/admin/models`,
      `${DEFAULT_REMOTE_URL}/api/admin/tasks/assign`,
      `${DEFAULT_REMOTE_URL}/api/tasks/claim`,
    ]);
    expect(calls.every((call) => call.token === 'desktop-token')).toBe(true);
  });

  it('assigns tasks to a chosen review/done status and supports self-assignee ids', async () => {
    const bodies: unknown[] = [];
    const transport = async (url: string, _method: 'GET' | 'POST', _token: string, body?: unknown) => {
      if (url.endsWith('/api/admin/tasks/assign')) bodies.push(body);
      return { ok: true, status: 200, data: { ok: true, task: { id: 'task-9', title: '任务', prompt: 'p', assignee: '我', functionName: '研发', status: 'done', priority: '中', updatedAt: T0 } } };
    };
    const cfg = { baseUrl: DEFAULT_REMOTE_URL, email: 'sub@example.com', token: 'tok', role: 'member' };
    const assigned = await assignRemoteTask(cfg, 'task-9', 'u-self', '自己来', { status: 'done', transport });
    expect(assigned.status).toBe('done');
    expect(bodies).toEqual([{ taskId: 'task-9', assigneeId: 'u-self', assignmentPrompt: '自己来', status: 'done' }]);
  });

  it('encrypts enterprise snapshots before sending them to the E2E endpoint', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const transport = async (url: string, _method: 'GET' | 'POST', _token: string, body?: unknown) => {
      calls.push({ url, body });
      const request = body as any;
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          encrypted: true,
          revision: 9,
          workspaces: request?.workspaces || [],
          deletedIds: {},
          deletedWorkspaceIds: {},
        },
      };
    };
    const cfg = { baseUrl: DEFAULT_REMOTE_URL, email: 'a@b.co', token: 'tok', encryption: 'e2e' as const, e2ePassphrase: 'team-passphrase-123' };
    const workspace: CloudWorkspace = { id: 'ws-e2e', name: '加密群', rootPath: '', owner: 'Alice', deviceLabel: 'Desktop', updatedAt: T0, lastSyncedAt: T0, ownerId: 'u-1', memberIds: ['u-1'], isPersonal: false };
    const task: EnterpriseTask = { id: 'task-e2e', title: '仅客户端可见', prompt: '秘密提示词', assignee: 'Alice', functionName: '研发', status: 'todo', priority: '高', workspaceId: 'ws-e2e', updatedAt: T0 };
    const result = await pushRemoteSync(cfg, { tasks: [task], workspaces: [workspace], deletedIds: {} }, transport);
    expect(calls[0].url).toBe(`${DEFAULT_REMOTE_URL}/api/e2e/sync`);
    expect(calls[0].body.workspaces[0].ciphertext).toMatch(/^e2e-teams:v1:/);
    expect(calls[0].body.workspaces[0].ciphertext).not.toContain('秘密提示词');
    expect(result.tasks[0].prompt).toBe('秘密提示词');
  });
});

function remoteTasksFix(t: EnterpriseTask) { return [t]; }

describe('group remote api client', () => {
  it('calls group message and resource endpoints with bearer config and parses responses', async () => {
    const { listRemoteGroupMessages, sendRemoteGroupMessage, listRemoteGroupModels, saveRemoteGroupSkill } = await import('./remoteSync');
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const transport = async (url: string, method: 'GET' | 'POST', _token: string, body?: unknown) => {
      calls.push({ url, method, body });
      if (url.includes('/messages') && method === 'GET') return { ok: true, status: 200, data: { ok: true, messages: [{ id: 'm1' }] } };
      if (url.includes('/messages')) return { ok: true, status: 201, data: { ok: true, message: { id: 'm2', eventId: (body as any)?.eventId } } };
      if (url.includes('/models')) return { ok: true, status: 200, data: { ok: true, models: [{ id: 'gm1' }], canManage: true } };
      return { ok: true, status: 200, data: { ok: true, skill: { id: 'gs1' } } };
    };
    const cfg = { baseUrl: 'https://account.example.com', email: 'a@b.co', token: 'tok' };
    expect(await listRemoteGroupMessages(cfg, 'ws 1', transport)).toHaveLength(1);
    expect(await sendRemoteGroupMessage(cfg, { workspaceId: 'ws 1', body: 'hi', eventId: 'event-1' }, transport)).toMatchObject({ id: 'm2', eventId: 'event-1' });
    expect(calls[1].body).toMatchObject({ workspaceId: 'ws 1', body: 'hi', eventId: 'event-1' });
    expect((await listRemoteGroupModels(cfg, 'ws 1', transport)).canManage).toBe(true);
    expect((await saveRemoteGroupSkill(cfg, { workspaceId: 'ws 1', name: 'S', content: 'body' }, transport)).skill.id).toBe('gs1');
    expect(calls[0].url).toBe('https://account.example.com/api/groups/messages?workspaceId=ws%201');
  });

  it('passes the enabled flag and member scope when saving a shared group model', async () => {
    const { saveRemoteGroupModel } = await import('./remoteSync');
    const calls: Array<{ url: string; body: any }> = [];
    const transport = async (url: string, _method: 'GET' | 'POST', _token: string, body?: unknown) => {
      calls.push({ url, body });
      return {
        ok: true,
        status: 200,
        data: { ok: true, model: { ...(body as any), id: 'gm-1', updatedAt: 10 } },
      };
    };
    const result = await saveRemoteGroupModel({ baseUrl: 'https://account.example.com', email: 'admin@example.com', token: 'tok' }, {
      workspaceId: 'group-a',
      id: 'gm-1',
      name: '代码评审模型',
      provider: 'provider-local-id',
      providerType: 'openai',
      model: 'gpt-review',
      enabled: false,
      assignedUserIds: ['u-bob', 'u-carol'],
    }, transport);
    expect(result.model.enabled).toBe(false);
    expect(result.model.assignedUserIds).toEqual(['u-bob', 'u-carol']);
    expect(calls[0]).toMatchObject({ url: 'https://account.example.com/api/groups/models' });
    expect(calls[0].body).toMatchObject({ workspaceId: 'group-a', providerType: 'openai', enabled: false, assignedUserIds: ['u-bob', 'u-carol'] });
  });
});
