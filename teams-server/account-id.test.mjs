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

test('account ID: required on registration, unique, and usable for invites with email fallback', async (t) => {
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

  async function register(email, accountId, name) {
    const reqRes = await api('POST', '/api/auth/request-code', { email, mode: 'register', accountId });
    assert.equal(reqRes.status, 200, JSON.stringify(reqRes.body));
    const code = codes.get(email);
    assert.ok(code, `captured verification code for ${email}`);
    const verify = await api('POST', '/api/auth/verify-code', { email, code, name, accountId });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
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

    await t.test('request-code rejects missing or malformed accountId for register', async () => {
      assert.equal((await api('POST', '/api/auth/request-code', { email: 'a@example.com', mode: 'register' })).status, 400);
      assert.equal((await api('POST', '/api/auth/request-code', { email: 'a@example.com', mode: 'register', accountId: 'ab' })).status, 400);
      assert.equal((await api('POST', '/api/auth/request-code', { email: 'a@example.com', mode: 'register', accountId: 'bad id!' })).status, 400);
    });

    await t.test('verify-code without accountId fails without consuming the email code or creating user', async () => {
      const email = 'noacct@example.com';
      assert.equal((await api('POST', '/api/auth/request-code', { email, mode: 'register', accountId: 'valid_01' })).status, 200);
      const code = codes.get(email);
      const missing = await api('POST', '/api/auth/verify-code', { email, code, name: 'NoAcct' });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.code, 'ACCOUNT_ID_REQUIRED');
      const retry = await api('POST', '/api/auth/verify-code', { email, code, name: 'NoAcct', accountId: 'valid_01' });
      assert.equal(retry.status, 200, 'original verification code remains usable after accountId validation failure');
      await api('POST', '/api/auth/password', { challengeToken: retry.body.challengeToken, password: 'test-password-123' });
    });

    await t.test('registers with normalized unique accountId and rejects duplicates', async () => {
      const alice = await register('alice@example.com', 'Alice_01', 'Alice');
      assert.equal(alice.user.accountId, 'alice_01');
      globalThis.__aliceToken = alice.token;

      const dup = await api('POST', '/api/auth/request-code', { email: 'other@example.com', mode: 'register', accountId: 'ALICE_01' });
      assert.equal(dup.status, 409);

      const dupVerify = await api('POST', '/api/auth/verify-code', { email: 'other@example.com', code: '123456', accountId: 'alice_01' });
      assert.notEqual(dupVerify.status, 200);
    });

    let groupId = '';
    await t.test('invite by unregistered accountId waits for approval, email still works', async () => {
      const token = globalThis.__aliceToken;
      const created = await api('POST', '/api/workspaces', { name: '账号ID测试群' }, token);
      groupId = created.body.workspace.id;

      const pending = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, identifier: 'Bob_02' }, token);
      assert.equal(pending.status, 200);
      assert.equal(pending.body.status, 'pending');
      assert.equal(pending.body.workspace.invitedCount, 1);

      const invalid = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, identifier: 'x' }, token);
      assert.equal(invalid.status, 400);

      const bob = await register('bob@example.com', 'BOB_02', 'Bob');
      assert.equal(bob.user.accountId, 'bob_02');
      const requests = await api('GET', `/api/groups/join-requests?workspaceId=${groupId}`, undefined, token);
      const bobRequest = requests.body.requests.find((request) => request.requesterAccountId === 'bob_02');
      assert.ok(bobRequest, 'registered invite should be visible as a pending request');
      assert.equal((await api('POST', '/api/groups/join-requests/review', { requestId: bobRequest.id, decision: 'approve' }, token)).status, 200);
      const bobSync = await api('GET', '/api/sync', undefined, bob.token);
      assert.ok(bobSync.body.workspaces.some((ws) => ws.id === groupId), 'bob joins after approval');

      const afterSync = await api('GET', '/api/sync', undefined, token);
      const ws = afterSync.body.workspaces.find((w) => w.id === groupId);
      assert.equal(ws.invitedCount, 0);
      assert.ok(ws.members.some((m) => m.accountId === 'bob_02'));

      // Legacy email payload still works.
      const carol = await register('carol@example.com', 'carol03', 'Carol');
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
      const removed = await api('POST', '/api/groups/members/remove', { workspaceId: groupId, memberId: ws.members.find((m) => m.accountId === 'bob_02').id }, token);
      assert.equal(removed.status, 200);
      const reAdded = await api('POST', '/api/workspaces/invite', { workspaceId: groupId, accountId: 'bob_02' }, token);
      assert.equal(reAdded.status, 200);
      assert.equal(reAdded.body.status, 'pending');
      const bobAgainRequests = await api('GET', `/api/groups/join-requests?workspaceId=${groupId}`, undefined, token);
      const bobAgainRequest = bobAgainRequests.body.requests.find((request) => request.requesterAccountId === 'bob_02');
      assert.ok(bobAgainRequest);
      const reviewedAgain = await api('POST', '/api/groups/join-requests/review', { requestId: bobAgainRequest.id, decision: 'approve' }, token);
      assert.equal(reviewedAgain.status, 200);
      assert.ok(reviewedAgain.body.workspace.members.some((m) => m.accountId === 'bob_02'));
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
