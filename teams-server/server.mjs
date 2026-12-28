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
const EMAIL_WEBHOOK_URL = (process.env.TEAMS_EMAIL_WEBHOOK_URL || '').trim();
const RESEND_API_KEY = (process.env.TEAMS_RESEND_API_KEY || '').trim();
const EMAIL_FROM = (process.env.TEAMS_EMAIL_FROM || 'ConeCode Teams <no-reply@account.agibase.dev>').trim();
const GOOGLE_CLIENT_ID = (process.env.TEAMS_GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = (process.env.TEAMS_GOOGLE_CLIENT_SECRET || '').trim();
const GITHUB_CLIENT_ID = (process.env.TEAMS_GITHUB_CLIENT_ID || '').trim();
const GITHUB_CLIENT_SECRET = (process.env.TEAMS_GITHUB_CLIENT_SECRET || '').trim();
const EMAIL_CODE_TTL_MS = 10 * 60_000;
const PASSWORD_CHALLENGE_TTL_MS = 10 * 60_000;
const OAUTH_STATE_TTL_MS = 10 * 60_000;
const DESKTOP_AUTH_CODE_TTL_MS = 90_000;
const PASSWORD_MIN_LENGTH = 8;
const CORS_ORIGINS = new Set(['https://account.agibase.dev']);
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const desktopAuthCodes = new Map();
const passwordChallenges = new Map();
const oauthStates = new Map();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Account IDs are server-assigned numeric identifiers. Keeping a fixed width
// makes them easy to read aloud while the large random space avoids collisions.
const ACCOUNT_ID_LENGTH = 10;
const NUMERIC_ACCOUNT_ID_RE = new RegExp(`^\\d{${ACCOUNT_ID_LENGTH}}$`);
// Keep accepting historical IDs so existing users and invite links remain
// valid. New registrations without an explicit legacy value always receive a
// numeric ID, and the web client never asks users to choose one.
const ACCOUNT_ID_RE = /^[a-z0-9_-]{3,32}$/;
const STATUSES = new Set(['todo', 'doing', 'review', 'done']);
const PRIORITIES = new Set(['高', '中', '低', 'high', 'medium', 'low']);
const JOIN_METHODS = new Set(['qr', 'email', 'accountId']);
const RESERVED_RECORD_KEYS = new Set([
  '__proto__', 'prototype', 'constructor', 'hasOwnProperty', 'toString', 'valueOf',
  '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
  'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
]);
const isSafeRecordKey = (value) => typeof value === 'string' && value.length > 0 && !RESERVED_RECORD_KEYS.has(value);

const emptyDb = () => ({
  users: {},
  sessions: {},
  workspaces: {},
  tasks: {},
  models: {},
  skills: {},
  messages: {},
  joinRequests: {},
  assignments: {},
  emailCodes: {},
  // Connector records contain only provider metadata. OAuth refresh tokens and
  // GitHub PATs stay in the user's desktop safe-storage or a managed secret
  // vault and are never persisted in this file.
  connectors: {},
  // E2E workspaces contain ciphertext and permission-routing metadata only.
  // Their human-readable content is never decoded by this process.
  encryptedWorkspaces: {},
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
// Client clocks are useful for conflict ordering, but accepting arbitrary
// future values lets one member write a tombstone or route revision that can
// suppress every later sync.  Keep a small skew allowance for normal clock
// drift while bounding the damage from forged timestamps.
const MAX_CLIENT_FUTURE_SKEW_MS = 5 * 60_000;
function clientTimestamp(value, fallback = nowMs()) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(value, nowMs() + MAX_CLIENT_FUTURE_SKEW_MS);
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const userIdForEmail = (email) => 'u-' + sha256(email).slice(0, 16);
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');

function verifyPassword(user, password) {
  if (!user?.salt || !user?.hash || typeof password !== 'string') return false;
  const digest = Buffer.from(hashPassword(password, user.salt), 'hex');
  const expected = Buffer.from(user.hash, 'hex');
  return digest.length === expected.length && crypto.timingSafeEqual(digest, expected);
}

function cleanEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function cleanAccountId(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function findUserByAccountId(accountId) {
  const normalized = cleanAccountId(accountId);
  if (!ACCOUNT_ID_RE.test(normalized)) return null;
  return Object.values(db.users).find((u) => u && u.accountId === normalized) || null;
}

function isAccountIdTaken(accountId, excludeEmail = '') {
  const normalized = cleanAccountId(accountId);
  if (!ACCOUNT_ID_RE.test(normalized)) return false;
  const excluded = cleanEmail(excludeEmail);
  return Object.values(db.users || {}).some((user) => user
    && cleanAccountId(user.accountId) === normalized
    && cleanEmail(user.email) !== excluded);
}

// Keep an account ID reserved while the email verification flow is in progress.
// Without this reservation, two users can both receive a successful response for
// the same ID and only discover the conflict after one has already completed
// registration. The reservation expires with the verification code and is still
// checked again at verification time, so it cannot be used to claim an ID that
// another account has since registered.
function isAccountIdReserved(accountId, excludeEmail = '') {
  const normalized = cleanAccountId(accountId);
  if (!ACCOUNT_ID_RE.test(normalized)) return false;
  const current = nowMs();
  return Object.values(db.emailCodes || {}).some((entry) => entry
    && entry.expiresAt > current
    && cleanAccountId(entry.accountId) === normalized
    && cleanEmail(entry.email) !== cleanEmail(excludeEmail));
}

function accountIdUnavailable(accountId, excludeEmail = '') {
  return isAccountIdTaken(accountId, excludeEmail) || isAccountIdReserved(accountId, excludeEmail);
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= PASSWORD_MIN_LENGTH && value.length <= 200;
}

function createPasswordChallenge(email, name, accountId = '') {
  const token = crypto.randomBytes(32).toString('hex');
  passwordChallenges.set(sha256(token), {
    email,
    name: typeof name === 'string' ? name.trim().slice(0, 50) : '',
    accountId: cleanAccountId(accountId),
    expiresAt: nowMs() + PASSWORD_CHALLENGE_TTL_MS,
  });
  return token;
}

async function sendVerificationEmail(email, code) {
  const payload = {
    to: email,
    from: EMAIL_FROM,
    subject: 'ConeCode Teams 登录验证码',
    text: `你的 ConeCode Teams 验证码是 ${code}，10 分钟内有效。请勿将验证码转发给他人。`,
    code,
    expiresInSeconds: EMAIL_CODE_TTL_MS / 1000,
  };
  const endpoint = EMAIL_WEBHOOK_URL || (RESEND_API_KEY ? 'https://api.resend.com/emails' : '');
  if (!endpoint) throw Object.assign(new Error('服务器尚未配置邮箱发送服务'), { status: 503 });
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(RESEND_API_KEY && !EMAIL_WEBHOOK_URL ? { Authorization: `Bearer ${RESEND_API_KEY}` } : {}) },
    body: JSON.stringify(EMAIL_WEBHOOK_URL ? payload : { from: EMAIL_FROM, to: [email], subject: payload.subject, text: payload.text }),
  });
  if (!response.ok) throw Object.assign(new Error('邮箱验证码发送失败'), { status: 502 });
}

function validDesktopRedirect(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:'
      && ['127.0.0.1', 'localhost'].includes(parsed.hostname)
      && parsed.port !== ''
      && parsed.pathname === '/callback'
      && !parsed.username && !parsed.password
      && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

function publicUser(u) {
  const accounts = u.oauthAccounts && typeof u.oauthAccounts === 'object' ? u.oauthAccounts : {};
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    accountId: u.accountId || '',
    role: u.role || 'member',
    registrationSource: u.registrationSource || 'email',
    registrationAt: u.registrationAt || u.createdAt || 0,
    linkedProviders: Object.keys(accounts).filter((provider) => accounts[provider]),
    lastLoginAt: u.lastLoginAt || 0,
  };
}

function oauthProviders() {
  return {
    google: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET),
    github: Boolean(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET),
  };
}

function providerLabel(provider) {
  return provider === 'google' ? 'Google' : provider === 'github' ? 'GitHub' : '邮箱';
}

function normalizeOAuthEmail(value) {
  const email = cleanEmail(value);
  return EMAIL_RE.test(email) && email.length <= 254 ? email : '';
}

function generatedAccountId(_email, _name) {
  // IDs are pure random digits. Never derive them from a name or email because
  // those values are predictable and can expose account relationships.
  const lowerBound = 10 ** (ACCOUNT_ID_LENGTH - 1);
  const upperBound = 10 ** ACCOUNT_ID_LENGTH;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = crypto.randomInt(lowerBound, upperBound).toString();
    if (!accountIdUnavailable(candidate, _email)) return candidate;
  }
  throw Object.assign(new Error('暂时无法分配唯一账号 ID，请稍后重试'), { status: 503 });
}

function recordLogin(user, provider) {
  const ts = nowMs();
  user.lastLoginAt = ts;
  user.lastLoginProvider = provider;
  user.loginHistory = Array.isArray(user.loginHistory) ? user.loginHistory : [];
  user.loginHistory.push({ provider, at: ts });
  if (user.loginHistory.length > 50) user.loginHistory = user.loginHistory.slice(-50);
}

function redirectWithOAuthError(message, returnQuery = '') {
  const target = new URL(PUBLIC_URL + '/');
  target.searchParams.set('oauth', 'error');
  target.searchParams.set('message', String(message || '第三方登录失败').slice(0, 200));
  if (returnQuery) {
    const preserved = new URLSearchParams(returnQuery);
    for (const [key, value] of preserved) target.searchParams.set(key, value);
  }
  return target.toString();
}

function oauthRedirectUri(provider) {
  return `${PUBLIC_URL}/api/auth/oauth/${provider}/callback`;
}

function oauthProviderConfigured(provider) {
  const providers = oauthProviders();
  return Boolean(providers[provider]);
}

function oauthAuthorizationUrl(provider, state) {
  const redirectUri = oauthRedirectUri(provider);
  if (provider === 'google') {
    const query = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state, access_type: 'online', prompt: 'select_account' });
    return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
  }
  const query = new URLSearchParams({ client_id: GITHUB_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: 'read:user user:email', state });
  return `https://github.com/login/oauth/authorize?${query}`;
}

async function fetchOAuthJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } });
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
  if (!response.ok) throw new Error(body.error_description || body.error || `OAuth 服务响应异常（HTTP ${response.status}）`);
  return body;
}

async function fetchOAuthIdentity(provider, code) {
  const redirectUri = oauthRedirectUri(provider);
  if (provider === 'google') {
    const token = await fetchOAuthJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
    });
    const profile = await fetchOAuthJson('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (!profile.sub || profile.email_verified !== true) throw new Error('Google 账号邮箱未验证，无法登录');
    const email = normalizeOAuthEmail(profile.email);
    if (!email) throw new Error('Google 未返回有效邮箱地址');
    return { provider, providerId: String(profile.sub), email, name: String(profile.name || profile.email.split('@')[0]).slice(0, 50) };
  }

  const token = await fetchOAuthJson('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: GITHUB_CLIENT_ID, client_secret: GITHUB_CLIENT_SECRET, redirect_uri: redirectUri }),
  });
  if (!token.access_token) throw new Error('GitHub 未返回访问令牌');
  const profile = await fetchOAuthJson('https://api.github.com/user', { headers: { Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'ConeCode-Account' } });
  const emails = await fetchOAuthJson('https://api.github.com/user/emails', { headers: { Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'ConeCode-Account' } });
  const verified = Array.isArray(emails) ? emails.find((entry) => entry && entry.primary && entry.verified) || emails.find((entry) => entry && entry.verified) : null;
  const email = normalizeOAuthEmail(verified?.email);
  if (!email) throw new Error('GitHub 账号没有可用的已验证邮箱');
  return { provider, providerId: String(profile.id), email, name: String(profile.name || profile.login || email.split('@')[0]).slice(0, 50) };
}

function findOAuthUser(provider, providerId) {
  return Object.values(db.users).find((user) => user?.oauthAccounts?.[provider]?.id === providerId) || null;
}

function upsertOAuthUser(identity) {
  const existingByProvider = findOAuthUser(identity.provider, identity.providerId);
  const existingByEmail = db.users[identity.email];
  if (existingByProvider && existingByEmail && existingByProvider.email !== existingByEmail.email) {
    throw new Error('该第三方账号已绑定到其他账号，请使用原账号登录');
  }
  let user = existingByProvider || existingByEmail;
  const ts = nowMs();
  if (!user) {
    const salt = crypto.randomBytes(16).toString('hex');
    user = {
      id: userIdForEmail(identity.email),
      email: identity.email,
      accountId: generatedAccountId(identity.email, identity.name),
      name: identity.name || identity.email.split('@')[0].slice(0, 50),
      role: ADMIN_EMAIL === identity.email ? 'admin' : 'member',
      salt,
      hash: hashPassword(crypto.randomBytes(32).toString('hex'), salt),
      passwordSetAt: 0,
      createdAt: ts,
      registrationAt: ts,
      registrationSource: identity.provider,
    };
    db.users[identity.email] = user;
  }
  if (!user.accountId) user.accountId = generatedAccountId(user.email, user.name);
  if (!user.registrationSource) user.registrationSource = 'email';
  if (!user.registrationAt) user.registrationAt = user.createdAt || ts;
  if (!user.oauthAccounts || typeof user.oauthAccounts !== 'object') user.oauthAccounts = {};
  user.oauthAccounts[identity.provider] = { id: identity.providerId, email: identity.email, linkedAt: user.oauthAccounts[identity.provider]?.linkedAt || ts };
  if (!user.name && identity.name) user.name = identity.name;
  recordLogin(user, identity.provider);
  createPersonalWorkspace(user);
  resolvePendingInvites(user);
  db.revision++;
  return user;
}

