import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');

const HOST = process.env.TEAMS_HOST || '127.0.0.1';
const PORT = Number(process.env.TEAMS_PORT || process.env.PORT || 3012);
const PUBLIC_URL = (process.env.TEAMS_PUBLIC_URL || `http://${HOST}:${PORT}`).replace(/\/$/, '');
const DATA_FILE = process.env.TEAMS_DATA_FILE || '/var/lib/conecode-teams/data.json';
const ADMIN_EMAIL = (process.env.TEAMS_ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.TEAMS_ADMIN_PASSWORD || '';
const TOKEN_TTL_MS = Number(process.env.TEAMS_TOKEN_TTL_SECONDS || 30 * 24 * 3600) * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = new Set(['todo', 'doing', 'review', 'done']);
const PRIORITIES = new Set(['高', '中', '低', 'high', 'medium', 'low']);

const emptyDb = () => ({
  users: {},
  sessions: {},
  workspaces: {},
  tasks: {},
  // Connector records contain only provider metadata. OAuth refresh tokens and
  // GitHub PATs stay in the user's desktop safe-storage or a managed secret
  // vault and are never persisted in this file.
  connectors: {},
  deletedTasks: {},
  deletedWorkspaces: {},
  revision: 1,
});

function loadDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...emptyDb(), ...parsed };
  } catch {
    return emptyDb();
  }
}

let db = loadDb();
let writeChain = Promise.resolve();

function persistSoon() {
  const snapshot = JSON.stringify(db);
  const tmp = `${DATA_FILE}.tmp`;
  writeChain = writeChain.then(async () => {
    await fs.promises.mkdir(path.dirname(DATA_FILE), { recursive: true });
    await fs.promises.writeFile(tmp, snapshot, { mode: 0o600 });
    await fs.promises.rename(tmp, DATA_FILE);
  }).catch((err) => console.error('[teams] persist error:', err.message));
  return writeChain;
}

const nowMs = () => Date.now();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const userIdForEmail = (email) => 'u-' + sha256(email).slice(0, 16);
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');

function verifyPassword(user, password) {
  const digest = Buffer.from(hashPassword(password, user.salt), 'hex');
  const expected = Buffer.from(user.hash, 'hex');
  return digest.length === expected.length && crypto.timingSafeEqual(digest, expected);
}

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role || 'member' };
}

function publicWorkspace(ws, uid) {
  return {
    id: ws.id,
    name: ws.name,
    rootPath: ws.rootPath || '',
    owner: ws.owner || '',
    deviceLabel: ws.deviceLabel || '',
    lastSyncedAt: ws.lastSyncedAt || ws.updatedAt || 0,
    updatedAt: ws.updatedAt || 0,
    ownerId: ws.ownerId,
    memberIds: Array.isArray(ws.memberIds) ? ws.memberIds : [],
    isPersonal: !!ws.isPersonal,
    role: ws.ownerId === uid ? 'owner' : 'member',
    members: (Array.isArray(ws.memberIds) ? ws.memberIds : []).map((mid) => Object.values(db.users).find((u) => u.id === mid)).filter(Boolean).map((u) => ({ id: u.id, name: u.name, email: u.email })),
    invitedCount: Array.isArray(ws.invitedEmails) ? ws.invitedEmails.length : 0,
  };
}

function publicConnector(connector) {
  return {
    id: connector.id,
    provider: connector.provider,
    scope: connector.scope,
    workspaceId: connector.workspaceId || '',
    target: connector.target,
    label: connector.label || connector.target,
    status: connector.status || 'configured',
    updatedAt: connector.updatedAt || 0,
  };
}

function createPersonalWorkspace(user) {
  const id = `ws-p-${user.id}`;
  if (!db.workspaces[id]) {
    const ts = nowMs();
    db.workspaces[id] = {
      id,
      name: `${user.name}的个人空间`,
      rootPath: '',
      owner: user.name,
      ownerId: user.id,
      memberIds: [user.id],
      deviceLabel: '个人空间',
      isPersonal: true,
      lastSyncedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    };
  }
  return db.workspaces[id];
}

