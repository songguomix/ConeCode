import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

test('organization groups: self-service creation, chat, group models/skills, permissions and isolation', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-groups-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const users = [
    { id: 'u-alice', email: 'alice@example.com', name: 'Alice', token: 'token-alice' },
    { id: 'u-bob', email: 'bob@example.com', name: 'Bob', token: 'token-bob' },
    { id: 'u-carol', email: 'carol@example.com', name: 'Carol', token: 'token-carol' },
  ];
  const seed = {
    users: Object.fromEntries(users.map((u) => [u.email, {
      id: u.id, email: u.email, name: u.name, role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now,
    }])),
    sessions: Object.fromEntries(users.map((u) => [sha256(u.token), { email: u.email, createdAt: now, expiresAt: now + 3600_000 }])),
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));

  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const tokens = Object.fromEntries(users.map((u) => [u.name.toLowerCase(), u.token]));

  const api = async (who, method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  };

  try {
    for (let i = 0; i < 60; i++) {
      try {
        const health = await fetch(`${base}/api/health`);
        if (health.ok) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }

    await tStep('any regular user can create an organization group and owns it', async () => {
      const res = await api('alice', 'POST', '/api/workspaces', { name: '产品研发群', announcement: '同步进度、模型与 Skill' });
      assert.equal(res.status, 201);
      assert.equal(res.body.workspace.ownerId, 'u-alice');
      assert.equal(res.body.workspace.role, 'owner');
      assert.equal(res.body.workspace.announcement, '同步进度、模型与 Skill');
      globalThis.__groupId = res.body.workspace.id;

      const qr = await api('alice', 'POST', '/api/groups/join-qr', { workspaceId: globalThis.__groupId });
      assert.equal(qr.status, 200);
      assert.match(qr.body.joinUrl, /\/join\?workspaceId=/);
      assert.ok(qr.body.token);
      const qrRequest = await api('carol', 'POST', '/api/groups/join-qr', { token: qr.body.token });
      assert.equal(qrRequest.status, 201);
      assert.equal(qrRequest.body.status, 'pending');
      assert.ok(!qrRequest.body.workspace.memberIds.includes('u-carol'), 'scanning a QR code must wait for review');

      const offlineGroupId = 'ws-group-bob-offline';
      const sync = await api('bob', 'POST', '/api/sync', {
        workspaces: [{ id: offlineGroupId, name: 'Bob 的设计群', announcement: '设计评审', updatedAt: now }],
        tasks: [],
      });
      assert.ok(sync.body.workspaces.some((ws) => ws.id === offlineGroupId && ws.ownerId === 'u-bob'));

      const aliceSync = await api('alice', 'GET', '/api/sync');
      assert.ok(!aliceSync.body.workspaces.some((ws) => ws.id === offlineGroupId), 'other users must not see private group');
    });

    const groupId = () => globalThis.__groupId;

    await tStep('non-members cannot read or post messages or resources until invited', async () => {
      assert.equal((await api('bob', 'GET', `/api/groups/messages?workspaceId=${groupId()}`)).status, 403);
      assert.equal((await api('bob', 'POST', `/api/groups/messages`, { workspaceId: groupId(), body: '能进来吗' })).status, 403);
      assert.equal((await api('bob', 'GET', `/api/groups/models?workspaceId=${groupId()}`)).status, 403);

      const invite = await api('alice', 'POST', '/api/workspaces/invite', { workspaceId: groupId(), email: 'bob@example.com' });
      assert.equal(invite.status, 200);
      assert.equal(invite.body.status, 'pending');
      const requests = await api('alice', 'GET', `/api/groups/join-requests?workspaceId=${groupId()}`);
      const bobRequest = requests.body.requests.find((request) => request.requesterEmail === 'bob@example.com');
      assert.ok(bobRequest);
      assert.equal((await api('alice', 'POST', '/api/groups/join-requests/review', { requestId: bobRequest.id, decision: 'approve' })).status, 200);
      assert.equal((await api('carol', 'GET', `/api/groups/messages?workspaceId=${groupId()}`)).status, 403);
    });

    await tStep('chat messages are authored by session user and system kind cannot be spoofed', async () => {
      const sent = await api('bob', 'POST', '/api/groups/messages', {
        workspaceId: groupId(), body: '大家好，模型在哪里配置？', kind: 'system', senderName: '伪造管理员', senderId: 'u-alice',
      });
      assert.equal(sent.status, 201);
      assert.equal(sent.body.message.kind, 'text');
      assert.equal(sent.body.message.senderName, 'Bob');
      assert.equal(sent.body.message.senderId, 'u-bob');

      const bridged = await api('bob', 'POST', '/api/groups/messages', {
        workspaceId: groupId(), body: '桥接幂等消息', eventId: 'bridge-event-1',
      });
      const retried = await api('bob', 'POST', '/api/groups/messages', {
        workspaceId: groupId(), body: '桥接幂等消息', eventId: 'bridge-event-1',
      });
      assert.equal(bridged.status, 201);
      assert.equal(retried.status, 201);
      assert.equal(retried.body.message.id, bridged.body.message.id);
      assert.equal(retried.body.message.eventId, 'bridge-event-1');

      const list = await api('alice', 'GET', `/api/groups/messages?workspaceId=${groupId()}`);
      assert.equal(list.status, 200);
      assert.ok(list.body.messages.some((m) => m.body.includes('通过了 Bob')));
      assert.ok(list.body.messages.some((m) => m.body === '大家好，模型在哪里配置？'));
      assert.equal(list.body.messages.filter((m) => m.eventId === 'bridge-event-1').length, 1);

      const sync = await api('bob', 'GET', '/api/sync');
      assert.ok(sync.body.messages.some((m) => m.id === sent.body.message.id));
      assert.equal((await api('bob', 'POST', '/api/groups/messages', { workspaceId: groupId(), body: '   ' })).status, 400);
    });

    await tStep('only group owner/admin manage group models and skills; scope is member-safe', async () => {
      assert.equal((await api('bob', 'POST', '/api/groups/models', { workspaceId: groupId(), name: 'X', provider: 'openai', model: 'gpt' })).status, 403);

      const badScope = await api('alice', 'POST', '/api/groups/models', {
        workspaceId: groupId(), name: '群评审模型', provider: 'openai', model: 'gpt-review', assignedUserIds: ['u-carol'],
      });
      assert.equal(badScope.status, 400, 'non-member-only scope must not degrade into everyone');

      const created = await api('alice', 'POST', '/api/groups/models', {
        workspaceId: groupId(), name: '群评审模型', provider: 'provider-local-id', providerType: 'openai', model: 'gpt-review', endpoint: 'https://gateway.example/v1', apiKey: 'sk-group-secret', assignedUserIds: ['u-bob', 'u-carol'],
      });
      assert.equal(created.status, 200);
      assert.deepEqual(created.body.model.assignedUserIds, ['u-bob'], 'non-member ids are stripped while valid ones stay');
      assert.equal(created.body.model.providerType, 'openai');
      assert.equal(created.body.model.apiKey, 'sk-group-secret');
      const modelId = created.body.model.id;

      const bobModels = await api('bob', 'GET', `/api/groups/models?workspaceId=${groupId()}`);
      assert.equal(bobModels.body.models.length, 1);
      assert.equal(bobModels.body.canManage, false);
      assert.equal(bobModels.body.models[0].apiKey, 'sk-group-secret');
      assert.ok((await api('bob', 'GET', '/api/sync')).body.models.some((m) => m.id === modelId));
      assert.equal((await api('bob', 'GET', '/api/sync')).body.models.find((m) => m.id === modelId).apiKey, 'sk-group-secret');
      assert.ok(!(await api('carol', 'GET', '/api/sync')).body.models.some((m) => m.id === modelId), 'unassigned outsider cannot see group model');

      // Omitting apiKey on an edit keeps the previously distributed credential.
      const preserved = await api('alice', 'POST', '/api/groups/models', {
        workspaceId: groupId(), id: modelId, name: '群评审模型 2', provider: 'openai', model: 'gpt-review', assignedUserIds: ['u-bob'],
      });
      assert.equal(preserved.status, 200);
      assert.equal(preserved.body.model.apiKey, 'sk-group-secret');

      // Same model id in another group must never overwrite this group's model.
      const bobGroup = (await api('bob', 'GET', '/api/sync')).body.workspaces.find((ws) => ws.id === 'ws-group-bob-offline');
      const collision = await api('bob', 'POST', '/api/groups/models', {
        workspaceId: bobGroup.id, id: modelId, name: 'Bob 的另一个模型', provider: 'anthropic', model: 'claude',
      });
      assert.equal(collision.status, 200);
      assert.notEqual(collision.body.model.id, modelId);
      assert.equal((await api('alice', 'GET', `/api/groups/models?workspaceId=${groupId()}`)).body.models[0].name, '群评审模型 2');

      const skill = await api('alice', 'POST', '/api/groups/skills', {
        workspaceId: groupId(), name: '安全审查规范', description: '提交前检查风险', content: '# 安全审查\n检查密钥与注入风险。',
      });
      assert.equal(skill.status, 200);
      assert.equal((await api('bob', 'GET', `/api/groups/skills?workspaceId=${groupId()}`)).body.skills.length, 1);
      assert.equal((await api('alice', 'POST', '/api/groups/skills/remove', { workspaceId: groupId(), id: skill.body.skill.id })).status, 200);
      assert.equal((await api('bob', 'GET', `/api/groups/skills?workspaceId=${groupId()}`)).body.skills.length, 0);
    });

    await tStep('group profile is manager-only and removing a member revokes access', async () => {
      assert.equal((await api('bob', 'POST', '/api/groups/update', { workspaceId: groupId(), name: '改名' })).status, 403);
      assert.equal((await api('alice', 'POST', '/api/groups/update', { workspaceId: groupId(), announcement: '新的群公告' })).body.workspace.announcement, '新的群公告');
      assert.equal((await api('alice', 'POST', '/api/groups/members/remove', { workspaceId: groupId(), memberId: 'u-bob' })).status, 200);
      assert.equal((await api('bob', 'GET', `/api/groups/messages?workspaceId=${groupId()}`)).status, 403);
      assert.ok(!(await api('bob', 'GET', '/api/sync')).body.workspaces.some((ws) => ws.id === groupId()));
    });

    await tStep('only the group owner can dissolve a group and all group data is removed', async () => {
      const wsId = groupId();
      assert.equal((await api('bob', 'POST', '/api/workspaces/dissolve', { workspaceId: wsId })).status, 403);
      assert.equal((await api('alice', 'POST', '/api/groups/messages', { workspaceId: wsId, body: '解散前的消息' })).status, 201);
      const dissolved = await api('alice', 'POST', '/api/workspaces/dissolve', { workspaceId: wsId });
      assert.equal(dissolved.status, 200);
      assert.equal((await api('alice', 'GET', `/api/groups/messages?workspaceId=${wsId}`)).status, 404);
      assert.ok(!(await api('alice', 'GET', '/api/sync')).body.workspaces.some((ws) => ws.id === wsId));
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('group roles: owner assigns sub-admins, sub-admins share management powers and assign tasks to review/done', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-roles-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const users = [
    { id: 'u-alice', email: 'alice@example.com', name: 'Alice', token: 'token-role-alice' },
    { id: 'u-bob', email: 'bob@example.com', name: 'Bob', token: 'token-role-bob' },
    { id: 'u-carol', email: 'carol@example.com', name: 'Carol', token: 'token-role-carol' },
    { id: 'u-dave', email: 'dave@example.com', name: 'Dave', token: 'token-role-dave' },
  ];
  // All accounts are regular platform members: workspace owner and sub-admins must still manage.
  const seed = {
    users: Object.fromEntries(users.map((u) => [u.email, {
      id: u.id, email: u.email, name: u.name, role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now,
    }])),
    sessions: Object.fromEntries(users.map((u) => [sha256(u.token), { email: u.email, createdAt: now, expiresAt: now + 3600_000 }])),
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const tokens = Object.fromEntries(users.map((u) => [u.name.toLowerCase(), u.token]));
  const api = async (who, method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }

    const created = await api('alice', 'POST', '/api/workspaces', { name: '角色测试群' });
    assert.equal(created.status, 201);
    const wsId = created.body.workspace.id;
    for (const who of ['bob', 'carol', 'dave']) {
      const invite = await api('alice', 'POST', '/api/workspaces/invite', { workspaceId: wsId, email: `${who}@example.com` });
      assert.equal(invite.status, 200);
    }
    const roleJoinRequests = await api('alice', 'GET', `/api/groups/join-requests?workspaceId=${wsId}`);
    for (const request of roleJoinRequests.body.requests) {
      assert.equal((await api('alice', 'POST', '/api/groups/join-requests/review', { requestId: request.id, decision: 'approve' })).status, 200);
    }
    const taskTs = Date.now();
    const sync = await api('alice', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ id: 'task-role-1', title: '角色联调任务', prompt: '验证分管理员指派', status: 'todo', priority: '中', workspaceId: wsId, updatedAt: taskTs }],
    });
    assert.equal(sync.status, 200);

    // 普通成员不能分配分管理员
    assert.equal((await api('bob', 'POST', '/api/groups/update', { workspaceId: wsId, adminIds: ['u-bob'] })).status, 403);

    // 总管理员分配 Bob 为分管理员
    const promoteBob = await api('alice', 'POST', '/api/groups/update', { workspaceId: wsId, adminIds: ['u-bob'] });
    assert.equal(promoteBob.status, 200);
    assert.deepEqual(promoteBob.body.workspace.adminIds, ['u-bob']);
    const bobView = (await api('bob', 'GET', '/api/sync')).body.workspaces.find((ws) => ws.id === wsId);
    assert.equal(bobView.role, 'admin');

    // 分管理员不能替群主调整管理员名单，群主保留唯一的设定权限
    const bobPromoteCarol = await api('bob', 'POST', '/api/groups/update', { workspaceId: wsId, adminIds: ['u-bob', 'u-carol', 'u-alice'] });
    assert.equal(bobPromoteCarol.status, 200);
    assert.deepEqual(bobPromoteCarol.body.workspace.adminIds, ['u-bob']);
    const bobDemoteCarol = await api('bob', 'POST', '/api/groups/update', { workspaceId: wsId, adminIds: ['u-bob'] });
    assert.deepEqual(bobDemoteCarol.body.workspace.adminIds, ['u-bob']);

    // 指派到待审核（分到普通成员）
    const toReview = await api('bob', 'POST', '/api/admin/tasks/assign', {
      taskId: 'task-role-1', assigneeId: 'u-carol', assignmentPrompt: '请复核', status: 'review',
    });
    assert.equal(toReview.status, 200);
    assert.equal(toReview.body.task.status, 'review');
    assert.equal(toReview.body.task.assigneeId, 'u-carol');
    assert.equal(toReview.body.task.assignee, 'Carol');

    // 分管理员给自己分配任务，无需到审核直接到已完成
    const selfDone = await api('bob', 'POST', '/api/admin/tasks/assign', {
      taskId: 'task-role-1', assigneeId: 'u-bob', assignmentPrompt: '自己处理并直接完成', status: 'done',
    });
    assert.equal(selfDone.status, 200);
    assert.equal(selfDone.body.task.assigneeId, 'u-bob');
    assert.equal(selfDone.body.task.status, 'done');

    // 分管理员通过普通 /api/sync 推送的指派不会被服务端覆盖
    const later = Date.now() + 5000;
    await api('bob', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ id: 'task-role-1', title: '角色联调任务', prompt: '验证分管理员指派', status: 'review', priority: '中', assignee: 'Carol', assigneeId: 'u-carol', workspaceId: wsId, updatedAt: later }],
    });
    const aliceTasks = (await api('alice', 'GET', '/api/sync')).body.tasks;
    const persisted = aliceTasks.find((t) => t.id === 'task-role-1');
    assert.equal(persisted.assigneeId, 'u-carol');
    assert.equal(persisted.status, 'review');

    // 普通成员仍不能调用指派接口
    assert.equal((await api('carol', 'POST', '/api/admin/tasks/assign', { taskId: 'task-role-1', assigneeId: 'u-carol' })).status, 403);

    // 分管理员可移除团队成员，但不能移除总管理员，也不能把任务分给已移出成员
    const removeDave = await api('bob', 'POST', '/api/groups/members/remove', { workspaceId: wsId, memberId: 'u-dave' });
    assert.equal(removeDave.status, 200);
    assert.ok(!removeDave.body.workspace.memberIds.includes('u-dave'));
    assert.equal((await api('bob', 'POST', '/api/groups/members/remove', { workspaceId: wsId, memberId: 'u-alice' })).status, 400);
    assert.equal((await api('bob', 'POST', '/api/admin/tasks/assign', { taskId: 'task-role-1', assigneeId: 'u-dave' })).status, 403);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('E2E sync stores ciphertext and exposes only routing metadata', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-e2e-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const token = 'token-e2e';
  const seed = {
    users: { 'alice@example.com': { id: 'u-alice', email: 'alice@example.com', name: 'Alice', role: 'admin', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now } },
    sessions: { [sha256(token)]: { email: 'alice@example.com', createdAt: now, expiresAt: now + 3600_000 } },
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const ciphertext = `e2e-teams:v1:${Buffer.from('iv').toString('base64')}:${Buffer.from('ciphertext containing no plaintext').toString('base64')}`;
    const pushed = await api('POST', '/api/e2e/sync', {
      workspaces: [{ id: 'ws-e2e', ownerId: 'u-alice', memberIds: ['u-alice'], adminIds: ['u-alice'], isPersonal: false, updatedAt: now, routes: [{ id: 'task-e2e', status: 'todo', priority: '高', assigneeId: 'u-alice', updatedAt: now }], ciphertext }],
    });
    assert.equal(pushed.status, 200);
    assert.equal(pushed.body.encrypted, true);
    assert.equal(pushed.body.workspaces[0].ciphertext, ciphertext);
    assert.equal(pushed.body.workspaces[0].routes[0].id, 'task-e2e');
    const disk = await fs.promises.readFile(dataFile, 'utf8');
    assert.ok(!disk.includes('机密任务正文'));
    const pulled = await api('GET', '/api/e2e/sync');
    assert.equal(pulled.status, 200);
    assert.equal(pulled.body.workspaces.length, 1);
    assert.equal(pulled.body.workspaces[0].ciphertext, ciphertext);

    // A newer client snapshot may omit a task created by another device. The
    // server must retain the existing routing row until an explicit tombstone
    // arrives instead of dropping it during snapshot replacement.
    const secondCiphertext = `${ciphertext.slice(0, -1)}A`;
    const merged = await api('POST', '/api/e2e/sync', {
      workspaces: [{
        id: 'ws-e2e', ownerId: 'u-alice', memberIds: ['u-alice'], adminIds: ['u-alice'], isPersonal: false,
        updatedAt: now + 1,
        routes: [{ id: 'task-e2e-2', status: 'doing', priority: '中', assigneeId: 'u-alice', updatedAt: now + 1 }],
        ciphertext: secondCiphertext,
      }],
    });
    assert.equal(merged.status, 200);
    assert.deepEqual(merged.body.workspaces[0].routes.map((route) => route.id).sort(), ['task-e2e', 'task-e2e-2']);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

async function tStep(name, fn) {
  await fn();
  process.stdout.write(`  ✓ ${name}\n`);
}

test('review workflow: members submit to review, organizers/admins review and re-edit after review, review fields persist', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-review-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const users = [
    { id: 'u-alice', email: 'alice@example.com', name: 'Alice', token: '{{SECRET_3wpu37lk}}' },
    { id: 'u-bob', email: 'bob@example.com', name: 'Bob', token: '{{SECRET_xa7lyshz}}' },
    { id: 'u-carol', email: 'carol@example.com', name: 'Carol', token: '{{SECRET_elzk76c2}}' },
  ];
  const seed = {
    users: Object.fromEntries(users.map((u) => [u.email, {
      id: u.id, email: u.email, name: u.name, role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now,
    }])),
    sessions: Object.fromEntries(users.map((u) => [sha256(u.token), { email: u.email, createdAt: now, expiresAt: now + 3600_000 }])),
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const tokens = Object.fromEntries(users.map((u) => [u.name.toLowerCase(), u.token]));
  const api = async (who, method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const taskById = async (who, id) => (await api(who, 'GET', '/api/sync')).body.tasks.find((t) => t.id === id);

  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const created = await api('alice', 'POST', '/api/workspaces', { name: '审核测试群' });
    const wsId = created.body.workspace.id;
    for (const who of ['bob', 'carol']) {
      await api('alice', 'POST', '/api/workspaces/invite', { workspaceId: wsId, email: `${who}@example.com` });
    }
    const reviewJoinRequests = await api('alice', 'GET', `/api/groups/join-requests?workspaceId=${wsId}`);
    for (const request of reviewJoinRequests.body.requests) {
      assert.equal((await api('alice', 'POST', '/api/groups/join-requests/review', { requestId: request.id, decision: 'approve' })).status, 200);
    }
    await api('alice', 'POST', '/api/groups/update', { workspaceId: wsId, adminIds: ['u-bob'] });
    const t0 = Date.now();
    await api('alice', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ id: 'task-rev-1', title: '成员的任务', prompt: '原始需求', status: 'doing', priority: '中', assignee: 'Carol', assigneeId: 'u-carol', workspaceId: wsId, updatedAt: t0 }],
    });

    // 1. Member cannot mark done directly; server clamps to review and strips forged review fields.
    await api('carol', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ id: 'task-rev-1', title: '成员的任务', prompt: '原始需求', status: 'done', priority: '中', workspaceId: wsId, reviewedBy: 'Carol', reviewNote: '自己通过', updatedAt: t0 + 10 }],
    });
    let persisted = await taskById('alice', 'task-rev-1');
    assert.equal(persisted.status, 'review');
    assert.equal(persisted.reviewedBy, '');
    assert.equal(persisted.reviewNote, '');

    // 2. Member cannot edit content or pull a task out of review.
    await api('carol', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ id: 'task-rev-1', title: '被篡改标题', prompt: '篡改提示词', status: 'doing', priority: '低', workspaceId: wsId, updatedAt: t0 + 20 }],
    });
    persisted = await taskById('alice', 'task-rev-1');
    assert.equal(persisted.status, 'review');
    assert.equal(persisted.title, '成员的任务');
    assert.equal(persisted.prompt, '原始需求');

    // 3. Sub-admin (Bob) rejects with reviewNote -> status doing + reviewNote visible to member.
    await api('bob', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ ...persisted, status: 'doing', reviewNote: '请补充错误分支测试', reviewedBy: 'Bob', reviewedById: 'u-bob', reviewedAt: t0 + 30, updatedAt: t0 + 30 }],
    });
    persisted = await taskById('carol', 'task-rev-1');
    assert.equal(persisted.status, 'doing');
    assert.equal(persisted.reviewNote, '请补充错误分支测试');
    assert.equal(persisted.reviewedBy, 'Bob');

    // 4. Member resubmits (doing -> review), owner approves with reviewedBy/reviewedAt and reassigns assignee in the same post-review edit.
    await api('carol', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ ...persisted, status: 'review', updatedAt: t0 + 40 }],
    });
    persisted = await taskById('alice', 'task-rev-1');
    assert.equal(persisted.status, 'review');

    await api('alice', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ ...persisted, status: 'done', assignee: 'Bob', assigneeId: 'u-bob', reviewedBy: 'Alice', reviewedById: 'u-alice', reviewedAt: t0 + 50, reviewNote: '通过验收', updatedAt: t0 + 50 }],
    });
    persisted = await taskById('carol', 'task-rev-1');
    assert.equal(persisted.status, 'done');
    assert.equal(persisted.assigneeId, 'u-bob');
    assert.equal(persisted.reviewedBy, 'Alice');
    assert.equal(persisted.reviewedById, 'u-alice');
    assert.equal(persisted.reviewedAt, t0 + 50);
    assert.equal(persisted.reviewNote, '通过验收');

    // 5. Member cannot reopen an approved task or edit it after review; owner can do secondary edits.
    await api('carol', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ ...persisted, title: '成员二次改标题', status: 'doing', updatedAt: t0 + 60 }],
    });
    persisted = await taskById('alice', 'task-rev-1');
    assert.equal(persisted.status, 'done');
    assert.equal(persisted.title, '成员的任务');

    await api('alice', 'POST', '/api/sync', {
      workspaces: [],
      tasks: [{ ...persisted, title: '审核后二次编辑标题', assignee: 'Carol', assigneeId: 'u-carol', updatedAt: t0 + 70 }],
    });
    persisted = await taskById('carol', 'task-rev-1');
    assert.equal(persisted.title, '审核后二次编辑标题');
    assert.equal(persisted.assigneeId, 'u-carol');
    assert.equal(persisted.reviewNote, '通过验收');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('regular members cannot delete reviewed or completed tasks through sync tombstones', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-delete-guard-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const users = [
    { id: 'u-alice', email: 'alice@example.com', name: 'Alice', token: 'token-delete-alice' },
    { id: 'u-bob', email: 'bob@example.com', name: 'Bob', token: 'token-delete-bob' },
  ];
  const seed = {
    users: Object.fromEntries(users.map((u) => [u.email, {
      id: u.id, email: u.email, name: u.name, role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now,
    }])),
    sessions: Object.fromEntries(users.map((u) => [sha256(u.token), { email: u.email, createdAt: now, expiresAt: now + 3600_000 }])),
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const tokens = Object.fromEntries(users.map((u) => [u.name.toLowerCase(), u.token]));
  const api = async (who, method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[who]}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const created = await api('alice', 'POST', '/api/workspaces', { name: '删除权限测试群' });
    const workspaceId = created.body.workspace.id;
    await api('alice', 'POST', '/api/workspaces/invite', { workspaceId, email: 'bob@example.com' });
    const requests = await api('alice', 'GET', `/api/groups/join-requests?workspaceId=${workspaceId}`);
    const request = requests.body.requests.find((entry) => entry.requesterEmail === 'bob@example.com');
    assert.ok(request);
    assert.equal((await api('alice', 'POST', '/api/groups/join-requests/review', { requestId: request.id, decision: 'approve' })).status, 200);
    await api('alice', 'POST', '/api/sync', {
      tasks: [
        { id: 'reviewed-delete-task', title: 'review', status: 'review', priority: '中', workspaceId, updatedAt: now },
        { id: 'done-delete-task', title: 'done', status: 'done', priority: '中', workspaceId, updatedAt: now + 1 },
      ],
    });
    const attempted = await api('bob', 'POST', '/api/sync', {
      deletedIds: { 'reviewed-delete-task': now + 100, 'done-delete-task': now + 100 },
    });
    assert.equal(attempted.status, 200);
    const snapshot = await api('alice', 'GET', '/api/sync');
    assert.ok(snapshot.body.tasks.some((task) => task.id === 'reviewed-delete-task'));
    assert.ok(snapshot.body.tasks.some((task) => task.id === 'done-delete-task'));
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('regular members cannot delete reviewed or completed E2E routes through sync tombstones', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-e2e-delete-guard-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const aliceToken = 'token-e2e-delete-alice';
  const bobToken = 'token-e2e-delete-bob';
  const ciphertext = `e2e-teams:v1:${Buffer.from('iv').toString('base64')}:${Buffer.from('ciphertext').toString('base64')}`;
  const seed = {
    users: {
      'alice@example.com': { id: 'u-alice', email: 'alice@example.com', name: 'Alice', role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now },
      'bob@example.com': { id: 'u-bob', email: 'bob@example.com', name: 'Bob', role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now },
    },
    sessions: {
      [sha256(aliceToken)]: { email: 'alice@example.com', createdAt: now, expiresAt: now + 3600_000 },
      [sha256(bobToken)]: { email: 'bob@example.com', createdAt: now, expiresAt: now + 3600_000 },
    },
    workspaces: {
      'ws-e2e-delete': {
        id: 'ws-e2e-delete', name: '加密工作区', ownerId: 'u-alice', memberIds: ['u-alice', 'u-bob'], adminIds: ['u-alice'],
        isPersonal: false, e2e: true, createdAt: now, updatedAt: now,
      },
    },
    encryptedWorkspaces: {
      'ws-e2e-delete': {
        id: 'ws-e2e-delete', ownerId: 'u-alice', memberIds: ['u-alice', 'u-bob'], adminIds: ['u-alice'], updatedAt: now,
        routes: [
          { id: 'e2e-review-delete-task', status: 'review', priority: '中', updatedAt: now, workspaceId: 'ws-e2e-delete' },
          { id: 'e2e-done-delete-task', status: 'done', priority: '中', updatedAt: now + 1, workspaceId: 'ws-e2e-delete' },
        ],
        ciphertext,
      },
    },
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const api = async (token, method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const attempted = await api(bobToken, 'POST', '/api/e2e/sync', {
      deletedIds: { 'e2e-review-delete-task': now + 100, 'e2e-done-delete-task': now + 100 },
    });
    assert.equal(attempted.status, 200);
    const snapshot = await api(aliceToken, 'GET', '/api/e2e/sync');
    assert.deepEqual(snapshot.body.workspaces[0].routes.map((route) => route.id).sort(), ['e2e-done-delete-task', 'e2e-review-delete-task']);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sync bounds forged future timestamps so one client cannot lock the conflict clock', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-timestamp-guard-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const now = Date.now();
  const token = 'token-timestamp-guard';
  const seed = {
    users: {
      'bob@example.com': { id: 'u-bob', email: 'bob@example.com', name: 'Bob', role: 'member', salt: 'salt', hash: 'hash', passwordSetAt: now, createdAt: now },
    },
    sessions: { [sha256(token)]: { email: 'bob@example.com', createdAt: now, expiresAt: now + 3600_000 } },
  };
  await fs.promises.writeFile(dataFile, JSON.stringify(seed));
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, TEAMS_HOST: '127.0.0.1', TEAMS_PORT: String(port), TEAMS_DATA_FILE: dataFile, TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, route, body) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const saved = await api('POST', '/api/sync', {
      tasks: [{ id: 'future-clock-task', title: 'local task', status: 'todo', updatedAt: Number.MAX_VALUE }],
    });
    assert.equal(saved.status, 200);
    const task = saved.body.tasks.find((entry) => entry.id === 'future-clock-task');
    assert.ok(task);
    assert.ok(task.updatedAt < Number.MAX_VALUE);

    const deleted = await api('POST', '/api/sync', { deletedIds: { 'future-clock-task': Number.MAX_VALUE } });
    assert.equal(deleted.status, 200);
    assert.ok(deleted.body.deletedIds['future-clock-task'] < Number.MAX_VALUE);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});