function publicAdminUser(user) {
  return {
    ...publicUser(user),
    createdAt: user.createdAt || 0,
    registrationSource: user.registrationSource || 'email',
    registrationAt: user.registrationAt || user.createdAt || 0,
    lastLoginProvider: user.lastLoginProvider || '',
    loginCount: Array.isArray(user.loginHistory) ? user.loginHistory.length : 0,
    loginHistory: Array.isArray(user.loginHistory) ? user.loginHistory.slice(-20).reverse() : [],
  };
}

function publicModel(model) {
  return {
    id: model.id,
    workspaceId: model.workspaceId || '',
    name: model.name,
    provider: model.provider,
    providerType: model.providerType || '',
    model: model.model,
    endpoint: model.endpoint || '',
    // Shared/distributed models carry the complete connection config so the
    // desktop client can hydrate the recipient's local provider automatically.
    // This is intentionally returned only through the authenticated model
    // endpoints and snapshots below.
    apiKey: model.apiKey || '',
    enabled: model.enabled !== false,
    assignedUserIds: Array.isArray(model.assignedUserIds) ? model.assignedUserIds : [],
    createdBy: model.createdBy || '',
    createdByName: model.createdByName || '',
    updatedAt: model.updatedAt || 0,
  };
}

function publicSkill(skill) {
  return {
    id: skill.id,
    workspaceId: skill.workspaceId || '',
    name: skill.name,
    description: skill.description || '',
    content: skill.content || '',
    enabled: skill.enabled !== false,
    assignedUserIds: Array.isArray(skill.assignedUserIds) ? skill.assignedUserIds : [],
    createdBy: skill.createdBy || '',
    createdByName: skill.createdByName || '',
    updatedAt: skill.updatedAt || 0,
  };
}

function cleanJoinMethod(value) {
  if (value === 'account-id' || value === 'account_id' || value === 'id') return 'accountId';
  return JOIN_METHODS.has(value) ? value : '';
}

function publicJoinRequest(request) {
  return {
    id: request.id,
    workspaceId: request.workspaceId,
    method: request.method,
    ...(request.identifier ? { identifier: request.identifier } : {}),
    ...(request.requesterId ? { requesterId: request.requesterId } : {}),
    requesterName: request.requesterName || '',
    ...(request.requesterEmail ? { requesterEmail: request.requesterEmail } : {}),
    ...(request.requesterAccountId ? { requesterAccountId: request.requesterAccountId } : {}),
    status: request.status,
    createdAt: request.createdAt || 0,
    ...(request.reviewedAt ? { reviewedAt: request.reviewedAt } : {}),
    ...(request.reviewedBy ? { reviewedBy: request.reviewedBy } : {}),
  };
}

function userForJoinRequest(request) {
  if (!request) return null;
  if (request.requesterId) {
    const byId = Object.values(db.users).find((candidate) => candidate?.id === request.requesterId);
    if (byId) return byId;
  }
  if (request.method === 'email' && request.identifier) return db.users[cleanEmail(request.identifier)] || null;
  if (request.method === 'accountId' && request.identifier) return findUserByAccountId(request.identifier);
  return null;
}

function joinRequestForIdentifier(workspaceId, method, identifier) {
  return Object.values(db.joinRequests || {}).find((request) => request
    && request.workspaceId === workspaceId
    && request.method === method
    && request.identifier === identifier
    && request.status === 'pending') || null;
}

function newJoinRequest({ workspaceId, method, identifier, target }) {
  const request = {
    id: `join-${crypto.randomBytes(10).toString('hex')}`,
    workspaceId,
    method,
    identifier,
    requesterId: target?.id || '',
    requesterName: target?.name || '',
    requesterEmail: target?.email || '',
    requesterAccountId: target?.accountId || '',
    status: 'pending',
    createdAt: nowMs(),
  };
  db.joinRequests = db.joinRequests || {};
  db.joinRequests[request.id] = request;
  return request;
}

function publicMessage(message) {
  return {
    id: message.id,
    ...(message.eventId ? { eventId: message.eventId } : {}),
    workspaceId: message.workspaceId,
    senderId: message.senderId || '',
    senderName: message.senderName || '',
    body: message.body || '',
    kind: message.kind || 'text',
    ...(message.taskId ? { taskId: message.taskId } : {}),
    ...(message.resourceRef ? { resourceRef: message.resourceRef } : {}),
    createdAt: message.createdAt || 0,
  };
}

function publicWorkspace(ws, uid) {
  const adminIds = Array.isArray(ws.adminIds) ? ws.adminIds : [];
  const managerView = ws.ownerId === uid || adminIds.includes(uid)
    || Object.values(db.users || {}).some((candidate) => candidate?.id === uid && candidate.role === 'admin');
  const pendingJoinCount = managerView
    ? Object.values(db.joinRequests || {}).filter((request) => request && request.workspaceId === ws.id && request.status === 'pending').length
    : 0;
  return {
    id: ws.id,
    name: ws.name,
    rootPath: ws.rootPath || '',
    owner: ws.owner || '',
    deviceLabel: ws.deviceLabel || '',
    announcement: ws.announcement || '',
    lastSyncedAt: ws.lastSyncedAt || ws.updatedAt || 0,
    createdAt: ws.createdAt || ws.updatedAt || 0,
    updatedAt: ws.updatedAt || 0,
    ownerId: ws.ownerId,
    memberIds: Array.isArray(ws.memberIds) ? ws.memberIds : [],
    adminIds,
    isPersonal: !!ws.isPersonal,
    role: ws.ownerId === uid ? 'owner' : adminIds.includes(uid) ? 'admin' : 'member',
    members: (Array.isArray(ws.memberIds) ? ws.memberIds : []).map((mid) => Object.values(db.users).find((u) => u.id === mid)).filter(Boolean).map((u) => ({ id: u.id, name: u.name, email: u.email, accountId: u.accountId || '' })),
    invitedCount: (Array.isArray(ws.invitedEmails) ? ws.invitedEmails.length : 0) + (Array.isArray(ws.invitedAccountIds) ? ws.invitedAccountIds.length : 0),
    ...(managerView ? { pendingJoinCount, joinMethods: ['qr', 'email', 'accountId'] } : {}),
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
  const accountId = cleanAccountId(user.accountId);
  let changed = false;
  for (const ws of Object.values(db.workspaces)) {
    const invitedEmails = Array.isArray(ws.invitedEmails) ? ws.invitedEmails : [];
    const invitedAccountIds = Array.isArray(ws.invitedAccountIds) ? ws.invitedAccountIds : [];
    const matchEmail = invitedEmails.includes(user.email);
    const matchAccountId = !!accountId && invitedAccountIds.includes(accountId);
    if (!matchEmail && !matchAccountId) continue;
    ws.invitedEmails = invitedEmails.filter((e) => e !== user.email);
    ws.invitedAccountIds = invitedAccountIds.filter((id) => id !== accountId);
    const method = matchEmail ? 'email' : 'accountId';
    const identifier = matchEmail ? user.email : accountId;
    let request = joinRequestForIdentifier(ws.id, method, identifier);
    if (!request) request = newJoinRequest({ workspaceId: ws.id, method, identifier, target: user });
    request.requesterId = user.id;
    request.requesterName = user.name;
    request.requesterEmail = user.email;
    request.requesterAccountId = user.accountId || '';
    ws.updatedAt = nowMs();
    changed = true;
  }
  if (changed) db.revision++;
  return changed;
}

function ensureBootstrapAdmin() {
  if (!ADMIN_EMAIL || !EMAIL_RE.test(ADMIN_EMAIL)) return;
  const existing = db.users[ADMIN_EMAIL];
  if (existing) {
    if (!existing.accountId) {
      const preferred = cleanAccountId(process.env.TEAMS_ADMIN_ACCOUNT_ID || 'admin');
      existing.accountId = ACCOUNT_ID_RE.test(preferred) && !accountIdUnavailable(preferred, existing.email)
        ? preferred
        : generatedAccountId(existing.email, existing.name || 'admin');
      db.revision++;
      persistSoon();
    }
    if (ADMIN_PASSWORD && !verifyPassword(existing, ADMIN_PASSWORD)) {
      existing.salt = crypto.randomBytes(16).toString('hex');
      existing.hash = hashPassword(ADMIN_PASSWORD, existing.salt);
      existing.passwordSetAt = nowMs();
      db.revision++;
      persistSoon();
    } else if (ADMIN_PASSWORD && !existing.passwordSetAt) {
      existing.passwordSetAt = nowMs();
      db.revision++;
      persistSoon();
    }
    createPersonalWorkspace(existing);
    return;
  }
  if (!ADMIN_PASSWORD) return;
  const salt = crypto.randomBytes(16).toString('hex');
  const preferredAccountId = cleanAccountId(process.env.TEAMS_ADMIN_ACCOUNT_ID || 'admin');
  const assignedAccountId = ACCOUNT_ID_RE.test(preferredAccountId) && !accountIdUnavailable(preferredAccountId)
    ? preferredAccountId
    : generatedAccountId(ADMIN_EMAIL, 'admin');
  const user = {
    id: userIdForEmail(ADMIN_EMAIL),
    email: ADMIN_EMAIL,
    accountId: assignedAccountId,
    name: '管理员',
    role: 'admin',
    salt,
    hash: hashPassword(ADMIN_PASSWORD, salt),
    passwordSetAt: nowMs(),
    createdAt: nowMs(),
    registrationAt: nowMs(),
    registrationSource: 'email',
  };
  db.users[ADMIN_EMAIL] = user;
  createPersonalWorkspace(user);
  db.revision++;
  persistSoon();
}
function ensureLegacyAccountIds() {
  let changed = false;
  const seen = new Set();
  for (const user of Object.values(db.users || {})) {
    const current = cleanAccountId(user?.accountId);
    if (user && ACCOUNT_ID_RE.test(current) && !seen.has(current)) {
      user.accountId = current;
      seen.add(current);
      continue;
    }
    if (!user) continue;
    user.accountId = generatedAccountId(user.email, user.name);
    seen.add(user.accountId);
    changed = true;
  }
  if (changed) {
    db.revision++;
    persistSoon();
  }
}

ensureBootstrapAdmin();
ensureLegacyAccountIds();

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
  return readCookie(req, 'teams_session');
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function sessionCookieHeader(req, token, maxAge) {
  const forwardedProto = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim();
  const secure = PUBLIC_URL.startsWith('https://') || forwardedProto === 'https' ? '; Secure' : '';
  return `teams_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function oauthStateCookieHeader(req, state, maxAge = 600) {
  const forwardedProto = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim();
  const secure = PUBLIC_URL.startsWith('https://') || forwardedProto === 'https' ? '; Secure' : '';
  return `oauth_state=${encodeURIComponent(state)}; Path=/api/auth/oauth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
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

function canManageWorkspace(ws, user) {
  return !!ws && !ws.isPersonal && (ws.ownerId === user.id || user.role === 'admin' || (Array.isArray(ws.adminIds) && ws.adminIds.includes(user.id)));
}

function isTaskSyncReviewer(ws, user) {
  if (!ws || !user) return false;
  if (ws.isPersonal) return ws.ownerId === user.id;
  return canManageWorkspace(ws, user);
}

function cleanResourceRef(raw) {
  if (!raw || typeof raw !== 'object' || (raw.kind !== 'model' && raw.kind !== 'skill')) return null;
  const id = typeof raw.id === 'string' ? raw.id.slice(0, 120) : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
  return id && name ? { kind: raw.kind, id, name } : null;
}

function cleanAssignedUserIds(raw, ws, fallback = []) {
  if (!Array.isArray(raw)) return Array.isArray(fallback) ? fallback : [];
  const memberIds = new Set(ws?.memberIds || []);
  return Array.from(new Set(raw.filter((entry) => typeof entry === 'string' && memberIds.has(entry)))).slice(0, 500);
}

function appendGroupMessage({ workspaceId, senderId = '', senderName = '群助手', body, kind = 'system', taskId = '', resourceRef = null, eventId = '' }) {
  if (!isSafeRecordKey(workspaceId)) return null;
  // E2E workspaces carry group messages inside the client-encrypted payload.
  // Server-generated system messages would otherwise reintroduce plaintext.
  if (db.workspaces?.[workspaceId]?.e2e) return null;
  const cleanBody = typeof body === 'string' ? body.trim().slice(0, 4000) : '';
  if (!cleanBody) return null;
  const cleanEventId = typeof eventId === 'string' && isSafeRecordKey(eventId) ? eventId.slice(0, 180) : '';
  if (cleanEventId) {
    const existing = Object.values(db.messages || {}).find((item) => item
      && item.workspaceId === workspaceId
      && item.senderId === senderId
      && item.eventId === cleanEventId);
    if (existing) return existing;
  }
  const message = {
    id: `msg-${crypto.randomBytes(10).toString('hex')}`,
    ...(cleanEventId ? { eventId: cleanEventId } : {}),
    workspaceId,
    senderId,
    senderName: String(senderName || '群助手').slice(0, 50),
    body: cleanBody,
    kind: kind === 'task' ? 'task' : kind === 'text' ? 'text' : 'system',
    ...(taskId && isSafeRecordKey(taskId) ? { taskId } : {}),
    ...(resourceRef ? { resourceRef } : {}),
    createdAt: nowMs(),
  };
  db.messages = db.messages || {};
  db.messages[message.id] = message;
  const groupMessages = Object.values(db.messages).filter((item) => item && item.workspaceId === workspaceId).sort((a, b) => a.createdAt - b.createdAt);
  for (const stale of groupMessages.slice(0, Math.max(0, groupMessages.length - 500))) {
    delete db.messages[stale.id];
  }
  return message;
}

function resourceVisibleTo(item, user, visibleIds) {
  if (!item || item.enabled === false) return false;
  if (item.workspaceId && !visibleIds.has(item.workspaceId)) return false;
  const assigned = Array.isArray(item.assignedUserIds) ? item.assignedUserIds : [];
  return !assigned.length || assigned.includes(user.id);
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
    models: Object.values(db.models || {})
      .filter((model) => resourceVisibleTo(model, user, visibleIds))
      .map(publicModel),
    skills: Object.values(db.skills || {})
      .filter((skill) => resourceVisibleTo(skill, user, visibleIds))
      .map(publicSkill),
    messages: Object.values(db.messages || {})
      .filter((message) => message && visibleIds.has(message.workspaceId))
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-2000)
      .map(publicMessage),
    revision: db.revision,
    serverTime: nowMs(),
    user: publicUser(user),
  };
}

