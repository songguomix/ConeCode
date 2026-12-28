import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');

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

test('account ID: automatically assigned, unique, immutable, and usable for invites', async (t) => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'conecode-accountid-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  const port = await freePort();
  const codes = new Map();
  let reqSeq = 0;

  const mailServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(raw || '{}');
      codes.set(payload.to, payload.code);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => mailServer.listen(0, '127.0.0.1', resolve));
  const mailPort = mailServer.address().port;

  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      TEAMS_HOST: '127.0.0.1',
      TEAMS_PORT: String(port),
      TEAMS_DATA_FILE: dataFile,
      TEAMS_PUBLIC_URL: `http://127.0.0.1:${port}`,
      TEAMS_EMAIL_WEBHOOK_URL: `http://127.0.0.1:${mailPort}/send`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;

  const api = async (method, route, body, token = '') => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Real-IP': `10.0.0.${++reqSeq % 250 + 1}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  async function register(email, name) {
    const reqRes = await api('POST', '/api/auth/request-code', { email, mode: 'register' });
    assert.equal(reqRes.status, 200, JSON.stringify(reqRes.body));
    const code = codes.get(email);
    assert.ok(code, `captured verification code for ${email}`);
    const verify = await api('POST', '/api/auth/verify-code', { email, code, name });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
    assert.match(verify.body.user.accountId, /^\d{10}$/);
    const pwd = await api('POST', '/api/auth/password', { challengeToken: verify.body.challengeToken, password: 'test-password-123' });
    assert.equal(pwd.status, 200, JSON.stringify(pwd.body));
    return pwd.body;
  }

  try {
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        fetch(`${base}/api/health`).then((r) => { if (r.ok) { clearInterval(timer); resolve(); } }).catch(() => {});
      }, 60);
    });

    await t.test('register request does not require an accountId and unknown login guides registration', async () => {
      const request = await api('POST', '/api/auth/request-code', { email: 'a@example.com', mode: 'register' });
      assert.equal(request.status, 200, JSON.stringify(request.body));
      const unknown = await api('POST', '/api/auth/request-code', { email: 'unregistered@example.com', mode: 'login' });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.body.code, 'ACCOUNT_NOT_REGISTERED');
      assert.equal(unknown.body.action, 'register');
      assert.match(unknown.body.error, /注册/);
      const unknownWithLegacyId = await api('POST', '/api/auth/request-code', {
        email: 'unregistered-with-id@example.com', mode: 'login', accountId: 'bad id!',
      });
      assert.equal(unknownWithLegacyId.status, 400);
      assert.equal(unknownWithLegacyId.body.code, 'ACCOUNT_NOT_REGISTERED');
      const unknownPassword = await api('POST', '/api/auth/password', {
        email: 'unregistered-password@example.com', password: 'test-password-123',
      });
      assert.equal(unknownPassword.status, 401);
      assert.equal(unknownPassword.body.code, 'ACCOUNT_NOT_REGISTERED');

      const legacyForNewAccount = await api('POST', '/api/auth/request-code', {
        email: 'legacy-new@example.com', mode: 'register', accountId: 'legacy_01',
      });
      assert.equal(legacyForNewAccount.status, 400);
      assert.equal(legacyForNewAccount.body.code, 'ACCOUNT_ID_INVALID');

      const reserved = await api('POST', '/api/auth/request-code', {
        email: 'reserved@example.com', mode: 'register', accountId: '1234567890',
      });
      assert.equal(reserved.status, 200, JSON.stringify(reserved.body));
      const collision = await api('POST', '/api/auth/request-code', {
        email: 'another-reserved@example.com', mode: 'register', accountId: '1234567890',
      });
      assert.equal(collision.status, 409);
      assert.equal(collision.body.code, 'ACCOUNT_ID_TAKEN');
    });

    await t.test('IDs are random and remain bound to the original email account', async () => {
      const alice = await register('alice@example.com', 'Alice');
      const aliceId = alice.user.accountId;
      const otherAlice = await register('other-alice@example.com', 'Alice');
      assert.notEqual(otherAlice.user.accountId, aliceId, 'two new users must never share an account ID');
      const hijack = await api('POST', '/api/auth/request-code', {
        email: 'hijack@example.com', mode: 'register', accountId: aliceId,
      });
      assert.equal(hijack.status, 409, 'an older client cannot claim an existing account ID');
      const loginAgain = await api('POST', '/api/auth/password', { email: 'alice@example.com', password: 'test-password-123' });
      assert.equal(loginAgain.status, 200, JSON.stringify(loginAgain.body));
      assert.equal(loginAgain.body.user.accountId, aliceId, 'a new login must not replace the existing account ID');
      const attemptedReplacement = await api('POST', '/api/auth/request-code', {
        email: 'alice@example.com', mode: 'register', accountId: '0987654321',
      });
      assert.equal(attemptedReplacement.status, 409);
      assert.equal(attemptedReplacement.body.code, 'ACCOUNT_ID_LOCKED');
      globalThis.__aliceToken = alice.token;
    });

    let groupId = '';
    await t.test('invite by an unregistered email waits for registration and approval', async () => {
      const token = globalThis.__aliceToken;
      const created = await api('POST', '/api/workspaces', { name: '账号ID测试群' }, token);
      groupId = created.body.workspace.id;

      const pending = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, identifier: 'bob@example.com' }, token);
      assert.equal(pending.status, 200);
      assert.equal(pending.body.status, 'pending');
      assert.equal(pending.body.workspace.invitedCount, 1);

      const invalid = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, identifier: 'x' }, token);
      assert.equal(invalid.status, 400);

      const bob = await register('bob@example.com', 'Bob');
      const requests = await api('GET', `/api/groups/join-requests?workspaceId=${groupId}`, undefined, token);
      const bobRequest = requests.body.requests.find((request) => request.requesterEmail === 'bob@example.com');
      assert.ok(bobRequest, 'registered invite should be visible as a pending request');
      assert.equal((await api('POST', '/api/groups/join-requests/review', { requestId: bobRequest.id, decision: 'approve' }, token)).status, 200);
      const bobSync = await api('GET', '/api/sync', undefined, bob.token);
      assert.ok(bobSync.body.workspaces.some((ws) => ws.id === groupId), 'bob joins after approval');

      const afterSync = await api('GET', '/api/sync', undefined, token);
      const ws = afterSync.body.workspaces.find((w) => w.id === groupId);
      assert.equal(ws.invitedCount, 0);
      assert.ok(ws.members.some((m) => m.accountId === bob.user.accountId));

      // Legacy email payload still works.
      const carol = await register('carol@example.com', 'Carol');
      const byEmail = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, email: 'carol@example.com' }, token);
      assert.equal(byEmail.status, 200);
      assert.equal(byEmail.body.status, 'pending');
      const carolRequests = await api('GET', `/api/groups/join-requests?workspaceId=${groupId}`, undefined, token);
      const carolRequest = carolRequests.body.requests.find((request) => request.requesterEmail === 'carol@example.com');
      assert.ok(carolRequest);
      assert.equal((await api('POST', '/api/groups/join-requests/review', { requestId: carolRequest.id, decision: 'approve' }, token)).status, 200);
      const byEmailAgain = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, identifier: 'carol03@x' }, token);
      assert.equal(byEmailAgain.status, 400, 'invalid accountId rejected cleanly');
      void carol;

      // Invite by accountId directly for an already registered user after removal.
      const removed = await api('POST', '/api/groups/members/remove', { workspaceId: groupId, memberId: ws.members.find((m) => m.accountId === bob.user.accountId).id }, token);
      assert.equal(removed.status, 200);
      const reAdded = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, accountId: bob.user.accountId }, token);
      assert.equal(reAdded.status, 200);
      assert.equal(reAdded.body.status, 'pending');
      const bobAgainRequests = await api('GET', `/api/groups/join-requests?workspaceId=${groupId}`, undefined, token);
      const bobAgainRequest = bobAgainRequests.body.requests.find((request) => request.requesterAccountId === bob.user.accountId);
      assert.ok(bobAgainRequest);
      const reviewedAgain = await api('POST', '/api/groups/join-requests/review', { requestId: bobAgainRequest.id, decision: 'approve' }, token);
      assert.equal(reviewedAgain.status, 200);
      assert.ok(reviewedAgain.body.workspace.members.some((m) => m.accountId === bob.user.accountId));
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await new Promise((resolve) => mailServer.close(resolve));
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});