function resolvePendingInvites(user) {
  const memberId = user.id;
  let changed = false;
  for (const ws of Object.values(db.workspaces)) {
    if (!Array.isArray(ws.invitedEmails) || !ws.invitedEmails.length) continue;
    if (ws.invitedEmails.includes(user.email)) {
      ws.invitedEmails = ws.invitedEmails.filter((e) => e !== user.email);
      ws.memberIds = Array.from(new Set([...(ws.memberIds || []), memberId]));
      ws.updatedAt = nowMs();
      changed = true;
    }
  }
  if (changed) db.revision++;
  return changed;
}

function ensureBootstrapAdmin() {
  if (!ADMIN_EMAIL || !EMAIL_RE.test(ADMIN_EMAIL)) return;
  const existing = db.users[ADMIN_EMAIL];
  if (existing) {
    if (ADMIN_PASSWORD && !verifyPassword(existing, ADMIN_PASSWORD)) {
      existing.salt = crypto.randomBytes(16).toString('hex');
      existing.hash = hashPassword(ADMIN_PASSWORD, existing.salt);
      db.revision++;
      persistSoon();
    }
    createPersonalWorkspace(existing);
    return;
  }
  if (!ADMIN_PASSWORD) return;
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: userIdForEmail(ADMIN_EMAIL),
    email: ADMIN_EMAIL,
    name: '管理员',
    role: 'admin',
    salt,
    hash: hashPassword(ADMIN_PASSWORD, salt),
    createdAt: nowMs(),
  };
  db.users[ADMIN_EMAIL] = user;
  createPersonalWorkspace(user);
  db.revision++;
  persistSoon();
}
ensureBootstrapAdmin();

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenKey = sha256(token);
  const ts = nowMs();
  for (const [k, s] of Object.entries(db.sessions)) {
    if (!s || s.expiresAt < ts) delete db.sessions[k];
  }
  db.sessions[tokenKey] = { email: user.email, createdAt: ts, expiresAt: ts + TOKEN_TTL_MS };
  persistSoon();
  return token;
}

function readSessionCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === 'teams_session') return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function sessionCookieHeader(req, token, maxAge) {
  const secure = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? '; Secure' : '';
  return `teams_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function getAuthUser(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const rawToken = match ? match[1].trim() : readSessionCookie(req);
  if (!rawToken) return null;
  const key = sha256(rawToken);
  const session = db.sessions[key];
  if (!session) return null;
  if (session.expiresAt <= nowMs()) {
    delete db.sessions[key];
    persistSoon();
    return null;
  }
  return db.users[session.email] || null;
}

function isMemberOf(ws, user) {
  return ws && (ws.ownerId === user.id || (Array.isArray(ws.memberIds) && ws.memberIds.includes(user.id)));
}

function visibleWorkspacesFor(user) {
  return Object.values(db.workspaces).filter((ws) => isMemberOf(ws, user));
}

function snapshotFor(user) {
  const workspaces = visibleWorkspacesFor(user);
  const visibleIds = new Set(workspaces.map((w) => w.id));
  const tasks = Object.values(db.tasks).filter((t) => visibleIds.has(t.workspaceId));
  const deletedIds = {};
  for (const [id, entry] of Object.entries(db.deletedTasks)) {
    if (entry && visibleIds.has(entry.workspaceId)) deletedIds[id] = entry.at;
  }
  const deletedWorkspaceIds = {};
  for (const [id, entry] of Object.entries(db.deletedWorkspaces)) {
    if (entry && Array.isArray(entry.memberIds) && entry.memberIds.includes(user.id)) deletedWorkspaceIds[id] = entry.at;
  }
  return {
    ok: true,
    tasks,
    workspaces: workspaces.map((ws) => publicWorkspace(ws, user.id)),
    connectors: Object.values(db.connectors || {})
      .filter((connector) => connector && connector.ownerId === user.id)
      .map(publicConnector),
    deletedIds,
    deletedWorkspaceIds,
    revision: db.revision,
    serverTime: nowMs(),
    user: publicUser(user),
  };
}

// Simple per-IP rate limiter for auth endpoints.
const buckets = new Map();
function rateLimit(ip, scope, limit, windowMs) {
  const key = `${scope}:${ip}`;
  const now = nowMs();
  const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) {
    buckets.set(key, list);
    return false;
  }
  list.push(now);
  buckets.set(key, list);
  return true;
}

function sendJson(res, status, body, origin = '*', extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return await new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad shape');
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('请求 JSON 格式无效'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function sanitizeTask(raw, fallbackWorkspaceId, now) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 120) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 300) : '';
  if (!title) return null;
  const status = STATUSES.has(raw.status) ? raw.status : 'todo';
  const priority = PRIORITIES.has(raw.priority) ? raw.priority : '中';
  const ts = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : now;
  return {
    id: raw.id,
    title,
    prompt: typeof raw.prompt === 'string' ? raw.prompt.slice(0, 50000) : title,
    assignee: typeof raw.assignee === 'string' ? raw.assignee.slice(0, 80) : '',
    functionName: typeof raw.functionName === 'string' ? raw.functionName.slice(0, 80) : '',
    status,
    priority,
    workspaceId: fallbackWorkspaceId,
    updatedAt: ts,
  };
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const origin = req.headers.origin || '*';
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }

  if (method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'conecode-teams', revision: db.revision, serverTime: nowMs() }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/auth/register') {
    if (!rateLimit(ip, 'register', 15, 3600_000)) {
      return sendJson(res, 429, { ok: false, error: '注册请求过于频繁，请稍后再试' }, origin);
    }
    const body = await readJsonBody(req, 64 * 1024);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 50) : '';
    if (!EMAIL_RE.test(email) || email.length > 254) return sendJson(res, 400, { ok: false, error: '请输入有效的邮箱地址' }, origin);
    if (password.length < 8 || password.length > 512) return sendJson(res, 400, { ok: false, error: '密码长度至少 8 位' }, origin);
    if (!name) return sendJson(res, 400, { ok: false, error: '请填写姓名或昵称' }, origin);
    if (db.users[email]) return sendJson(res, 409, { ok: false, error: '该邮箱已注册，请直接登录' }, origin);
    const salt = crypto.randomBytes(16).toString('hex');
    const user = { id: userIdForEmail(email), email, name, role: 'member', salt, hash: hashPassword(password, salt), createdAt: nowMs() };
    db.users[email] = user;
    createPersonalWorkspace(user);
    resolvePendingInvites(user);
    db.revision++;
    const token = createSession(user);
    await persistSoon();
    return sendJson(res, 201, { ok: true, token, email, user: publicUser(user) }, origin, { 'Set-Cookie': sessionCookieHeader(req, token, Math.floor(TOKEN_TTL_MS / 1000)) });
  }

  if (method === 'POST' && url.pathname === '/api/auth/login') {
    if (!rateLimit(ip, 'login', 20, 600_000)) {
      return sendJson(res, 429, { ok: false, error: '登录尝试过于频繁，请稍后再试' }, origin);
    }
    const body = await readJsonBody(req, 64 * 1024);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const user = db.users[email];
    if (!user || !password || !verifyPassword(user, password)) {
      return sendJson(res, 401, { ok: false, error: '邮箱或密码不正确' }, origin);
    }
    createPersonalWorkspace(user);
    resolvePendingInvites(user);
    db.revision++;
    const token = createSession(user);
    await persistSoon();
    return sendJson(res, 200, { ok: true, token, email, user: publicUser(user) }, origin, { 'Set-Cookie': sessionCookieHeader(req, token, Math.floor(TOKEN_TTL_MS / 1000)) });
  }

  // Everything below requires a valid Bearer token.
  const user = getAuthUser(req);
  if (!user) return sendJson(res, 401, { ok: false, error: '未授权或登录已过期，请重新登录' }, origin);
  createPersonalWorkspace(user);

  if (method === 'GET' && url.pathname === '/api/auth/me') {
    return sendJson(res, 200, { ok: true, user: publicUser(user) }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/auth/logout') {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    const rawToken = match ? match[1].trim() : readSessionCookie(req);
    if (rawToken) {
      delete db.sessions[sha256(rawToken)];
      persistSoon();
    }
    return sendJson(res, 200, { ok: true }, origin, { 'Set-Cookie': sessionCookieHeader(req, '', 0) });
  }

  if (method === 'GET' && url.pathname === '/api/sync') {
    return sendJson(res, 200, snapshotFor(user), origin);
  }

  if (method === 'GET' && url.pathname === '/api/connectors') {
    return sendJson(res, 200, {
      ok: true,
      connectors: Object.values(db.connectors || {})
        .filter((connector) => connector && connector.ownerId === user.id)
        .map(publicConnector),
    }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/connectors') {
    const body = await readJsonBody(req, 64 * 1024);
    const provider = body.provider === 'google-drive' || body.provider === 'github' ? body.provider : '';
    const scope = body.scope === 'team' ? 'team' : 'user';
    const target = typeof body.target === 'string' ? body.target.trim().slice(0, 300) : '';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : '';
    if (!provider || !target) return sendJson(res, 400, { ok: false, error: '连接器需要 provider 和 target' }, origin);
    if (provider === 'github' && !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(target)) {
      return sendJson(res, 400, { ok: false, error: 'GitHub 连接器 target 必须是 owner/repository' }, origin);
    }
    if (provider === 'google-drive' && target !== 'google-drive' && !EMAIL_RE.test(target)) {
      return sendJson(res, 400, { ok: false, error: 'Google Drive 连接器 target 必须是账号邮箱' }, origin);
    }
    if (scope === 'team') {
      const ws = db.workspaces[workspaceId];
      if (!ws || ws.isPersonal || !isMemberOf(ws, user)) return sendJson(res, 403, { ok: false, error: '团队连接器必须绑定你有权限的团队工作区' }, origin);
    }
    const existing = Object.values(db.connectors || {}).find((connector) => connector
      && connector.ownerId === user.id
      && connector.provider === provider
      && connector.target === target
      && (connector.workspaceId || '') === (scope === 'team' ? workspaceId : ''));
    const ts = nowMs();
    const connector = existing || {
      id: `cn-${crypto.randomBytes(7).toString('hex')}`,
      ownerId: user.id,
      provider,
      scope,
      workspaceId: scope === 'team' ? workspaceId : '',
      target,
      createdAt: ts,
    };
    connector.scope = scope;
    connector.workspaceId = scope === 'team' ? workspaceId : '';
    connector.label = label || target;
    connector.status = 'configured';
    connector.updatedAt = ts;
    db.connectors[connector.id] = connector;
    db.revision++;
    await persistSoon();
    return sendJson(res, existing ? 200 : 201, { ok: true, connector: publicConnector(connector) }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/connectors/disconnect') {
    const body = await readJsonBody(req, 64 * 1024);
    const id = typeof body.id === 'string' ? body.id : '';
    const connector = db.connectors?.[id];
    if (!connector || connector.ownerId !== user.id) return sendJson(res, 404, { ok: false, error: '连接器不存在' }, origin);
    delete db.connectors[id];
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/sync') {
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    const now = nowMs();
    let changed = false;
    let applied = 0;
    const personal = createPersonalWorkspace(user);
    const remap = new Map(); // incoming client workspaceId -> effective server workspaceId

    if (Array.isArray(body.workspaces)) {
      for (const rawWs of body.workspaces) {
        if (!rawWs || typeof rawWs !== 'object' || typeof rawWs.id !== 'string' || !rawWs.id || rawWs.id.length > 120) continue;
        const incomingId = rawWs.id;
        // Client can never overwrite another user's personal space.
        if (incomingId.startsWith('ws-p-') && incomingId !== personal.id) continue;
        const existing = db.workspaces[incomingId];
        if (existing) {
          if (!isMemberOf(existing, user)) {
            // Same local folder hash collision with someone else's workspace: create a separate workspace owned by caller.
            const safeId = `${incomingId.slice(0, 100)}-${user.id.slice(2, 10)}`;
            remap.set(incomingId, safeId);
            if (!db.workspaces[safeId]) {
              db.workspaces[safeId] = {
                id: safeId,
                name: typeof rawWs.name === 'string' && rawWs.name.trim() ? rawWs.name.trim().slice(0, 120) : `${user.name}的工作区`,
                rootPath: typeof rawWs.rootPath === 'string' ? rawWs.rootPath.slice(0, 1024) : '',
                owner: user.name,
                ownerId: user.id,
                memberIds: [user.id],
                deviceLabel: typeof rawWs.deviceLabel === 'string' ? rawWs.deviceLabel.slice(0, 80) : 'ConeCode 桌面端',
                isPersonal: false,
                lastSyncedAt: now,
                createdAt: now,
                updatedAt: now,
              };
              changed = true;
            }
          } else {
            const incomingTs = typeof rawWs.updatedAt === 'number' ? rawWs.updatedAt : 0;
            if (typeof rawWs.name === 'string' && rawWs.name.trim() && incomingTs >= existing.updatedAt) {
              existing.name = existing.isPersonal ? existing.name : rawWs.name.trim().slice(0, 120);
              if (!existing.isPersonal && typeof rawWs.rootPath === 'string') existing.rootPath = rawWs.rootPath.slice(0, 1024);
              existing.lastSyncedAt = now;
              existing.updatedAt = Math.max(existing.updatedAt, incomingTs || now);
              changed = true;
            }
            remap.set(incomingId, existing.id);
          }
          continue;
        }
        const ts = typeof rawWs.updatedAt === 'number' && Number.isFinite(rawWs.updatedAt) ? rawWs.updatedAt : now;
        const newId = incomingId.startsWith('ws-p-') ? `${user.id}-${crypto.randomBytes(4).toString('hex')}` : incomingId;
        db.workspaces[newId] = {
          id: newId,
          name: typeof rawWs.name === 'string' && rawWs.name.trim() ? rawWs.name.trim().slice(0, 120) : '团队工作区',
          rootPath: typeof rawWs.rootPath === 'string' ? rawWs.rootPath.slice(0, 1024) : '',
          owner: user.name,
          ownerId: user.id,
          memberIds: [user.id],
          deviceLabel: typeof rawWs.deviceLabel === 'string' ? rawWs.deviceLabel.slice(0, 80) : 'ConeCode 桌面端',
          isPersonal: false,
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: Math.max(ts, now),
        };
        remap.set(incomingId, newId);
        changed = true;
      }
    }

    const visibleIds = new Set(visibleWorkspacesFor(user).map((ws) => ws.id));
    const deletedTasksInput = body.deletedIds && typeof body.deletedIds === 'object' ? body.deletedIds : {};

    if (Array.isArray(body.tasks)) {
      for (const raw of body.tasks) {
        const rawWsId = typeof raw?.workspaceId === 'string' ? raw.workspaceId : '';
        const mappedWsId = remap.get(rawWsId) || rawWsId;
        let targetWsId = personal.id;
        if (mappedWsId && visibleIds.has(mappedWsId)) {
          targetWsId = mappedWsId;
        } else if (mappedWsId && db.workspaces[mappedWsId] && !isMemberOf(db.workspaces[mappedWsId], user)) {
          // Never let a non-member write into someone else's workspace; keep their own task in their personal space.
          targetWsId = personal.id;
        }
        const clean = sanitizeTask(raw, targetWsId, now);
        if (!clean) continue;
        const existing = db.tasks[clean.id];
        if (existing) {
          const existingVisible = visibleIds.has(existing.workspaceId);
          if (!existingVisible) continue; // Cannot overwrite a task living in a workspace the caller cannot access.
          const tomb = db.deletedTasks[clean.id];
          if (tomb && tomb.at >= clean.updatedAt) continue;
          if (clean.updatedAt >= existing.updatedAt) {
            db.tasks[clean.id] = clean;
            applied++;
            changed = true;
          }
        } else {
          const tomb = db.deletedTasks[clean.id];
          if (tomb && tomb.at >= clean.updatedAt) continue;
          db.tasks[clean.id] = clean;
          delete db.deletedTasks[clean.id];
          applied++;
          changed = true;
        }
      }
    }

    for (const [taskId, tsRaw] of Object.entries(deletedTasksInput)) {
      const ts = typeof tsRaw === 'number' && Number.isFinite(tsRaw) ? tsRaw : now;
      const existing = db.tasks[taskId];
      if (existing) {
        if (!visibleIds.has(existing.workspaceId)) continue; // Cannot delete others' tasks.
        if (ts >= existing.updatedAt) {
          delete db.tasks[taskId];
          db.deletedTasks[taskId] = { at: ts, workspaceId: existing.workspaceId };
          changed = true;
        }
      } else {
        const prev = db.deletedTasks[taskId];
        if (!prev || ts > prev.at) {
          // Only record tombstones for workspaces caller belongs to (or personal space), preventing cross-user guessing.
          db.deletedTasks[taskId] = { at: ts, workspaceId: prev?.workspaceId || personal.id };
          changed = true;
        }
      }
    }

    if (body.deletedWorkspaceIds && typeof body.deletedWorkspaceIds === 'object') {
      for (const [wsId, tsRaw] of Object.entries(body.deletedWorkspaceIds)) {
        const ws = db.workspaces[wsId];
        if (!ws || ws.isPersonal || ws.ownerId !== user.id) continue;
        const ts = typeof tsRaw === 'number' ? tsRaw : now;
        const membersSnapshot = Array.from(new Set([...(ws.memberIds || []), ws.ownerId]));
        for (const task of Object.values(db.tasks)) {
          if (task.workspaceId === wsId) {
            db.deletedTasks[task.id] = { at: ts, workspaceId: wsId };
            delete db.tasks[task.id];
          }
        }
        delete db.workspaces[wsId];
        db.deletedWorkspaces[wsId] = { at: ts, memberIds: membersSnapshot };
        changed = true;
      }
    }

    if (changed) db.revision++;
    if (changed) await persistSoon();
    return sendJson(res, 200, { ...snapshotFor(user), applied }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/workspaces') {
    const body = await readJsonBody(req, 64 * 1024);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (!name) return sendJson(res, 400, { ok: false, error: '请填写工作区名称' }, origin);
    const now = nowMs();
    const ws = {
      id: `ws-team-${crypto.randomBytes(6).toString('hex')}`,
      name,
      rootPath: typeof body.rootPath === 'string' ? body.rootPath.slice(0, 1024) : '',
      owner: user.name,
      ownerId: user.id,
      memberIds: [user.id],
      deviceLabel: 'Teams 云端',
      isPersonal: false,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    db.workspaces[ws.id] = ws;
    db.revision++;
    await persistSoon();
    return sendJson(res, 201, { ok: true, workspace: publicWorkspace(ws, user.id), workspaces: snapshotFor(user).workspaces }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/workspaces/invite') {
    const body = await readJsonBody(req, 64 * 1024);
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const ws = db.workspaces[workspaceId];
    if (!ws) return sendJson(res, 404, { ok: false, error: '工作区不存在' }, origin);
    if (ws.isPersonal) return sendJson(res, 403, { ok: false, error: '个人空间不可邀请成员，请先新建团队工作区' }, origin);
    if (!isMemberOf(ws, user)) return sendJson(res, 403, { ok: false, error: '只有该工作区成员才能邀请其他人' }, origin);
    if (!EMAIL_RE.test(email)) return sendJson(res, 400, { ok: false, error: '请输入有效的邮箱地址' }, origin);
    const target = db.users[email];
    if (target) {
      ws.memberIds = Array.from(new Set([...(ws.memberIds || []), target.id]));
      ws.invitedEmails = (ws.invitedEmails || []).filter((e) => e !== email);
      ws.updatedAt = nowMs();
      db.revision++;
      await persistSoon();
      return sendJson(res, 200, { ok: true, status: 'added', message: `已邀请 ${target.name}（${email}）加入「${ws.name}」，对方登录或下次同步即可看到`, workspace: publicWorkspace(ws, user.id) }, origin);
    }
    ws.invitedEmails = Array.from(new Set([...(ws.invitedEmails || []), email]));
    ws.updatedAt = nowMs();
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, status: 'pending', message: `${email} 尚未注册，已记下邀请；对方用该邮箱注册后会自动加入「${ws.name}」`, workspace: publicWorkspace(ws, user.id) }, origin);
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' }, origin);
}


function serveStatic(req, res, pathname) {
  const routes = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/app-icon.png': ['app-icon.png', 'image/png'],
  };
  const entry = routes[pathname];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }
  const filePath = path.join(WEB_DIR, entry[0]);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    res.writeHead(200, {
      'Content-Type': entry[1],
      'Content-Length': content.length,
      'Cache-Control': pathname === '/' || pathname === '/index.html' ? 'no-cache' : (pathname.endsWith('.png') ? 'public, max-age=86400' : 'public, max-age=60'),
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data: https://cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; font-src 'self'; object-src 'none'; frame-ancestors 'none'",
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(res, 400, { ok: false, error: '无效的请求地址' });
  }
  if (!url.pathname.startsWith('/api/')) {
    return serveStatic(req, res, url.pathname);
  }
  try {
    await handleApi(req, res, url);
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (!res.headersSent) sendJson(res, status, { ok: false, error: err?.message || '服务器内部错误' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[teams] conecode-teams listening on ${PUBLIC_URL} (bind http://${HOST}:${PORT}), data=${DATA_FILE}`);
});

function shutdown() {
  server.close(async () => {
    await persistSoon();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