function cleanE2ERoute(raw, workspaceId, now) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !isSafeRecordKey(raw.id)) return null;
  const route = {
    id: raw.id.slice(0, 120),
    workspaceId,
    ...(STATUSES.has(raw.status) ? { status: raw.status } : {}),
    ...(PRIORITIES.has(raw.priority) ? { priority: raw.priority } : {}),
    ...(typeof raw.assigneeId === 'string' && isSafeRecordKey(raw.assigneeId) ? { assigneeId: raw.assigneeId.slice(0, 120) } : {}),
    claimedAt: clientTimestamp(raw.claimedAt, 0),
    updatedAt: clientTimestamp(raw.updatedAt, now),
  };
  return route;
}

function scrubPlaintextWorkspace(workspaceId) {
  const taskIds = new Set(Object.values(db.tasks || {}).filter((task) => task?.workspaceId === workspaceId).map((task) => task.id));
  for (const [taskId, task] of Object.entries(db.tasks || {})) {
    if (task?.workspaceId === workspaceId) delete db.tasks[taskId];
  }
  for (const [messageId, message] of Object.entries(db.messages || {})) {
    if (message?.workspaceId === workspaceId) delete db.messages[messageId];
  }
  for (const [modelId, model] of Object.entries(db.models || {})) {
    if (model?.workspaceId === workspaceId) delete db.models[modelId];
  }
  for (const [skillId, skill] of Object.entries(db.skills || {})) {
    if (skill?.workspaceId === workspaceId) delete db.skills[skillId];
  }
  for (const [assignmentId, assignment] of Object.entries(db.assignments || {})) {
    if (assignment?.workspaceId === workspaceId || taskIds.has(assignment?.taskId)) delete db.assignments[assignmentId];
  }
  const ws = db.workspaces?.[workspaceId];
  if (ws) {
    ws.name = '加密工作区';
    ws.rootPath = '';
    ws.owner = '';
    ws.deviceLabel = '端到端加密';
    ws.announcement = '';
    ws.e2e = true;
  }
}

function visibleE2EWorkspacesFor(user) {
  return Object.values(db.encryptedWorkspaces || {}).filter((record) => {
    const workspace = db.workspaces?.[record.id];
    if (workspace) return isMemberOf(workspace, user);
    return record.ownerId === user.id || (Array.isArray(record.memberIds) && record.memberIds.includes(user.id));
  });
}

function e2eSnapshotFor(user, since = 0) {
  const records = visibleE2EWorkspacesFor(user);
  const deletedIds = {};
  for (const [id, entry] of Object.entries(db.deletedTasks || {})) {
    if (entry && (!entry.workspaceId || records.some((record) => record.id === entry.workspaceId))) deletedIds[id] = entry.at;
  }
  const deletedWorkspaceIds = {};
  for (const [id, entry] of Object.entries(db.deletedWorkspaces || {})) {
    if (entry && Array.isArray(entry.memberIds) && entry.memberIds.includes(user.id)) deletedWorkspaceIds[id] = entry.at;
  }
  const revision = db.revision;
  return {
    ok: true,
    encrypted: true,
    workspaces: records.map((record) => {
      const metadata = db.workspaces?.[record.id] || record;
      return {
      id: record.id,
      ...(metadata.ownerId ? { ownerId: metadata.ownerId } : {}),
      ...(Array.isArray(metadata.memberIds) ? { memberIds: metadata.memberIds } : {}),
      ...(Array.isArray(metadata.adminIds) ? { adminIds: metadata.adminIds } : {}),
      isPersonal: !!metadata.isPersonal,
      updatedAt: record.updatedAt || 0,
      routes: Array.isArray(record.routes) ? record.routes : [],
      ciphertext: record.ciphertext,
      };
    }),
    deletedIds,
    deletedWorkspaceIds,
    revision,
    serverTime: nowMs(),
    user: publicUser(user),
    ...(Number.isFinite(Number(since)) ? {
      board: {
        revision,
        changed: !since || Number(since) !== revision,
        refreshedAt: nowMs(),
        pollAfterMs: 3000,
      },
    } : {}),
  };
}

function boardSnapshotFor(user) {
  const snapshot = snapshotFor(user);
  if (user.role !== 'admin') return snapshot;
  const teamWorkspaces = Object.values(db.workspaces).filter((ws) => ws && !ws.isPersonal);
  const teamIds = new Set(teamWorkspaces.map((ws) => ws.id));
  return {
    ...snapshot,
    workspaces: teamWorkspaces.map((ws) => publicWorkspace(ws, user.id)),
    tasks: Object.values(db.tasks).filter((task) => task && teamIds.has(task.workspaceId)),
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

function sendJson(res, status, body, origin = '', extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...(origin ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    } : {}),
    ...extraHeaders,
  });
  res.end(payload);
}

function resolveCorsOrigin(req) {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  return CORS_ORIGINS.has(origin) ? origin : '';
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
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !isSafeRecordKey(raw.id) || raw.id.length > 120) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 300) : '';
  if (!title) return null;
  const status = STATUSES.has(raw.status) ? raw.status : 'todo';
  const priority = PRIORITIES.has(raw.priority) ? raw.priority : '中';
  const ts = clientTimestamp(raw.updatedAt, now);
  return {
    id: raw.id,
    title,
    prompt: typeof raw.prompt === 'string' ? raw.prompt.slice(0, 50000) : title,
    note: typeof raw.note === 'string' ? raw.note.slice(0, 10000) : '',
    assignee: typeof raw.assignee === 'string' ? raw.assignee.slice(0, 80) : '',
    assigneeId: typeof raw.assigneeId === 'string' ? raw.assigneeId.slice(0, 120) : '',
    assignmentPrompt: typeof raw.assignmentPrompt === 'string' ? raw.assignmentPrompt.slice(0, 50000) : '',
    claimedAt: clientTimestamp(raw.claimedAt, 0),
    notes: [],
    functionName: typeof raw.functionName === 'string' ? raw.functionName.slice(0, 80) : '',
    status,
    priority,
    workspaceId: fallbackWorkspaceId,
    contextPath: typeof raw.contextPath === 'string' ? raw.contextPath.trim().slice(0, 2000) : '',
    reviewedBy: typeof raw.reviewedBy === 'string' ? raw.reviewedBy.slice(0, 80) : '',
    reviewedById: typeof raw.reviewedById === 'string' ? raw.reviewedById.slice(0, 120) : '',
    reviewedAt: clientTimestamp(raw.reviewedAt, 0),
    reviewNote: typeof raw.reviewNote === 'string' ? raw.reviewNote.slice(0, 2000) : '',
    updatedAt: ts,
  };
}

async function handleApi(req, res, url) {
  const method = req.method || 'GET';
  const origin = resolveCorsOrigin(req);
  const hasOriginHeader = typeof req.headers.origin === 'string' && req.headers.origin.trim() !== '';
  // Nginx supplies X-Real-IP from the connecting client. Only trust that
  // header when Node received the request from a local reverse proxy. A direct
  // client must not be able to spoof its rate-limit bucket.
  const socketIp = normalizeClientIp(req.socket?.remoteAddress || '');
  const fromLocalProxy = socketIp === '127.0.0.1' || socketIp === '::1';
  const claimedIp = fromLocalProxy && typeof req.headers['x-real-ip'] === 'string'
    ? req.headers['x-real-ip']
    : socketIp || 'unknown';
  const ip = String(claimedIp).trim() || 'unknown';

  if (method === 'OPTIONS') {
    if (hasOriginHeader && !origin) {
      res.writeHead(403, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    res.writeHead(204, {
      ...(origin ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      } : {}),
    });
    return res.end();
  }

  if (method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'conecode-teams', revision: db.revision, serverTime: nowMs() }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/auth/providers') {
    return sendJson(res, 200, { ok: true, providers: oauthProviders() }, origin);
  }

  const oauthStartMatch = /^\/api\/auth\/oauth\/(google|github)\/start$/.exec(url.pathname);
  if (method === 'GET' && oauthStartMatch) {
    const provider = oauthStartMatch[1];
    if (!oauthProviderConfigured(provider)) return sendJson(res, 503, { ok: false, error: `${providerLabel(provider)} 登录尚未配置` }, origin);
    if (!rateLimit(ip, 'oauth-start', 30, 15 * 60_000)) {
      return sendJson(res, 429, { ok: false, error: '第三方登录请求过于频繁，请稍后再试' }, origin);
    }
    for (const [key, entry] of oauthStates) {
      if (!entry || entry.expiresAt <= nowMs()) oauthStates.delete(key);
    }
    // Bound memory even if many source IPs distribute the request flood.
    if (oauthStates.size >= 10_000) {
      return sendJson(res, 503, { ok: false, error: '第三方登录服务繁忙，请稍后再试' }, origin);
    }
    const state = crypto.randomBytes(32).toString('base64url');
    const returnParams = new URLSearchParams();
    for (const key of ['authorize', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method']) {
      const value = url.searchParams.get(key);
      if (value) returnParams.set(key, value);
    }
    oauthStates.set(sha256(state), { provider, returnQuery: returnParams.toString(), expiresAt: nowMs() + OAUTH_STATE_TTL_MS });
    const target = oauthAuthorizationUrl(provider, state);
    // Bind the OAuth state to the browser that initiated the flow. Without this
    // cookie an attacker can start OAuth with their own account and send the
    // callback URL to a victim, silently switching the victim into the attacker's
    // session (login CSRF / session swapping).
    res.writeHead(302, {
      Location: target,
      'Set-Cookie': oauthStateCookieHeader(req, state),
      'Cache-Control': 'no-store',
    });
    return res.end();
  }

  const oauthCallbackMatch = /^\/api\/auth\/oauth\/(google|github)\/callback$/.exec(url.pathname);
  if (method === 'GET' && oauthCallbackMatch) {
    const provider = oauthCallbackMatch[1];
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    const stateKey = state ? sha256(state) : '';
    const savedState = oauthStates.get(stateKey);
    const stateCookie = readCookie(req, 'oauth_state');
    const stateMatchesCookie = !!state && !!stateCookie && state.length === stateCookie.length
      && crypto.timingSafeEqual(Buffer.from(state), Buffer.from(stateCookie));
    const clearOAuthStateCookie = oauthStateCookieHeader(req, '', 0);
    if (error) {
      if (savedState && stateMatchesCookie) oauthStates.delete(stateKey);
      res.writeHead(302, {
        Location: redirectWithOAuthError(`${providerLabel(provider)} 登录已取消`, savedState?.returnQuery),
        'Set-Cookie': clearOAuthStateCookie,
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
    if (!savedState || !stateMatchesCookie || savedState.provider !== provider || savedState.expiresAt <= nowMs() || !code) {
      res.writeHead(302, {
        Location: redirectWithOAuthError('第三方登录校验已过期，请重新开始', savedState?.returnQuery),
        'Set-Cookie': clearOAuthStateCookie,
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
    // Consume the state only after the browser-bound cookie has validated it.
    // An unsolicited callback must not be able to burn a legitimate login flow.
    oauthStates.delete(stateKey);
    try {
      const identity = await fetchOAuthIdentity(provider, code);
      const user = upsertOAuthUser(identity);
      const token = createSession(user);
      await persistSoon();
      const target = new URL(PUBLIC_URL + '/');
      target.searchParams.set('oauth', 'success');
      if (savedState.returnQuery) {
        const preserved = new URLSearchParams(savedState.returnQuery);
        for (const [key, value] of preserved) target.searchParams.set(key, value);
      }
      res.writeHead(302, {
        Location: target.toString(),
        'Set-Cookie': [
          sessionCookieHeader(req, token, Math.floor(TOKEN_TTL_MS / 1000)),
          clearOAuthStateCookie,
        ],
        'Cache-Control': 'no-store',
      });
      return res.end();
    } catch (oauthError) {
      console.error(`[teams] ${provider} oauth error:`, oauthError?.message || oauthError);
      res.writeHead(302, {
        Location: redirectWithOAuthError(oauthError?.message || '第三方登录失败', savedState.returnQuery),
        'Set-Cookie': clearOAuthStateCookie,
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
  }

  if (method === 'POST' && url.pathname === '/api/auth/request-code') {
    if (!rateLimit(ip, 'email-code', 5, 15 * 60_000)) return sendJson(res, 429, { ok: false, error: '验证码请求过于频繁，请稍后再试' }, origin);
    const body = await readJsonBody(req, 32 * 1024);
    const email = cleanEmail(body.email);
    if (!EMAIL_RE.test(email) || email.length > 254) return sendJson(res, 400, { ok: false, error: '请输入有效的邮箱地址' }, origin);
    const existingUser = db.users[email] || null;
    const isRegister = body.mode === 'register';
    const suppliedAccountId = cleanAccountId(body.accountId);
    let accountId = suppliedAccountId;

    if (!isRegister && !existingUser) {
      return sendJson(res, 400, {
        ok: false,
        code: 'ACCOUNT_NOT_REGISTERED',
        action: 'register',
        error: '该邮箱尚未注册，请切换到「注册账号」完成注册',
      }, origin);
    }
    if (suppliedAccountId && !ACCOUNT_ID_RE.test(suppliedAccountId)) {
      return sendJson(res, 400, { ok: false, code: 'ACCOUNT_ID_INVALID', error: `账号 ID 需为 ${ACCOUNT_ID_LENGTH} 位数字` }, origin);
    }
    if (isRegister && !existingUser && suppliedAccountId && !NUMERIC_ACCOUNT_ID_RE.test(suppliedAccountId)) {
      return sendJson(res, 400, { ok: false, code: 'ACCOUNT_ID_INVALID', error: `新账号 ID 需为 ${ACCOUNT_ID_LENGTH} 位数字` }, origin);
    }
    if (existingUser?.accountId && suppliedAccountId && suppliedAccountId !== cleanAccountId(existingUser.accountId)) {
      return sendJson(res, 409, { ok: false, code: 'ACCOUNT_ID_LOCKED', error: '该邮箱已绑定账号 ID，不能更换' }, origin);
    }
    // New registrations no longer require the user to invent an ID. A supplied
    // ID remains accepted for older clients, while an omitted ID is allocated by
    // the server and returned to the client for display and verification.
    if (isRegister && !accountId) {
      accountId = existingUser?.accountId || generatedAccountId(email, body.name || email.split('@')[0]);
    } else if (existingUser?.accountId) {
      accountId = cleanAccountId(existingUser.accountId);
    }
    if (accountId && accountIdUnavailable(accountId, email)) {
      return sendJson(res, 409, { ok: false, code: 'ACCOUNT_ID_TAKEN', error: '该账号 ID 已被使用，请更换' }, origin);
    }
    const previous = db.emailCodes[email];
    if (previous && nowMs() - previous.sentAt < 60_000) return sendJson(res, 429, { ok: false, error: '验证码已发送，请稍后再试' }, origin);
    const code = String(crypto.randomInt(100000, 1000000));
    db.emailCodes[email] = {
      email,
      accountId: accountId || '',
      digest: sha256(code),
      sentAt: nowMs(),
      expiresAt: nowMs() + EMAIL_CODE_TTL_MS,
      attempts: 0,
    };
    try {
      await sendVerificationEmail(email, code);
      await persistSoon();
      return sendJson(res, 200, { ok: true, accountId: accountId || '', expiresInSeconds: EMAIL_CODE_TTL_MS / 1000 }, origin);
    } catch (error) {
      delete db.emailCodes[email];
      return sendJson(res, Number(error?.status) || 502, { ok: false, error: error?.message || '验证码发送失败' }, origin);
    }
  }

  if (method === 'POST' && url.pathname === '/api/auth/verify-code') {
    if (!rateLimit(ip, 'email-verify', 20, 15 * 60_000)) return sendJson(res, 429, { ok: false, error: '验证码尝试过于频繁，请稍后再试' }, origin);
    const body = await readJsonBody(req, 32 * 1024);
    const email = cleanEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const entry = db.emailCodes[email];
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code) || !entry || entry.expiresAt <= nowMs()) {
      return sendJson(res, 401, { ok: false, error: '验证码无效或已过期' }, origin);
    }
    entry.attempts = Number(entry.attempts || 0) + 1;
    if (entry.attempts > 5 || !crypto.timingSafeEqual(Buffer.from(entry.digest), Buffer.from(sha256(code)))) {
      if (entry.attempts >= 5) delete db.emailCodes[email];
      await persistSoon();
      return sendJson(res, 401, { ok: false, error: '验证码不正确' }, origin);
    }
    let user = db.users[email];
    const reservedAccountId = cleanAccountId(entry.accountId);
    const submittedAccountId = cleanAccountId(body.accountId);
    // The ID returned when the code was requested is the registration claim.
    // Accepting a different value here lets a second tab silently change the
    // account identity after the email has already been verified.
    if (reservedAccountId && submittedAccountId && submittedAccountId !== reservedAccountId) {
      return sendJson(res, 409, { ok: false, code: 'ACCOUNT_ID_LOCKED', error: '账号 ID 已分配，请使用验证码邮件对应的账号 ID' }, origin);
    }
    const requestedAccountId = submittedAccountId || reservedAccountId || cleanAccountId(user?.accountId);
    // Validate the account ID before consuming the email code so a typo or
    // collision never forces the user to request a fresh verification code.
    if (!user && !requestedAccountId) {
      return sendJson(res, 400, { ok: false, code: 'ACCOUNT_ID_REQUIRED', error: '服务器未能分配账号 ID，请重新获取验证码' }, origin);
    }
    if (requestedAccountId) {
      if (!ACCOUNT_ID_RE.test(requestedAccountId)) {
        return sendJson(res, 400, { ok: false, code: 'ACCOUNT_ID_INVALID', error: `账号 ID 需为 ${ACCOUNT_ID_LENGTH} 位数字` }, origin);
      }
      if (accountIdUnavailable(requestedAccountId, email)) {
        return sendJson(res, 409, { ok: false, code: 'ACCOUNT_ID_TAKEN', error: '该账号 ID 已被使用，请重新获取验证码' }, origin);
      }
      if (user?.accountId && cleanAccountId(user.accountId) !== requestedAccountId) {
        return sendJson(res, 409, { ok: false, code: 'ACCOUNT_ID_LOCKED', error: '该邮箱已绑定账号 ID，不能更换' }, origin);
      }
    }
    delete db.emailCodes[email];
    if (!user) {
      const salt = crypto.randomBytes(16).toString('hex');
      user = {
        id: userIdForEmail(email),
        email,
        accountId: requestedAccountId,
        name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 50) : email.split('@')[0].slice(0, 50),
        role: ADMIN_EMAIL === email ? 'admin' : 'member',
        salt,
        hash: hashPassword(crypto.randomBytes(32).toString('hex'), salt),
        passwordSetAt: 0,
        createdAt: nowMs(),
        registrationAt: nowMs(),
        registrationSource: 'email',
      };
      db.users[email] = user;
    } else if (!user.accountId && requestedAccountId) {
      user.accountId = requestedAccountId;
    }
    if (typeof body.name === 'string' && body.name.trim() && !user.passwordSetAt) {
      user.name = body.name.trim().slice(0, 50);
    }
    const challengeToken = createPasswordChallenge(email, body.name, user.accountId);
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, {
      ok: true,
      passwordRequired: true,
      passwordSetupRequired: !user.passwordSetAt,
      challengeToken,
      expiresInSeconds: PASSWORD_CHALLENGE_TTL_MS / 1000,
      email,
      user: publicUser(user),
    }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/auth/password') {
    if (!rateLimit(ip, 'password-login', 20, 15 * 60_000)) return sendJson(res, 429, { ok: false, error: '密码尝试过于频繁，请稍后再试' }, origin);
    const body = await readJsonBody(req, 32 * 1024);
    const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    // Direct password sign-in for returning users; first-time users and email-code
    // sign-in continue through the verified challengeToken branch below.
    if (!challengeToken && typeof body.email === 'string') {
      const email = cleanEmail(body.email);
      const directUser = EMAIL_RE.test(email) ? db.users[email] : null;
      if (!directUser) {
        return sendJson(res, 401, {
          ok: false,
          code: 'ACCOUNT_NOT_REGISTERED',
          action: 'register',
          error: '该邮箱尚未注册，请切换到「注册账号」完成注册',
        }, origin);
      }
      if (!validPassword(password) || !directUser.passwordSetAt || !verifyPassword(directUser, password)) {
        return sendJson(res, 401, { ok: false, error: '邮箱或密码不正确；若尚未设置密码，请使用验证码登录' }, origin);
      }
      createPersonalWorkspace(directUser);
      resolvePendingInvites(directUser);
      recordLogin(directUser, 'email');
      db.revision++;
      const directToken = createSession(directUser);
      await persistSoon();
      return sendJson(res, 200, { ok: true, token: directToken, email: directUser.email, user: publicUser(directUser) }, origin, { 'Set-Cookie': sessionCookieHeader(req, directToken, Math.floor(TOKEN_TTL_MS / 1000)) });
    }

    const challengeKey = challengeToken ? sha256(challengeToken) : '';
    const challenge = passwordChallenges.get(challengeKey);
    if (!challenge || challenge.expiresAt <= nowMs()) {
      if (challenge) passwordChallenges.delete(challengeKey);
      return sendJson(res, 401, { ok: false, error: '邮箱验证已过期，请重新获取验证码' }, origin);
    }
    if (!validPassword(password)) {
      return sendJson(res, 400, { ok: false, error: `密码长度需要为 ${PASSWORD_MIN_LENGTH} 到 200 个字符` }, origin);
    }
    const user = db.users[challenge.email];
    if (!user) {
      passwordChallenges.delete(challengeKey);
      return sendJson(res, 401, { ok: false, error: '账号不存在，请重新验证邮箱' }, origin);
    }
    const passwordWasSet = Boolean(user.passwordSetAt);
    if (passwordWasSet && !verifyPassword(user, password)) {
      return sendJson(res, 401, { ok: false, error: '密码不正确' }, origin);
    }
    if (!passwordWasSet) {
      const salt = crypto.randomBytes(16).toString('hex');
      user.salt = salt;
      user.hash = hashPassword(password, salt);
      user.passwordSetAt = nowMs();
      if (challenge.name) user.name = challenge.name;
    }
    passwordChallenges.delete(challengeKey);
    recordLogin(user, 'email');
    createPersonalWorkspace(user);
    resolvePendingInvites(user);
    db.revision++;
    const token = createSession(user);
    await persistSoon();
    return sendJson(res, 200, { ok: true, token, email: user.email, user: publicUser(user) }, origin, { 'Set-Cookie': sessionCookieHeader(req, token, Math.floor(TOKEN_TTL_MS / 1000)) });
  }

  if (method === 'POST' && url.pathname === '/api/auth/exchange') {
    const body = await readJsonBody(req, 32 * 1024);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const codeVerifier = typeof body.code_verifier === 'string' ? body.code_verifier.trim() : '';
    const entry = desktopAuthCodes.get(code);
    desktopAuthCodes.delete(code);
    if (!entry || entry.expiresAt <= nowMs()) return sendJson(res, 401, { ok: false, error: '桌面端授权已过期，请重新授权' }, origin);
    const expectedChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const challengeMatches = entry.codeChallenge && expectedChallenge.length === entry.codeChallenge.length
      && crypto.timingSafeEqual(Buffer.from(expectedChallenge), Buffer.from(entry.codeChallenge));
    if (!PKCE_CHALLENGE_RE.test(codeVerifier) || !challengeMatches) {
      return sendJson(res, 401, { ok: false, error: '桌面端授权校验失败，请重新授权' }, origin);
    }
    const user = db.users[entry.email];
    if (!user) return sendJson(res, 401, { ok: false, error: '账号不存在，请先登录 account.agibase.dev' }, origin);
    const token = createSession(user);
    await persistSoon();
    return sendJson(res, 200, { ok: true, token, user: publicUser(user) }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/auth/authorize') {
    const user = getAuthUser(req);
    const redirectUri = url.searchParams.get('redirect_uri') || '';
    const state = url.searchParams.get('state') || '';
    const codeChallenge = url.searchParams.get('code_challenge') || '';
    const codeChallengeMethod = url.searchParams.get('code_challenge_method') || '';
    if (!validDesktopRedirect(redirectUri) || !state || state.length > 200
      || codeChallengeMethod !== 'S256' || !PKCE_CHALLENGE_RE.test(codeChallenge)) {
      return sendJson(res, 400, { ok: false, error: '桌面端授权参数无效' }, origin);
    }
    if (!user) return sendJson(res, 401, { ok: false, error: '请先在 account.agibase.dev 登录' }, origin);
    const now = nowMs();
    for (const [key, entry] of desktopAuthCodes) {
      if (!entry || entry.expiresAt <= now) desktopAuthCodes.delete(key);
    }
    if (desktopAuthCodes.size >= 10_000) return sendJson(res, 503, { ok: false, error: '桌面端授权服务繁忙，请稍后重试' }, origin);
    const code = crypto.randomBytes(24).toString('hex');
    desktopAuthCodes.set(code, { email: user.email, codeChallenge, expiresAt: now + DESKTOP_AUTH_CODE_TTL_MS });
    const callback = new URL(redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', state);
    res.writeHead(302, { Location: callback.toString() });
    return res.end();
  }

  // Everything below requires a valid Bearer token.
  const user = getAuthUser(req);
  if (!user) return sendJson(res, 401, { ok: false, error: '未授权或登录已过期，请重新登录' }, origin);
  createPersonalWorkspace(user);

  if (method === 'GET' && url.pathname === '/api/auth/me') {
    return sendJson(res, 200, { ok: true, user: publicUser(user) }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/account/settings') {
    const history = Array.isArray(user.loginHistory) ? user.loginHistory.slice(-20).reverse() : [];
    return sendJson(res, 200, {
      ok: true,
      user: publicUser(user),
      loginHistory: history,
      registrationSourceLabel: providerLabel(user.registrationSource || 'email'),
    }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/account/settings') {
    const body = await readJsonBody(req, 32 * 1024);
    if (typeof body.name === 'string') {
      const name = body.name.trim();
      if (!name || name.length > 50) return sendJson(res, 400, { ok: false, error: '姓名或昵称需要为 1–50 个字符' }, origin);
      user.name = name;
    }
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, user: publicUser(user) }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/admin/users') {
    if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以查看账号来源' }, origin);
    const source = cleanEmail(url.searchParams.get('source') || '');
    const users = Object.values(db.users)
      .filter((entry) => !source || (entry.registrationSource || 'email') === source)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(publicAdminUser);
    return sendJson(res, 200, { ok: true, users, sources: ['email', 'google', 'github'] }, origin);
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

  if (url.pathname === '/api/e2e/sync' && method === 'GET') {
    return sendJson(res, 200, e2eSnapshotFor(user, url.searchParams.get('since')), origin);
  }

  if (url.pathname === '/api/e2e/sync' && method === 'POST') {
    const body = await readJsonBody(req, 16 * 1024 * 1024);
    const now = nowMs();
    let changed = false;
    const incomingWorkspaces = Array.isArray(body.workspaces) ? body.workspaces : [];
    if (incomingWorkspaces.length > 500) return sendJson(res, 413, { ok: false, error: '加密工作区数量过多' }, origin);
    for (const raw of incomingWorkspaces) {
      const id = typeof raw?.id === 'string' && isSafeRecordKey(raw.id) ? raw.id.slice(0, 120) : '';
      const ciphertext = typeof raw?.ciphertext === 'string' ? raw.ciphertext : '';
      if (!id || !/^e2e-teams:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(ciphertext) || ciphertext.length > 14 * 1024 * 1024) continue;
      const existingWorkspace = db.workspaces?.[id];
      if (existingWorkspace && !isMemberOf(existingWorkspace, user)) continue;
      const existingRecord = db.encryptedWorkspaces[id];
      const memberIds = existingWorkspace
        ? Array.from(new Set([...(existingWorkspace.memberIds || []), existingWorkspace.ownerId].filter(Boolean)))
        : Array.from(new Set([user.id, ...(Array.isArray(raw.memberIds) ? raw.memberIds.filter((memberId) => typeof memberId === 'string' && memberId === user.id) : [])]));
      const ownerId = existingWorkspace?.ownerId || (typeof raw.ownerId === 'string' && raw.ownerId === user.id ? raw.ownerId : user.id);
      if (!existingWorkspace) {
        db.workspaces[id] = {
          id,
          name: '加密工作区',
          rootPath: '',
          owner: '',
          ownerId,
          memberIds,
          adminIds: [user.id],
          announcement: '',
          deviceLabel: '端到端加密',
          isPersonal: !!raw.isPersonal,
          lastSyncedAt: now,
          createdAt: now,
          updatedAt: now,
          e2e: true,
        };
      }
      const workspace = db.workspaces[id];
      if (existingWorkspace && (existingWorkspace.ownerId === user.id || user.role === 'admin') && Array.isArray(raw.adminIds)) {
        workspace.adminIds = Array.from(new Set(raw.adminIds.filter((mid) => typeof mid === 'string' && memberIds.includes(mid) && mid !== workspace.ownerId)));
      }
      // A workspace ciphertext is a client snapshot and may have been
      // produced before another member added a task.  Keep previously known
      // routing rows that are absent from this snapshot.  Explicit deletions
      // are applied through deletedIds below, so retaining omitted rows here
      // avoids silently losing concurrent work.
      const routesById = new Map((existingRecord?.routes || []).map((route) => [route.id, route]));
      const seenRouteIds = new Set();
      for (const candidate of Array.isArray(raw.routes) ? raw.routes : []) {
        const route = cleanE2ERoute(candidate, id, now);
        if (!route || seenRouteIds.has(route.id)) continue;
        seenRouteIds.add(route.id);
        const previous = existingRecord?.routes?.find((item) => item.id === route.id);
        if (route.assigneeId && !memberIds.includes(route.assigneeId)) {
          if (previous?.assigneeId && memberIds.includes(previous.assigneeId)) route.assigneeId = previous.assigneeId;
          else delete route.assigneeId;
        }
        const canChangeAssignment = canManageWorkspace(workspace, user) || previous?.assigneeId === user.id || route.assigneeId === user.id;
        let chosen = previous && !canChangeAssignment && previous.assigneeId !== route.assigneeId
          ? previous
          : (previous && previous.updatedAt > route.updatedAt ? previous : route);
        if (!isTaskSyncReviewer(workspace, user)) {
          if (chosen.status === 'done' && previous?.status !== 'done') chosen = { ...chosen, status: 'review' };
          else if (previous?.status === 'review' && chosen.status !== 'review') chosen = previous;
          else if (previous?.status === 'done' && chosen.status !== 'done') chosen = previous;
        }
        routesById.set(chosen.id, chosen);
      }
      const routes = [...routesById.values()];
      const incomingUpdatedAt = clientTimestamp(raw.updatedAt, now);
      if (!existingRecord || incomingUpdatedAt >= (existingRecord.updatedAt || 0)) {
        db.encryptedWorkspaces[id] = {
          id,
          ownerId: workspace.ownerId,
          memberIds: workspace.memberIds || [user.id],
          adminIds: workspace.adminIds || [],
          isPersonal: !!workspace.isPersonal,
          updatedAt: incomingUpdatedAt,
          routes,
          ciphertext,
          updatedBy: user.id,
        };
        scrubPlaintextWorkspace(id);
        changed = true;
      }
    }

    const deletedIdsInput = body.deletedIds && typeof body.deletedIds === 'object' ? body.deletedIds : {};
    for (const [taskId, tsRaw] of Object.entries(deletedIdsInput)) {
      if (!isSafeRecordKey(taskId)) continue;
      const ts = clientTimestamp(tsRaw, now);
      for (const record of Object.values(db.encryptedWorkspaces || {})) {
        const workspace = db.workspaces?.[record.id];
        if (!workspace || !isMemberOf(workspace, user)) continue;
        const route = record.routes?.find((item) => item.id === taskId);
        if (!route || ts < route.updatedAt) continue;
        // Completion/review is an organizer-owned transition. A regular member
        // must not bypass it by deleting the route through the sync tombstone.
        if (!isTaskSyncReviewer(workspace, user) && (route.status === 'review' || route.status === 'done')) continue;
        record.routes = record.routes.filter((item) => item.id !== taskId);
        db.deletedTasks[taskId] = { at: ts, workspaceId: record.id };
        record.updatedAt = Math.max(record.updatedAt || 0, ts);
        changed = true;
      }
    }

    if (body.deletedWorkspaceIds && typeof body.deletedWorkspaceIds === 'object') {
      for (const [workspaceId, tsRaw] of Object.entries(body.deletedWorkspaceIds)) {
        const workspace = db.workspaces?.[workspaceId];
        if (!workspace || workspace.isPersonal || workspace.ownerId !== user.id) continue;
        const ts = clientTimestamp(tsRaw, now);
        delete db.encryptedWorkspaces[workspaceId];
        delete db.workspaces[workspaceId];
        db.deletedWorkspaces[workspaceId] = { at: ts, memberIds: [...(workspace.memberIds || []), workspace.ownerId] };
        changed = true;
      }
    }
    if (changed) {
      db.revision++;
      await persistSoon();
    }
    return sendJson(res, 200, e2eSnapshotFor(user), origin);
  }

  if (method === 'POST' && (url.pathname === '/api/e2e/tasks/assign' || url.pathname === '/api/e2e/tasks/claim')) {
    const body = await readJsonBody(req, 32 * 1024);
    const taskId = typeof body.taskId === 'string' && isSafeRecordKey(body.taskId) ? body.taskId : '';
    let found = null;
    for (const record of Object.values(db.encryptedWorkspaces || {})) {
      const workspace = db.workspaces?.[record.id];
      if (!workspace || !isMemberOf(workspace, user)) continue;
      const route = record.routes?.find((item) => item.id === taskId);
      if (route) { found = { record, workspace, route }; break; }
    }
    if (!found) return sendJson(res, 404, { ok: false, error: '待办不存在或你没有访问权限' }, origin);
    if (url.pathname.endsWith('/assign')) {
      if (!canManageWorkspace(found.workspace, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以分配待办' }, origin);
      const assigneeId = typeof body.assigneeId === 'string' ? body.assigneeId : '';
      if (!assigneeId || (assigneeId !== found.workspace.ownerId && !(found.workspace.memberIds || []).includes(assigneeId))) return sendJson(res, 403, { ok: false, error: '只能把任务分配给该工作区的成员' }, origin);
      found.route.assigneeId = assigneeId;
      if (STATUSES.has(body.status)) found.route.status = body.status;
      found.route.claimedAt = 0;
    } else {
      if (!found.route.assigneeId) return sendJson(res, 409, { ok: false, error: '这个待办还没有分配给指定成员' }, origin);
      if (found.route.assigneeId !== user.id) return sendJson(res, 403, { ok: false, error: '这个待办已经分配给其他成员' }, origin);
      if (found.route.claimedAt) return sendJson(res, 200, { ok: true, route: found.route, alreadyClaimed: true }, origin);
      found.route.claimedAt = nowMs();
    }
    found.route.updatedAt = nowMs();
    found.record.updatedAt = found.route.updatedAt;
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, route: found.route, revision: db.revision }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/sync') {
    return sendJson(res, 200, snapshotFor(user), origin);
  }

  if (method === 'GET' && url.pathname === '/api/team/models') {
    return sendJson(res, 200, { ok: true, models: snapshotFor(user).models || [] }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/team/board') {
    const snapshot = boardSnapshotFor(user);
    const since = Number(url.searchParams.get('since') || 0);
    return sendJson(res, 200, {
      ...snapshot,
      board: {
        revision: snapshot.revision,
        changed: !Number.isFinite(since) || since <= 0 || since !== snapshot.revision,
        refreshedAt: snapshot.serverTime,
        pollAfterMs: 3000,
      },
    }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/team/skills') {
    return sendJson(res, 200, { ok: true, skills: snapshotFor(user).skills || [], revision: db.revision }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/team/skills') {
    return sendJson(res, 200, { ok: true, skills: snapshotFor(user).skills || [], revision: db.revision }, origin);
  }

  if (url.pathname === '/api/groups/messages') {
    if (method === 'GET') {
      const workspaceId = String(url.searchParams.get('workspaceId') || '').trim();
      const ws = isSafeRecordKey(workspaceId) ? db.workspaces[workspaceId] : null;
      if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
      if (!isMemberOf(ws, user)) return sendJson(res, 403, { ok: false, error: '你不是该组织群的成员' }, origin);
      if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
      const messages = Object.values(db.messages || {})
        .filter((message) => message && message.workspaceId === workspaceId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-500)
        .map(publicMessage);
      return sendJson(res, 200, { ok: true, messages, serverTime: nowMs() }, origin);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req, 64 * 1024);
      const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
      const ws = db.workspaces[workspaceId];
      if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
      if (!isMemberOf(ws, user)) return sendJson(res, 403, { ok: false, error: '你不是该组织群的成员' }, origin);
      if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
      const text = typeof body.body === 'string' ? body.body.trim() : '';
      if (!text) return sendJson(res, 400, { ok: false, error: '消息内容不能为空' }, origin);
      if (text.length > 4000) return sendJson(res, 400, { ok: false, error: '单条消息不能超过 4000 字' }, origin);
      const message = appendGroupMessage({
        workspaceId,
        senderId: user.id,
        senderName: user.name,
        body: text,
        kind: body.kind === 'task' ? 'task' : 'text',
        taskId: typeof body.taskId === 'string' ? body.taskId : '',
        resourceRef: cleanResourceRef(body.resourceRef),
        eventId: typeof body.eventId === 'string' ? body.eventId : '',
      });
      if (!message) return sendJson(res, 400, { ok: false, error: '消息内容无效' }, origin);
      db.revision++;
      await persistSoon();
      return sendJson(res, 201, { ok: true, message: publicMessage(message), revision: db.revision }, origin);
    }
  }

  if (method === 'POST' && url.pathname === '/api/groups/update') {
    const body = await readJsonBody(req, 64 * 1024);
    const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以修改群资料' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (typeof body.name === 'string' && body.name.trim()) ws.name = body.name.trim().slice(0, 120);
    if (typeof body.announcement === 'string') ws.announcement = body.announcement.trim().slice(0, 500);
    if (Array.isArray(body.adminIds) && (ws.ownerId === user.id || user.role === 'admin')) {
      ws.adminIds = Array.from(new Set(body.adminIds.filter((id) => typeof id === 'string' && id !== ws.ownerId && (ws.memberIds || []).includes(id))));
    }
    ws.updatedAt = nowMs();
    ws.lastSyncedAt = ws.updatedAt;
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, workspace: publicWorkspace(ws, user.id), revision: db.revision }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/groups/members/remove') {
    const body = await readJsonBody(req, 32 * 1024);
    const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
    const memberId = typeof body.memberId === 'string' ? body.memberId : '';
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以移除群成员' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!memberId || memberId === ws.ownerId) return sendJson(res, 400, { ok: false, error: '不能移除群主或所有者' }, origin);
    const target = Object.values(db.users).find((candidate) => candidate.id === memberId);
    ws.memberIds = (ws.memberIds || []).filter((id) => id !== memberId);
    ws.adminIds = (ws.adminIds || []).filter((id) => id !== memberId);
    ws.updatedAt = nowMs();
    appendGroupMessage({ workspaceId, body: `${user.name} 移除了成员 ${target?.name || memberId}` });
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, workspace: publicWorkspace(ws, user.id), revision: db.revision }, origin);
  }

  if (url.pathname === '/api/groups/models' || url.pathname === '/api/groups/skills') {
    const isModel = url.pathname === '/api/groups/models';
    const collection = isModel ? db.models : db.skills;
    if (method === 'GET') {
      const workspaceId = String(url.searchParams.get('workspaceId') || '').trim();
      const ws = isSafeRecordKey(workspaceId) ? db.workspaces[workspaceId] : null;
      if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
      if (!isMemberOf(ws, user)) return sendJson(res, 403, { ok: false, error: '你不是该组织群的成员' }, origin);
      if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
      const manager = canManageWorkspace(ws, user);
      const items = Object.values(collection || {})
        .filter((item) => item && item.workspaceId === workspaceId)
        .filter((item) => manager || (item.enabled !== false && (!item.assignedUserIds?.length || item.assignedUserIds.includes(user.id))))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map(isModel ? publicModel : publicSkill);
      return sendJson(res, 200, { ok: true, ...(isModel ? { models: items } : { skills: items }), canManage: manager, revision: db.revision }, origin);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req, 256 * 1024);
      const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
      const ws = db.workspaces[workspaceId];
      if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
      if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以配置群内共享资源' }, origin);
      if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
      const hasExplicitScope = Array.isArray(body.assignedUserIds);
      const assignedUserIds = cleanAssignedUserIds(body.assignedUserIds, ws);
      if (hasExplicitScope && body.assignedUserIds.length > 0 && !assignedUserIds.length) {
        return sendJson(res, 400, { ok: false, error: '共享范围只能选择本群成员' }, origin);
      }
      let id = typeof body.id === 'string' && isSafeRecordKey(body.id) && /^[A-Za-z0-9_.-]{1,100}$/.test(body.id) ? body.id : '';
      if (id && collection[id] && collection[id].workspaceId !== workspaceId) id = '';
      if (!id) id = `${isModel ? 'gmodel' : 'gskill'}-${crypto.randomBytes(8).toString('hex')}`;
      const previous = collection[id] && collection[id].workspaceId === workspaceId ? collection[id] : { id, workspaceId, createdAt: nowMs(), createdBy: user.id, createdByName: user.name };
      if (isModel) {
        const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 80) : '';
        const modelName = typeof body.model === 'string' ? body.model.trim().slice(0, 160) : '';
        if (!name || !provider || !modelName) return sendJson(res, 400, { ok: false, error: '共享模型需要名称、Provider 和模型标识' }, origin);
        collection[id] = {
          ...previous,
          id,
          workspaceId,
          name,
          provider,
          providerType: typeof body.providerType === 'string' ? body.providerType.trim().slice(0, 80) : (previous.providerType || ''),
          model: modelName,
          endpoint: typeof body.endpoint === 'string' ? body.endpoint.trim().slice(0, 500) : '',
          apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim().slice(0, 16_384) : (previous.apiKey || ''),
          enabled: body.enabled !== false,
          assignedUserIds: hasExplicitScope ? assignedUserIds : (previous.assignedUserIds || []),
          createdByName: previous.createdByName || user.name,
          updatedAt: nowMs(),
        };
      } else {
        const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
        const content = typeof body.content === 'string' ? body.content.slice(0, 100000) : '';
        if (!name || !content) return sendJson(res, 400, { ok: false, error: '共享 Skill 需要名称和指令内容' }, origin);
        collection[id] = {
          ...previous,
          id,
          workspaceId,
          name,
          description,
          content,
          enabled: body.enabled !== false,
          assignedUserIds: hasExplicitScope ? assignedUserIds : (previous.assignedUserIds || []),
          createdByName: previous.createdByName || user.name,
          updatedAt: nowMs(),
        };
      }
      const sysMessage = appendGroupMessage({
        workspaceId,
        body: `${user.name} 在群里共享了${isModel ? '模型' : ' Skill'}「${name}」`,
      });
      db.revision++;
      await persistSoon();
      return sendJson(res, 200, {
        ok: true,
        ...(isModel ? { model: publicModel(collection[id]) } : { skill: publicSkill(collection[id]) }),
        ...(sysMessage ? { message: publicMessage(sysMessage) } : {}),
        revision: db.revision,
      }, origin);
    }
  }

  if (method === 'POST' && (url.pathname === '/api/groups/models/remove' || url.pathname === '/api/groups/skills/remove')) {
    const isModel = url.pathname.includes('/models/');
    const collection = isModel ? db.models : db.skills;
    const body = await readJsonBody(req, 32 * 1024);
    const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
    const id = typeof body.id === 'string' && isSafeRecordKey(body.id) ? body.id : '';
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以移除群内共享资源' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!collection[id] || collection[id].workspaceId !== workspaceId) return sendJson(res, 404, { ok: false, error: '共享资源不存在或不属于该群' }, origin);
    const removedName = collection[id].name;
    delete collection[id];
    appendGroupMessage({ workspaceId, body: `${user.name} 移除了群共享${isModel ? '模型' : ' Skill'}「${removedName}」` });
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, revision: db.revision }, origin);
  }

  if (url.pathname === '/api/admin/skills') {
    if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '只有团队管理员可以分发 Skill' }, origin);
    if (method === 'GET') return sendJson(res, 200, { ok: true, skills: Object.values(db.skills || {}).map(publicSkill), revision: db.revision }, origin);
    if (method === 'POST') {
      const body = await readJsonBody(req, 256 * 1024);
      const id = typeof body.id === 'string' && isSafeRecordKey(body.id) && /^[A-Za-z0-9_.-]{1,100}$/.test(body.id)
        ? body.id
        : `skill-${crypto.randomBytes(6).toString('hex')}`;
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
      const content = typeof body.content === 'string' ? body.content.slice(0, 100000) : '';
      if (!name || !content) return sendJson(res, 400, { ok: false, error: 'Skill 需要名称和内容' }, origin);
      const previous = db.skills[id] || { id, createdAt: nowMs(), createdBy: user.id };
      const assignedUserIds = Array.isArray(body.assignedUserIds)
        ? body.assignedUserIds.filter((entry) => typeof entry === 'string' && Object.values(db.users).some((candidate) => candidate.id === entry)).slice(0, 500)
        : (previous.assignedUserIds || []);
      db.skills[id] = {
        ...previous,
        id,
        name,
        description,
        content,
        enabled: body.enabled !== false,
        assignedUserIds,
        updatedAt: nowMs(),
      };
      db.revision++;
      await persistSoon();
      return sendJson(res, 200, { ok: true, skill: publicSkill(db.skills[id]), revision: db.revision }, origin);
    }
  }

  if (method === 'DELETE' && url.pathname.startsWith('/api/admin/skills/')) {
    if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '只有团队管理员可以分发 Skill' }, origin);
    const id = decodeURIComponent(url.pathname.slice('/api/admin/skills/'.length));
    if (!isSafeRecordKey(id) || !db.skills[id]) return sendJson(res, 404, { ok: false, error: 'Skill 不存在' }, origin);
    delete db.skills[id];
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, revision: db.revision }, origin);
  }

  if (url.pathname === '/api/admin/models') {
    if (user.role !== 'admin') return sendJson(res, 403, { ok: false, error: '只有团队管理员可以管理模型分发' }, origin);
    if (method === 'GET') return sendJson(res, 200, { ok: true, models: Object.values(db.models || {}).map(publicModel) }, origin);
    if (method === 'POST') {
      const body = await readJsonBody(req, 64 * 1024);
      const id = typeof body.id === 'string' && isSafeRecordKey(body.id) && /^[A-Za-z0-9_.-]{1,100}$/.test(body.id) ? body.id : `model-${crypto.randomBytes(6).toString('hex')}`;
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
      const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 80) : '';
      const modelName = typeof body.model === 'string' ? body.model.trim().slice(0, 160) : '';
      if (!name || !provider || !modelName) return sendJson(res, 400, { ok: false, error: '模型需要名称、Provider 和模型标识' }, origin);
      const previous = db.models[id] || { id, createdAt: nowMs() };
      const assignedUserIds = Array.isArray(body.assignedUserIds)
        ? body.assignedUserIds.filter((entry) => typeof entry === 'string' && Object.values(db.users).some((candidate) => candidate.id === entry)).slice(0, 500)
        : (previous.assignedUserIds || []);
      db.models[id] = {
        ...previous,
        id,
        name,
        provider,
        providerType: typeof body.providerType === 'string' ? body.providerType.trim().slice(0, 80) : (previous.providerType || ''),
        model: modelName,
        endpoint: typeof body.endpoint === 'string' ? body.endpoint.trim().slice(0, 500) : '',
        apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim().slice(0, 16_384) : (previous.apiKey || ''),
        enabled: body.enabled !== false,
        assignedUserIds,
        updatedAt: nowMs(),
      };
      db.revision++;
      await persistSoon();
      return sendJson(res, 200, { ok: true, model: publicModel(db.models[id]) }, origin);
    }
  }

  if (method === 'POST' && url.pathname === '/api/admin/tasks/assign') {
    const body = await readJsonBody(req, 64 * 1024);
    const taskId = typeof body.taskId === 'string' && isSafeRecordKey(body.taskId) ? body.taskId : '';
    const assigneeId = typeof body.assigneeId === 'string' ? body.assigneeId : '';
    const task = db.tasks[taskId];
    const workspace = task ? db.workspaces[task.workspaceId] : null;
    if (workspace?.e2e) return sendJson(res, 409, { ok: false, error: '该待办已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!task || !workspace) return sendJson(res, 404, { ok: false, error: '待办或工作区不存在' }, origin);
    if (user.role !== 'admin' && !canManageWorkspace(workspace, user)) {
      return sendJson(res, 403, { ok: false, error: '只有群主、群管理员或平台管理员可以分配待办' }, origin);
    }
    const assignee = Object.values(db.users).find((entry) => entry.id === assigneeId);
    if (!assignee) return sendJson(res, 404, { ok: false, error: '被指派成员不存在' }, origin);
    if (!isMemberOf(workspace, assignee)) {
      return sendJson(res, 403, { ok: false, error: '只能把任务分配给该工作区的成员' }, origin);
    }
    task.assignee = assignee.name;
    task.assigneeId = assignee.id;
    if (STATUSES.has(body.status)) task.status = body.status;
    task.assignmentPrompt = typeof body.assignmentPrompt === 'string' ? body.assignmentPrompt.slice(0, 50000) : task.assignmentPrompt || '';
    task.claimedAt = 0;
    task.updatedAt = nowMs();
    db.assignments[`${taskId}:${task.updatedAt}`] = { taskId, to: assignee.id, prompt: task.assignmentPrompt, at: task.updatedAt, by: user.id };
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, task }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/tasks/claim') {
    const body = await readJsonBody(req, 64 * 1024);
    const taskId = typeof body.taskId === 'string' && isSafeRecordKey(body.taskId) ? body.taskId : '';
    const task = db.tasks[taskId];
    const workspace = task ? db.workspaces[task.workspaceId] : null;
    if (workspace?.e2e) return sendJson(res, 409, { ok: false, error: '该待办已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!task || !workspace || !isMemberOf(workspace, user)) return sendJson(res, 404, { ok: false, error: '待办不存在或你没有访问权限' }, origin);
    if (!task.assigneeId) return sendJson(res, 409, { ok: false, error: '这个待办还没有分配给指定成员' }, origin);
    if (task.assigneeId !== user.id) return sendJson(res, 403, { ok: false, error: '这个待办已经分配给其他成员' }, origin);
    if (task.claimedAt) return sendJson(res, 200, { ok: true, task, alreadyClaimed: true }, origin);
    const claimedAt = nowMs();
    task.assignee = user.name;
    task.claimedAt = claimedAt;
    task.updatedAt = claimedAt;
    db.assignments[`${taskId}:${task.updatedAt}`] = { taskId, to: user.id, prompt: task.assignmentPrompt || '', at: task.updatedAt, by: user.id, claimed: true };
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, task }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/tasks/note') {
    const body = await readJsonBody(req, 32 * 1024);
    const taskId = typeof body.taskId === 'string' && isSafeRecordKey(body.taskId) ? body.taskId : '';
    const noteBody = typeof body.note === 'string' ? body.note.trim().slice(0, 10000) : '';
    const task = db.tasks[taskId];
    const workspace = task ? db.workspaces[task.workspaceId] : null;
    if (!task || !workspace || !isMemberOf(workspace, user)) return sendJson(res, 404, { ok: false, error: '待办不存在或你没有访问权限' }, origin);
    if (workspace.e2e) return sendJson(res, 409, { ok: false, error: '该待办已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!noteBody) return sendJson(res, 400, { ok: false, error: '备注内容不能为空' }, origin);
    const note = {
      id: `note-${crypto.randomBytes(8).toString('hex')}`,
      body: noteBody,
      authorId: user.id,
      authorName: user.name,
      createdAt: nowMs(),
    };
    task.notes = Array.isArray(task.notes) ? [...task.notes, note].slice(-200) : [note];
    task.updatedAt = nowMs();
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, note, task, revision: db.revision }, origin);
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
    const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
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
    const id = typeof body.id === 'string' && isSafeRecordKey(body.id) ? body.id : '';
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
    if (personal.e2e || (Array.isArray(body.tasks) && body.tasks.some((task) => task?.workspaceId && db.workspaces[task.workspaceId]?.e2e))) {
      return sendJson(res, 409, { ok: false, error: '该工作区已启用端到端加密，请使用桌面端的加密同步' }, origin);
    }
    const remap = new Map(); // incoming client workspaceId -> effective server workspaceId

    if (Array.isArray(body.workspaces)) {
      for (const rawWs of body.workspaces) {
        if (!rawWs || typeof rawWs !== 'object' || typeof rawWs.id !== 'string' || !isSafeRecordKey(rawWs.id) || rawWs.id.length > 120) continue;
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
            const incomingTs = clientTimestamp(rawWs.updatedAt, 0);
            const canManageExisting = existing.isPersonal || canManageWorkspace(existing, user);
            const freshEnough = incomingTs >= existing.updatedAt;
            if (typeof rawWs.name === 'string' && rawWs.name.trim() && freshEnough && canManageExisting) {
              existing.name = existing.isPersonal ? existing.name : rawWs.name.trim().slice(0, 120);
              if (!existing.isPersonal && typeof rawWs.rootPath === 'string') existing.rootPath = rawWs.rootPath.slice(0, 1024);
              existing.lastSyncedAt = now;
              existing.updatedAt = Math.max(existing.updatedAt, incomingTs || now);
              changed = true;
            }
            if (!existing.isPersonal && canManageExisting && typeof rawWs.announcement === 'string' && freshEnough) {
              existing.announcement = rawWs.announcement.trim().slice(0, 500);
              changed = true;
            }
            remap.set(incomingId, existing.id);
          }
          continue;
        }
        const ts = clientTimestamp(rawWs.updatedAt, now);
        const newId = incomingId.startsWith('ws-p-') ? `${user.id}-${crypto.randomBytes(4).toString('hex')}` : incomingId;
        db.workspaces[newId] = {
          id: newId,
          name: typeof rawWs.name === 'string' && rawWs.name.trim() ? rawWs.name.trim().slice(0, 120) : '团队工作区',
          rootPath: typeof rawWs.rootPath === 'string' ? rawWs.rootPath.slice(0, 1024) : '',
          owner: user.name,
          ownerId: user.id,
          memberIds: [user.id],
          adminIds: [],
          announcement: typeof rawWs.announcement === 'string' ? rawWs.announcement.trim().slice(0, 500) : '',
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
        const existingBeforeSync = typeof raw?.id === 'string' ? db.tasks[raw.id] : null;
        const targetWorkspace = db.workspaces[targetWsId];
        const canAssignHere = user.role === 'admin' || Boolean(targetWorkspace && canManageWorkspace(targetWorkspace, user));
        const rawAssigneeId = typeof raw?.assigneeId === 'string' ? raw.assigneeId : '';
        const targetMemberIds = new Set([targetWorkspace?.ownerId, ...(targetWorkspace?.memberIds || [])].filter(Boolean));
        const safeRaw = !canAssignHere
          ? { ...raw, assignee: existingBeforeSync?.assignee || user.name, assigneeId: existingBeforeSync?.assigneeId || user.id, assignmentPrompt: existingBeforeSync?.assignmentPrompt || '' }
          : rawAssigneeId && !targetMemberIds.has(rawAssigneeId)
            ? { ...raw, assigneeId: '', assignee: typeof raw.assignee === 'string' ? raw.assignee : '' }
            : raw;
        const clean = sanitizeTask(safeRaw, targetWsId, now);
        if (!clean) continue;
        // Notes are authored through /api/tasks/note. Preserve the server-owned
        // thread when a desktop client syncs the rest of a task record.
        if (Array.isArray(existingBeforeSync?.notes)) clean.notes = existingBeforeSync.notes;
        // Claim ownership is server-owned as well. A stale desktop snapshot
        // must never clear another member's claimedAt marker.
        if (existingBeforeSync) clean.claimedAt = existingBeforeSync.claimedAt || 0;
        // Completion and review metadata belong to group organizers/admins (or the
        // owner in a personal space). Ordinary members submit to 'review' and
        // cannot edit tasks while in review or reopen approved tasks.
        const canReviewHere = isTaskSyncReviewer(targetWorkspace, user)
          && (!existingBeforeSync || existingBeforeSync.workspaceId === targetWsId || isTaskSyncReviewer(db.workspaces[existingBeforeSync.workspaceId], user));
        if (!canReviewHere) {
          clean.reviewedBy = existingBeforeSync?.reviewedBy || '';
          clean.reviewedById = existingBeforeSync?.reviewedById || '';
          clean.reviewedAt = existingBeforeSync?.reviewedAt || 0;
          clean.reviewNote = existingBeforeSync?.reviewNote || '';
          if (existingBeforeSync) {
            if (existingBeforeSync.status === 'review') {
              clean.status = 'review';
              clean.title = existingBeforeSync.title;
              clean.prompt = existingBeforeSync.prompt;
              clean.note = existingBeforeSync.note || '';
              clean.functionName = existingBeforeSync.functionName;
              clean.priority = existingBeforeSync.priority;
              clean.workspaceId = existingBeforeSync.workspaceId;
              clean.contextPath = existingBeforeSync.contextPath || '';
            } else if (existingBeforeSync.status === 'done') {
              clean.status = 'done';
              clean.title = existingBeforeSync.title;
              clean.prompt = existingBeforeSync.prompt;
              clean.note = existingBeforeSync.note || '';
              clean.functionName = existingBeforeSync.functionName;
              clean.priority = existingBeforeSync.priority;
              clean.workspaceId = existingBeforeSync.workspaceId;
              clean.contextPath = existingBeforeSync.contextPath || '';
            } else if (clean.status === 'done') {
              clean.status = 'review';
            }
          } else if (clean.status === 'done') {
            clean.status = 'review';
          }
        }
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
      const ts = clientTimestamp(tsRaw, now);
      if (!isSafeRecordKey(taskId)) continue;
      const existing = db.tasks[taskId];
      if (existing) {
        if (!visibleIds.has(existing.workspaceId)) continue; // Cannot delete others' tasks.
        const workspace = db.workspaces[existing.workspaceId];
        // Keep the review workflow meaningful. Members can submit edits, but
        // only the workspace owner/manager may remove a task once it is in
        // review or has been approved as done.
        if (workspace && !isTaskSyncReviewer(workspace, user) && (existing.status === 'review' || existing.status === 'done')) continue;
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
        if (!isSafeRecordKey(wsId)) continue;
        const ws = db.workspaces[wsId];
        if (!ws || ws.isPersonal || ws.ownerId !== user.id) continue;
        const ts = clientTimestamp(tsRaw, now);
        const membersSnapshot = Array.from(new Set([...(ws.memberIds || []), ws.ownerId]));
        for (const task of Object.values(db.tasks)) {
          if (task.workspaceId === wsId) {
            db.deletedTasks[task.id] = { at: ts, workspaceId: wsId };
            delete db.tasks[task.id];
          }
        }
        for (const [messageId, message] of Object.entries(db.messages || {})) {
          if (message?.workspaceId === wsId) delete db.messages[messageId];
        }
        for (const [modelId, model] of Object.entries(db.models || {})) {
          if (model?.workspaceId === wsId) delete db.models[modelId];
        }
        for (const [skillId, skill] of Object.entries(db.skills || {})) {
          if (skill?.workspaceId === wsId) delete db.skills[skillId];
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
      id: `ws-group-${crypto.randomBytes(6).toString('hex')}`,
      name,
      rootPath: typeof body.rootPath === 'string' ? body.rootPath.slice(0, 1024) : '',
      owner: user.name,
      ownerId: user.id,
      memberIds: [user.id],
      adminIds: [],
      announcement: typeof body.announcement === 'string' ? body.announcement.trim().slice(0, 500) : '',
      deviceLabel: '组织群聊',
      isPersonal: false,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
      joinQrToken: crypto.randomBytes(24).toString('base64url'),
      joinQrCreatedAt: now,
      joinQrExpiresAt: now + 24 * 60 * 60_000,
    };
    db.workspaces[ws.id] = ws;
    appendGroupMessage({ workspaceId: ws.id, body: `${user.name} 创建了组织群「${name}」` });
    db.revision++;
    await persistSoon();
    return sendJson(res, 201, { ok: true, workspace: publicWorkspace(ws, user.id), workspaces: snapshotFor(user).workspaces }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/workspaces/dissolve') {
    const body = await readJsonBody(req, 32 * 1024);
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (ws.ownerId !== user.id) return sendJson(res, 403, { ok: false, error: '只有群主可以解散该群' }, origin);
    const at = nowMs();
    const memberIds = Array.from(new Set([...(ws.memberIds || []), ws.ownerId].filter(Boolean)));
    const taskIds = new Set(Object.values(db.tasks || {}).filter((task) => task?.workspaceId === workspaceId).map((task) => task.id));
    for (const [taskId, task] of Object.entries(db.tasks || {})) {
      if (task?.workspaceId === workspaceId) {
        delete db.tasks[taskId];
        db.deletedTasks[taskId] = { at, workspaceId };
      }
    }
    for (const [messageId, message] of Object.entries(db.messages || {})) {
      if (message?.workspaceId === workspaceId) delete db.messages[messageId];
    }
    for (const [modelId, model] of Object.entries(db.models || {})) {
      if (model?.workspaceId === workspaceId) delete db.models[modelId];
    }
    for (const [skillId, skill] of Object.entries(db.skills || {})) {
      if (skill?.workspaceId === workspaceId) delete db.skills[skillId];
    }
    for (const [assignmentId, assignment] of Object.entries(db.assignments || {})) {
      if (assignment?.workspaceId === workspaceId || taskIds.has(assignment?.taskId)) delete db.assignments[assignmentId];
    }
    for (const [requestId, request] of Object.entries(db.joinRequests || {})) {
      if (request?.workspaceId === workspaceId) delete db.joinRequests[requestId];
    }
    delete db.encryptedWorkspaces?.[workspaceId];
    delete db.workspaces[workspaceId];
    db.deletedWorkspaces[workspaceId] = { at, memberIds };
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, { ok: true, workspaceId, revision: db.revision }, origin);
  }

  // Generate or rotate the QR join token.  The token is only returned to the
  // owner/group manager, while the resulting join request still needs review.
  if ((method === 'POST' || method === 'GET') && (url.pathname === '/api/workspaces/join-qr' || url.pathname === '/api/groups/join-qr')) {
    const body = method === 'POST' ? await readJsonBody(req, 32 * 1024) : {};
    // The compact groups endpoint accepts a QR token to submit a join request.
    // Keep this alias alongside /api/groups/join-requests for clients that use
    // a dedicated QR action.
    if (method === 'POST' && url.pathname === '/api/groups/join-qr' && typeof body.token === 'string' && body.rotate !== true) {
      const token = body.token.trim();
      const ws = Object.values(db.workspaces || {}).find((candidate) => candidate && !candidate.isPersonal && candidate.joinQrToken === token && (!candidate.joinQrExpiresAt || candidate.joinQrExpiresAt > nowMs())) || null;
      if (!token || !ws) return sendJson(res, 404, { ok: false, error: '入群二维码无效或已失效' }, origin);
      if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
      if ((ws.memberIds || []).includes(user.id)) return sendJson(res, 409, { ok: false, error: '你已经是该群成员' }, origin);
      let request = joinRequestForIdentifier(ws.id, 'qr', token);
      if (request && request.requesterId === user.id) {
        return sendJson(res, 200, { ok: true, status: 'pending', request: publicJoinRequest(request), workspace: publicWorkspace(ws, user.id) }, origin);
      }
      request = newJoinRequest({ workspaceId: ws.id, method: 'qr', identifier: token, target: user });
      db.revision++;
      await persistSoon();
      return sendJson(res, 201, { ok: true, status: 'pending', message: '入群申请已提交，等待群主或管理员审核', request: publicJoinRequest(request), workspace: publicWorkspace(ws, user.id) }, origin);
    }
    const workspaceId = typeof (body.workspaceId || url.searchParams.get('workspaceId')) === 'string'
      ? String(body.workspaceId || url.searchParams.get('workspaceId')).trim() : '';
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以管理入群二维码' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!ws.joinQrToken || !ws.joinQrExpiresAt || ws.joinQrExpiresAt <= nowMs() || method === 'POST' && body.rotate === true) {
      ws.joinQrToken = crypto.randomBytes(24).toString('base64url');
      ws.joinQrCreatedAt = nowMs();
      ws.joinQrExpiresAt = ws.joinQrCreatedAt + 24 * 60 * 60_000;
      ws.updatedAt = nowMs();
      db.revision++;
      await persistSoon();
    }
    const joinUrl = `${PUBLIC_URL}/join?workspaceId=${encodeURIComponent(ws.id)}&token=${encodeURIComponent(ws.joinQrToken)}`;
    return sendJson(res, 200, {
      ok: true,
      token: ws.joinQrToken,
      joinUrl,
      createdAt: ws.joinQrCreatedAt || ws.updatedAt || 0,
      expiresAt: ws.joinQrExpiresAt || 0,
      workspace: publicWorkspace(ws, user.id),
    }, origin);
  }

  // A member submits an entry request through one of the three supported
  // methods.  No request grants membership until the owner/admin reviews it.
  if (method === 'POST' && url.pathname === '/api/groups/join-requests') {
    const body = await readJsonBody(req, 32 * 1024);
    const requestedMethod = cleanJoinMethod(body.method || (body.token ? 'qr' : ''));
    if (!JOIN_METHODS.has(requestedMethod)) {
      return sendJson(res, 400, { ok: false, error: '入群方式仅支持二维码、邮箱或账号 ID' }, origin);
    }

    let ws = null;
    let identifier = '';
    if (requestedMethod === 'qr') {
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
      ws = workspaceId ? db.workspaces[workspaceId] : null;
      if (!ws || ws.joinQrToken !== token || ws.joinQrExpiresAt && ws.joinQrExpiresAt <= nowMs()) {
        ws = Object.values(db.workspaces || {}).find((candidate) => candidate && !candidate.isPersonal && candidate.joinQrToken === token
          && (!candidate.joinQrExpiresAt || candidate.joinQrExpiresAt > nowMs())) || null;
      }
      if (!token || !ws || ws.isPersonal || (ws.joinQrExpiresAt && ws.joinQrExpiresAt <= nowMs())) {
        return sendJson(res, 404, { ok: false, error: '入群二维码无效或已失效' }, origin);
      }
      identifier = token;
    } else {
      const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
      ws = db.workspaces[workspaceId];
      if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
      identifier = requestedMethod === 'email' ? cleanEmail(body.identifier || body.email) : cleanAccountId(body.identifier || body.accountId);
      if (requestedMethod === 'email' && (!EMAIL_RE.test(identifier) || identifier.length > 254)) {
        return sendJson(res, 400, { ok: false, error: '请输入有效的邮箱地址' }, origin);
      }
      if (requestedMethod === 'accountId' && !ACCOUNT_ID_RE.test(identifier)) {
        return sendJson(res, 400, { ok: false, error: `请输入有效的账号 ID（${ACCOUNT_ID_LENGTH} 位数字）` }, origin);
      }
      // An unauthorised caller must not be able to create a request on behalf
      // of another account.  Managers use /workspaces/invite for invitations.
      const ownIdentifier = requestedMethod === 'email' ? user.email : cleanAccountId(user.accountId);
      if (identifier !== ownIdentifier) {
        return sendJson(res, 403, { ok: false, error: '只能使用当前账号的邮箱或账号 ID申请入群' }, origin);
      }
    }

    if ((ws.memberIds || []).includes(user.id)) {
      return sendJson(res, 409, { ok: false, error: '你已经是该群成员' }, origin);
    }
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    const existing = joinRequestForIdentifier(ws.id, requestedMethod, identifier);
    if (existing && existing.requesterId === user.id) {
      return sendJson(res, 200, { ok: true, status: 'pending', request: publicJoinRequest(existing), workspace: publicWorkspace(ws, user.id) }, origin);
    }
    const request = newJoinRequest({ workspaceId: ws.id, method: requestedMethod, identifier, target: user });
    db.revision++;
    await persistSoon();
    return sendJson(res, 201, {
      ok: true,
      status: 'pending',
      message: '入群申请已提交，等待群主或管理员审核',
      request: publicJoinRequest(request),
      workspace: publicWorkspace(ws, user.id),
    }, origin);
  }

  if (method === 'GET' && url.pathname === '/api/groups/join-requests') {
    const workspaceId = String(url.searchParams.get('workspaceId') || '').trim();
    const ws = db.workspaces[workspaceId];
    if (!ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '组织群不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以查看入群申请' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    const includeReviewed = url.searchParams.get('includeReviewed') === 'true';
    const requests = Object.values(db.joinRequests || {})
      .filter((request) => request && request.workspaceId === workspaceId && (includeReviewed || request.status === 'pending'))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(publicJoinRequest);
    return sendJson(res, 200, { ok: true, requests, workspace: publicWorkspace(ws, user.id) }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/groups/join-requests/review') {
    const body = await readJsonBody(req, 32 * 1024);
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim()
      : typeof body.id === 'string' ? body.id.trim() : '';
    const decision = body.decision === 'approve' || body.approved === true ? 'approve' : body.decision === 'reject' || body.approved === false ? 'reject' : '';
    const request = db.joinRequests[requestId];
    const ws = request ? db.workspaces[request.workspaceId] : null;
    if (!request || !ws || ws.isPersonal) return sendJson(res, 404, { ok: false, error: '入群申请不存在' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员可以审核入群申请' }, origin);
    if (ws.e2e) return sendJson(res, 409, { ok: false, error: '该组织群已启用端到端加密，请使用桌面端的加密同步' }, origin);
    if (!decision) return sendJson(res, 400, { ok: false, error: '审核结果必须是 approve 或 reject' }, origin);
    if (request.status !== 'pending') {
      return sendJson(res, 200, { ok: true, request: publicJoinRequest(request), workspace: publicWorkspace(ws, user.id) }, origin);
    }
    const target = userForJoinRequest(request);
    if (decision === 'approve' && !target) {
      return sendJson(res, 409, { ok: false, code: 'TARGET_NOT_REGISTERED', error: '申请人账号尚未注册，注册后才能通过审核' }, origin);
    }
    const now = nowMs();
    request.status = decision === 'approve' ? 'approved' : 'rejected';
    request.reviewedAt = now;
    request.reviewedBy = user.id;
    request.updatedAt = now;
    if (target) {
      request.requesterId = target.id;
      request.requesterName = target.name;
      request.requesterEmail = target.email;
      request.requesterAccountId = target.accountId || '';
    }
    if (decision === 'approve') {
      if (target.id === ws.ownerId) return sendJson(res, 400, { ok: false, error: '群主已经是该群所有者' }, origin);
      ws.memberIds = Array.from(new Set([...(ws.memberIds || []), target.id]));
      ws.invitedEmails = (ws.invitedEmails || []).filter((entry) => entry !== target.email);
      ws.invitedAccountIds = (ws.invitedAccountIds || []).filter((entry) => entry !== target.accountId);
      appendGroupMessage({ workspaceId: ws.id, body: `${user.name} 通过了 ${target.name} 的入群申请` });
    } else if (request.method === 'email') {
      ws.invitedEmails = (ws.invitedEmails || []).filter((entry) => entry !== request.identifier);
    } else if (request.method === 'accountId') {
      ws.invitedAccountIds = (ws.invitedAccountIds || []).filter((entry) => entry !== request.identifier);
    }
    ws.updatedAt = now;
    db.revision++;
    await persistSoon();
    return sendJson(res, 200, {
      ok: true,
      status: request.status,
      request: publicJoinRequest(request),
      workspace: publicWorkspace(ws, user.id),
    }, origin);
  }

  if (method === 'POST' && url.pathname === '/api/workspaces/invite') {
    const body = await readJsonBody(req, 64 * 1024);
    if (body.method !== undefined && cleanJoinMethod(body.method) !== 'email' && cleanJoinMethod(body.method) !== 'accountId') {
      return sendJson(res, 400, { ok: false, error: '邀请入群方式仅支持邮箱或账号 ID；二维码请使用入群二维码接口' }, origin);
    }
    const workspaceId = typeof body.workspaceId === 'string' && isSafeRecordKey(body.workspaceId) ? body.workspaceId : '';
    // Support identifier / accountId / legacy email payloads.
    const rawIdentifier = typeof body.identifier === 'string' && body.identifier.trim()
      ? body.identifier.trim()
      : typeof body.accountId === 'string' && body.accountId.trim()
        ? body.accountId.trim()
        : typeof body.email === 'string' ? body.email.trim() : '';
    const ws = db.workspaces[workspaceId];
    if (!ws) return sendJson(res, 404, { ok: false, error: '工作区不存在' }, origin);
    if (ws.isPersonal) return sendJson(res, 403, { ok: false, error: '个人空间不可邀请成员，请先新建团队工作区' }, origin);
    if (!canManageWorkspace(ws, user)) return sendJson(res, 403, { ok: false, error: '只有群主或群管理员才能邀请成员' }, origin);
    if (!rawIdentifier) return sendJson(res, 400, { ok: false, error: '请输入对方账号 ID 或邮箱' }, origin);

    const explicitMethod = body.method === undefined ? '' : cleanJoinMethod(body.method);
    const byEmail = explicitMethod === 'email' || (!explicitMethod && rawIdentifier.includes('@'));
    const email = byEmail ? cleanEmail(rawIdentifier) : '';
    const accountId = byEmail ? '' : cleanAccountId(rawIdentifier);
    if (byEmail && (!EMAIL_RE.test(email) || email.length > 254)) {
      return sendJson(res, 400, { ok: false, error: '请输入有效的邮箱地址' }, origin);
    }
    if (!byEmail && !ACCOUNT_ID_RE.test(accountId)) {
      return sendJson(res, 400, { ok: false, error: `请输入有效的账号 ID（${ACCOUNT_ID_LENGTH} 位数字）或邮箱` }, origin);
    }

    const methodName = byEmail ? 'email' : 'accountId';
    const identifier = byEmail ? email : accountId;
    const target = byEmail ? db.users[email] : findUserByAccountId(accountId);
    if (target && (ws.memberIds || []).includes(target.id)) {
      return sendJson(res, 409, { ok: false, error: '对方已经是该群成员' }, origin);
    }
    let request = joinRequestForIdentifier(workspaceId, methodName, identifier);
    if (!request) request = newJoinRequest({ workspaceId, method: methodName, identifier, target, requestedBy: user });
    else if (target && !request.requesterId) {
      request.requesterId = target.id;
      request.requesterName = target.name;
      request.requesterEmail = target.email;
      request.requesterAccountId = target.accountId || '';
      request.updatedAt = nowMs();
    }
    if (!target) {
      if (byEmail) {
        ws.invitedEmails = Array.from(new Set([...(ws.invitedEmails || []), email]));
        ws.invitedAccountIds = (ws.invitedAccountIds || []).filter((id) => id !== accountId);
      } else {
        ws.invitedAccountIds = Array.from(new Set([...(ws.invitedAccountIds || []), accountId]));
        ws.invitedEmails = (ws.invitedEmails || []).filter((e) => e !== email);
      }
    }
    ws.updatedAt = nowMs();
    db.revision++;
    await persistSoon();
    const targetLabel = target ? (target.accountId ? `账号 ID：${target.accountId}` : target.email) : identifier;
    const pendingMessage = `已向 ${targetLabel} 提交入群邀请，等待群主或管理员审核通过后加入「${ws.name}」`;
    return sendJson(res, 200, { ok: true, status: 'pending', message: pendingMessage, request: publicJoinRequest(request), workspace: publicWorkspace(ws, user.id) }, origin);
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' }, origin);
}

function normalizeClientIp(value) {
  const trimmed = String(value || '').trim();
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}


function serveStatic(req, res, pathname) {
  const routes = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/join': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/legal.css': ['legal.css', 'text/css; charset=utf-8'],
    '/privacy': ['privacy.html', 'text/html; charset=utf-8'],
    '/privacy.html': ['privacy.html', 'text/html; charset=utf-8'],
    '/terms': ['terms.html', 'text/html; charset=utf-8'],
    '/terms.html': ['terms.html', 'text/html; charset=utf-8'],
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
      'Cache-Control': pathname === '/' || pathname === '/index.html' || pathname === '/privacy' || pathname === '/privacy.html' || pathname === '/terms' || pathname === '/terms.html' ? 'no-cache' : (pathname.endsWith('.png') ? 'public, max-age=86400' : 'public, max-age=60'),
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
