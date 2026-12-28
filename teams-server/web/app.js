(() => {
  'use strict';

  const LS_SESSION = 'conecode.teams.web.session.v1'; // legacy bearer-token storage key, removed on load
  const CODE_COOLDOWN_MS = 60_000;
  const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;

  const ICONS = {
    eye: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18M10.6 5.7A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.4 17.4 0 0 1-3 3.9M6.4 6.4C3.9 8.3 2.5 12 2.5 12S6 18.5 12 18.5a9.7 9.7 0 0 0 4.1-.9M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
    desktop: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 20h8M12 17v3"/></svg>',
    mail: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>',
    lock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10" width="15" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v2"/></svg>',
    user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1.5A5.5 5.5 0 0 1 10.5 13h3a5.5 5.5 0 0 1 5.5 5.5V20"/></svg>',
    shield: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4.5 6v5.5c0 4.7 3.1 7.9 7.5 9.5 4.4-1.6 7.5-4.8 7.5-9.5V6L12 3Z"/><path d="m8.8 12 2.1 2.1 4.4-4.4"/></svg>',
    sync: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7v4h-4M4 17v-4h4"/><path d="M6.1 9a6.5 6.5 0 0 1 11.1-2L20 11M4 13l2.8 4a6.5 6.5 0 0 0 11.1-2"/></svg>',
    users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20v-1.5A5.5 5.5 0 0 1 8.5 13h1A5.5 5.5 0 0 1 15 18.5V20M16 5.5a3 3 0 0 1 0 5.5M18 13.5a4.5 4.5 0 0 1 3 4V20"/></svg>',
    back: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>',
    checkCircle: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>',
    alertCircle: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4.5M12 16h.01"/></svg>',
    info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    settings: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"/><path d="m19.4 15 .1.1-1.5 2.6-.2-.1a2 2 0 0 0-2.8.7l-.1.2h-3l-.1-.2a2 2 0 0 0-2.8-.7l-.2.1-1.5-2.6.1-.1a2 2 0 0 0 0-3l-.1-.1 1.5-2.6.2.1a2 2 0 0 0 2.8-.7l.1-.2h3l.1.2a2 2 0 0 0 2.8.7l.2-.1 1.5 2.6-.1.1a2 2 0 0 0 0 3Z"/></svg>',
  };

  const state = {
    token: '',
    user: null,
    serviceOnline: true,
    authMode: 'login',
    loginMethod: 'password',
    authBusy: false,
    authCodeSent: false,
    authCodeSentAt: 0,
    authCode: '',
    authChallengeToken: '',
    authPasswordSetup: false,
    authEmail: '',
    authName: '',
    authAccountId: '',
    authError: '',
    authInfo: '',
    joinInvite: null,
    joinInviteBusy: false,
    joinInviteError: '',
    joinInviteResult: '',
    authorizing: false,
    authorizeError: '',
    oauthProviders: { google: false, github: false },
    oauthProvidersLoaded: false,
    settingsLoading: false,
    settingsError: '',
    settingsInfo: '',
  };

  const appEl = document.getElementById('app');
  const toastRoot = document.getElementById('toast-root');
  let cooldownTimer = null;
  let desktopAuthTimer = null;
  let desktopPreflightInFlight = false;
  let authRequestSeq = 0;

  function safeRemove(key) {
    try { window.localStorage.removeItem(key); } catch {}
  }

  function readJoinInvite() {
    if (window.location.pathname !== '/join') return null;
    const params = new URLSearchParams(window.location.search);
    const token = String(params.get('token') || '').trim();
    if (!token) return null;
    return { workspaceId: String(params.get('workspaceId') || '').trim(), token };
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function applyTheme() {
    const dark = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }

  function loadSavedSession() {
    // Web sessions are restored from the Secure, HttpOnly teams_session cookie.
    // Remove the legacy localStorage bearer token so an XSS cannot recover it.
    safeRemove(LS_SESSION);
  }

  function saveSession(_token, user) {
    // The server's Secure, HttpOnly cookie is the web session authority.
    // Never copy a bearer token into renderer state or persistent storage.
    state.token = '';
    state.user = user || null;
    safeRemove(LS_SESSION);
  }

  function initials(name) {
    const text = String(name || '').trim();
    if (!text) return '?';
    if (/[一-龥]/.test(text)) return text.slice(-2);
    const parts = text.split(/[\s._@-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return text.slice(0, 2).toUpperCase();
  }

  function toast(message, isError = false) {
    if (!message) return;
    const el = document.createElement('div');
    el.className = isError ? 'toast error' : 'toast';
    el.setAttribute('role', isError ? 'alert' : 'status');
    el.textContent = message;
    toastRoot.appendChild(el);
    window.setTimeout(() => el.remove(), 3600);
  }

  async function api(path, method = 'GET', body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(path, {
        method,
        headers,
        credentials: 'same-origin',
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      state.serviceOnline = false;
      updateChrome();
      throw new Error('无法连接到服务器，请检查网络后重试');
    }
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { throw new Error(`服务器响应异常（HTTP ${res.status}）`); }
    if (res.ok) { state.serviceOnline = true; updateChrome(); }
    if (res.status === 401 && (state.token || state.user)) {
      saveSession('', null);
      stopCooldownTicker();
      clearDesktopTimer();
      state.authCodeSent = false;
      state.authCode = '';
      state.authChallengeToken = '';
      state.authBusy = false;
      state.authInfo = '';
      state.authError = '登录已过期，请重新验证邮箱';
      renderAuth('auth-email');
    }
    return { ok: res.ok, status: res.status, data };
  }

  async function submitJoinInvite() {
    if (!state.user || !state.joinInvite || state.joinInviteBusy || state.joinInviteResult) return;
    state.joinInviteBusy = true;
    state.joinInviteError = '';
    renderAccount();
    try {
      const res = await api('/api/groups/join-qr', 'POST', { token: state.joinInvite.token });
      if (!res.ok || !res.data.ok) throw new Error(res.data.error || '入群申请提交失败');
      state.joinInviteResult = res.data.message || '入群申请已提交，等待群主或管理员审核';
      state.joinInvite = null;
      state.joinInviteBusy = false;
      renderAccount();
      toast(state.joinInviteResult);
    } catch (err) {
      state.joinInviteBusy = false;
      state.joinInviteError = err?.message || '入群申请提交失败';
      if (!state.user) return;
      renderAccount();
    }
  }

  function updateChrome() {
    applyTheme();
  }

  function mountFrame() {
    applyTheme();
    appEl.innerHTML = `
      <div class="account-page">
        <header class="topbar">
          <div class="topbar-brand"><span>ConeCode</span><span class="topbar-brand-sub">账号</span></div>
        </header>
        <main class="page-main">
          <div class="login-layout">
            <div class="login-shell">
              <section class="panel" id="panel" aria-label="账号登录"></section>
            </div>
            <footer class="page-foot">ConeCode 账号服务 · 登录即代表你同意以安全方式使用本服务 · <a href="/privacy">隐私政策</a> · <a href="/terms">服务条款</a></footer>
          </div>
        </main>
      </div>`;
    updateChrome();
  }

  function focusField(id) {
    if (!id) return;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el) el.focus({ preventScroll: true });
    });
  }

  function desktopBannerHtml() {
    const req = getDesktopAuthRequest();
    if (!req) return '';
    return `<div class="desktop-banner">${ICONS.desktop}<div><strong>桌面端登录授权</strong><span>安全连接：account.agibase.dev</span><span>完成验证后，请点击授权按钮返回 ConeCode 桌面软件</span></div></div>`;
  }

  function stepProgressHtml(step) {
    const label = step === 2 ? '认证进度：设置或输入密码，第 2 步（共 2 步）' : '认证进度：验证邮箱，第 1 步（共 2 步）';
    return `<div class="step-progress" role="progressbar" aria-valuemin="1" aria-valuemax="2" aria-valuenow="${step}" aria-label="${label}"><span class="progress-seg active"></span><span class="progress-seg${step >= 2 ? ' active' : ''}"></span></div>`;
  }

  function oauthButtonsHtml() {
    const providersLoading = !state.oauthProvidersLoaded;
    const googleEnabled = !providersLoading && Boolean(state.oauthProviders.google);
    const githubEnabled = !providersLoading && Boolean(state.oauthProviders.github);
    const oauthButton = (provider, label, icon, enabled) => {
      const disabled = !enabled;
      const title = providersLoading ? '正在检查登录服务' : `${label} 登录尚未配置`;
      return `<a class="oauth-btn${disabled ? ' is-disabled' : ''}" href="${enabled ? oauthStartHref(provider) : '#'}"${disabled ? ` aria-disabled="true" tabindex="-1" title="${title}" data-oauth-disabled="${providersLoading ? 'loading' : 'unavailable'}"` : ''}>${icon}<span>Continue with ${label}</span></a>`;
    };
    return `<div class="oauth-divider"><span>或使用以下方式继续</span></div>
      <div class="oauth-buttons">
        ${oauthButton('google', 'Google', googleMarkHtml(), googleEnabled)}
        ${oauthButton('github', 'GitHub', githubMarkHtml(), githubEnabled)}
      </div>${!googleEnabled && !githubEnabled ? '<p class="oauth-hint">第三方登录正在配置中，你也可以使用邮箱登录。</p>' : ''}`;
  }

  function googleMarkHtml() {
    return '<svg class="oauth-mark google-mark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.35 12.27c0-.79-.07-1.55-.23-2.27H12v4.3h5.24a4.48 4.48 0 0 1-1.94 2.94v2.45h3.14c1.84-1.69 2.91-4.18 2.91-7.42z"/><path fill="#34A853" d="M12 21.5c2.63 0 4.84-.87 6.45-2.36l-3.14-2.45c-.87.58-1.98.92-3.31.92-2.54 0-4.69-1.72-5.46-4.03H3.29v2.53A9.74 9.74 0 0 0 12 21.5z"/><path fill="#FBBC05" d="M6.54 13.58A5.86 5.86 0 0 1 6.23 12c0-.55.1-1.08.31-1.58V7.89H3.29A9.74 9.74 0 0 0 2.25 12c0 1.57.38 3.05 1.04 4.11l3.25-2.53z"/><path fill="#EA4335" d="M12 6.39c1.43 0 2.71.49 3.72 1.45l2.79-2.79C16.84 3.47 14.63 2.5 12 2.5a9.74 9.74 0 0 0-8.71 5.39l3.25 2.53C7.31 8.11 9.46 6.39 12 6.39z"/></svg>';
  }

  function githubMarkHtml() {
    return '<svg class="oauth-mark github-mark" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5a9.5 9.5 0 0 0-3 18.52c.47.09.64-.2.64-.45v-1.74c-2.63.57-3.19-1.12-3.19-1.12-.43-1.1-1.05-1.39-1.05-1.39-.86-.59.07-.58.07-.58.95.07 1.45.98 1.45.98.85 1.45 2.23 1.03 2.78.79.09-.62.33-1.03.6-1.27-2.1-.24-4.3-1.05-4.3-4.67 0-1.03.37-1.87.98-2.53-.1-.24-.43-1.2.09-2.5 0 0 .8-.26 2.62.97a9.12 9.12 0 0 1 4.77 0c1.82-1.23 2.62-.97 2.62-.97.52 1.3.19 2.26.09 2.5.61.66.98 1.5.98 2.53 0 3.63-2.21 4.42-4.32 4.66.34.3.64.87.64 1.75v2.6c0 .25.17.54.65.45A9.5 9.5 0 0 0 12 2.5Z"/></svg>';
  }

  function oauthStartHref(provider) {
    const current = new URLSearchParams(window.location.search);
    const query = new URLSearchParams();
    for (const key of ['authorize', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method']) {
      const value = current.get(key);
      if (value) query.set(key, value);
    }
    const suffix = query.toString();
    return `/api/auth/oauth/${provider}/start${suffix ? `?${suffix}` : ''}`;
  }

  function noticeHtml(kind, message) {
    if (!message) return '';
    const icon = kind === 'error' ? ICONS.alertCircle : ICONS.info;
    return `<div class="notice ${kind}"${kind === 'error' ? ' role="alert"' : ''}>${icon}<span>${esc(message)}</span></div>`;
  }

  function busyLabel(text) {
    return `<span class="btn-spinner" aria-hidden="true"></span><span>${text}</span>`;
  }

  function fieldIconHtml(id, label, type, autocomplete, placeholder, icon, extra = '') {
    return `<div class="field"><label for="${id}">${label}</label><div class="input-wrap"><span class="input-leading-icon">${icon}</span><input class="field-input has-leading-icon" id="${id}" type="${type}" autocomplete="${autocomplete}" placeholder="${placeholder}"${extra} required /></div></div>`;
  }

  function renderAuth(focusId = 'auth-email') {
    stopCooldownTicker();
    clearDesktopTimer();
    applyTheme();
    const panel = document.getElementById('panel');
    if (!panel) return;

    const isReg = state.authMode === 'register';
    const passwordStep = Boolean(state.authChallengeToken);
    const codeStep = state.authCodeSent && !passwordStep;
    const disabled = state.authBusy ? ' disabled' : '';
    const tabsHtml = `<div class="auth-tabs" role="tablist" aria-label="账号操作">
      <button type="button" role="tab" aria-selected="${!isReg}" class="${!isReg ? 'active' : ''}" data-action="auth-mode" data-mode="login"${disabled}>登录</button>
      <button type="button" role="tab" aria-selected="${isReg}" class="${isReg ? 'active' : ''}" data-action="auth-mode" data-mode="register"${disabled}>注册账号</button>
    </div>`;

    let bodyHtml = '';
    if (passwordStep) {
      const assignedAccountId = state.authMode === 'register' && state.authAccountId
        ? `<div class="identity-strip"><span class="identity-label">系统分配账号 ID</span><span class="identity-text">${esc(state.authAccountId)}</span></div>`
        : '';
      bodyHtml = `
        <button type="button" class="back-btn" data-action="auth-email-edit"${disabled}>${ICONS.back}返回上一步</button>
        ${stepProgressHtml(2)}
        <div class="panel-head"><h1>${state.authPasswordSetup ? '设置登录密码' : '输入登录密码'}</h1><p class="panel-sub">${state.authPasswordSetup ? '邮箱验证成功。设置密码后，今后也可以直接使用邮箱密码登录。' : '邮箱验证已通过，输入密码以确认你的身份。'}</p></div>
        <form id="auth-form" class="form-stack" novalidate>
          ${noticeHtml('error', state.authError)}
          <div class="identity-strip"><span class="identity-label">验证账号</span><span class="identity-text">${esc(state.authEmail)}</span><button type="button" class="link-btn" data-action="auth-reset"${disabled}>更换</button></div>
          ${assignedAccountId}
          <div class="field">
            <div class="field-head"><label for="auth-password">密码</label>${state.authPasswordSetup ? '<span class="field-side">8–200 个字符</span>' : ''}</div>
            <div class="input-wrap">
              <span class="input-leading-icon">${ICONS.lock}</span>
              <input class="field-input has-leading-icon password-input" id="auth-password" type="password" minlength="8" maxlength="200" autocomplete="${state.authPasswordSetup ? 'new-password' : 'current-password'}" placeholder="${state.authPasswordSetup ? '设置至少 8 位的登录密码' : '输入你的登录密码'}"${disabled} required />
              <button type="button" class="input-trailing-btn" data-action="toggle-password" aria-label="显示密码" aria-pressed="false">${ICONS.eye}</button>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary btn-block" id="auth-submit"${disabled}>${state.authBusy ? busyLabel(state.authPasswordSetup ? '正在设置并登录…' : '正在登录…') : (state.authPasswordSetup ? '设置密码并登录' : '登录并继续')}</button>
          </div>
        </form>`;
    } else if (codeStep) {
      const nameField = isReg ? `<div class="field"><label for="auth-name">姓名或昵称</label><div class="input-wrap"><span class="input-leading-icon">${ICONS.user}</span><input class="field-input has-leading-icon" id="auth-name" type="text" maxlength="50" autocomplete="name" placeholder="你的姓名或昵称" value="${esc(state.authName)}"${disabled} required /></div></div>` : '';
      // The server assigns an immutable, collision-safe account ID after email
      // verification. Keep it visible when verification has returned it, while
      // never asking a new user to choose one.
      const accountIdStrip = isReg && state.authAccountId ? `<div class="identity-strip"><span class="identity-label">系统分配账号 ID</span><span class="identity-text">${esc(state.authAccountId)}</span></div>` : '';
      bodyHtml = `
        <button type="button" class="back-btn" data-action="auth-email-edit"${disabled}>${ICONS.back}返回修改注册信息</button>
        ${stepProgressHtml(1)}
        <div class="panel-head"><h1>输入验证码</h1><p class="panel-sub">我们已向你的邮箱发送了一封验证邮件，请输入 6 位数字验证码。</p></div>
        <form id="auth-form" class="form-stack" novalidate>
          ${noticeHtml('error', state.authError)}
          <div class="identity-strip"><span class="identity-label">发送至</span><span class="identity-text">${esc(state.authEmail)}</span><button type="button" class="link-btn" data-action="auth-reset"${disabled}>更换</button></div>
          ${accountIdStrip}
          ${nameField}
          <div class="field">
            <div class="field-head"><label for="auth-code">邮箱验证码</label><span class="field-side">10 分钟内有效</span></div>
            <div class="code-field-row">
              <input class="field-input code-input" id="auth-code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="输入 6 位验证码" autocomplete="one-time-code" value="${esc(state.authCode)}" required />
              <button type="button" class="btn btn-secondary btn-resend" id="auth-resend" data-action="auth-resend"${disabled}>重新发送</button>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary btn-block" id="auth-submit"${disabled}>${state.authBusy ? busyLabel('正在验证…') : '验证并继续'}</button>
          </div>
        </form>`;
    } else {
      const title = isReg ? '创建 ConeCode 账号' : (state.loginMethod === 'password' ? '登录你的账号' : '使用验证码登录');
      const sub = isReg
        ? '填写基本信息，验证邮箱后即可创建账号。'
        : (state.loginMethod === 'password' ? '欢迎回来，请使用邮箱和密码登录。' : '无需密码，通过邮箱验证码安全登录。');
      const nameField = isReg ? fieldIconHtml('auth-name', '姓名或昵称', 'text', 'name', '请输入姓名或昵称', ICONS.user, ` maxlength="50" value="${esc(state.authName)}"${disabled}`) : '';
      const emailField = fieldIconHtml('auth-email', '邮箱地址', 'email', 'email', 'name@example.com', ICONS.mail, ` value="${esc(state.authEmail)}"${disabled}`);
      let passwordOrAction = '';
      if (!isReg && state.loginMethod === 'password') {
        passwordOrAction = `
          <div class="field">
            <div class="field-head"><label for="auth-password">密码</label><button type="button" class="link-btn" data-action="auth-method" data-method="code"${disabled}>使用验证码登录</button></div>
            <div class="input-wrap">
              <span class="input-leading-icon">${ICONS.lock}</span>
              <input class="field-input has-leading-icon password-input" id="auth-password" type="password" minlength="8" maxlength="200" autocomplete="current-password" placeholder="输入登录密码"${disabled} required />
              <button type="button" class="input-trailing-btn" data-action="toggle-password" aria-label="显示密码" aria-pressed="false">${ICONS.eye}</button>
            </div>
          </div>`;
      } else if (!isReg && state.loginMethod === 'code') {
        passwordOrAction = `<div class="method-switch-row"><span>更习惯使用密码？</span><button type="button" class="link-btn" data-action="auth-method" data-method="password"${disabled}>使用密码登录</button></div>`;
      }
      const submitText = isReg ? '发送验证码，继续注册' : (state.loginMethod === 'password' ? '登录' : '发送验证码');
      bodyHtml = `
        ${tabsHtml}
        <div class="panel-head"><h1>${title}</h1><p class="panel-sub">${sub}</p></div>
        <form id="auth-form" class="form-stack" novalidate>
          ${noticeHtml('error', state.authError)}
          ${noticeHtml('info', state.authInfo)}
          ${nameField}
          ${emailField}
          ${passwordOrAction}
          <div class="form-actions">
            <button type="submit" class="btn btn-primary btn-block btn-login" id="auth-submit"${disabled}>${state.authBusy ? busyLabel('请稍候…') : submitText}</button>
          </div>
        </form>
        <div class="panel-security-note">${ICONS.shield}<span>${isReg ? '账号 ID 将由系统随机分配，注册完成后可用于邀请你加入团队' : '首次使用？点击上方「注册账号」，系统会自动分配账号 ID'}</span></div>`;
    }

    const joinInviteNotice = state.joinInvite
      ? noticeHtml('info', '已识别二维码入群链接。登录后会提交入群申请，必须经过群主或管理员审核。')
      : '';
    panel.innerHTML = `${desktopBannerHtml()}${joinInviteNotice}${bodyHtml}${!passwordStep && !codeStep ? oauthButtonsHtml() : ''}`;
    document.getElementById('auth-form')?.addEventListener('submit', onAuthSubmit);
    if (state.authCodeSent && !passwordStep) startCooldownTicker();
    focusField(focusId);
  }

  function renderAccount() {
    stopCooldownTicker();
    applyTheme();
    const panel = document.getElementById('panel');
    if (!panel) return;
    const user = state.user || { name: '用户', email: '', role: 'member' };
    const desktopReq = getDesktopAuthRequest();
    const isAdmin = user.role === 'admin';
    const sourceLabels = { email: '邮箱', google: 'Google', github: 'GitHub' };
    const sourceLabel = sourceLabels[user.registrationSource] || '邮箱';
    const joinInviteHtml = state.joinInvite
      ? `<div class="join-invite-box">
          ${noticeHtml('info', '登录已完成，点击下方提交二维码入群申请。申请通过前不会加入群聊。')}
          ${noticeHtml('error', state.joinInviteError)}
          <button type="button" class="btn btn-primary btn-block" data-action="submit-join-invite"${state.joinInviteBusy ? ' disabled' : ''}>${state.joinInviteBusy ? busyLabel('正在提交申请…') : '提交入群申请'}</button>
        </div>`
      : noticeHtml('info', state.joinInviteResult);
    const metaRows = desktopReq
      ? `<div class="meta-row"><span class="meta-key">账号状态</span><span class="meta-value status-ok">${ICONS.checkCircle}已验证</span></div>
         <div class="meta-row"><span class="meta-key">桌面端授权</span><span class="meta-value">${state.authorizing ? '正在跳转…' : (state.authorizeError ? '需要处理' : '等待确认')}</span></div>`
      : `<div class="meta-row"><span class="meta-key">账号状态</span><span class="meta-value status-ok">${ICONS.checkCircle}授权有效</span></div>
         <div class="meta-row"><span class="meta-key">账号 ID</span><span class="meta-value">${esc(user.accountId || '未设置')}</span></div>
         <div class="meta-row"><span class="meta-key">账号角色</span><span class="meta-value">${isAdmin ? '管理员' : '成员'}</span></div>
         <div class="meta-row"><span class="meta-key">注册来源</span><span class="meta-value">${sourceLabel}</span></div>
         <div class="meta-row"><span class="meta-key">当前服务</span><span class="meta-value">${esc(window.location.host)}</span></div>`;

    const mainAction = desktopReq
      ? `<button type="button" class="btn btn-primary btn-block" data-action="authorize-desktop">${state.authorizing ? '正在返回桌面端…' : '授权并返回桌面端'}</button>`
      : '';

    panel.innerHTML = `
      ${desktopBannerHtml()}
      ${desktopReq ? stepProgressHtml(2) : ''}
      <div class="panel-head">
        <h1>${desktopReq ? '完成桌面端授权' : '账号已就绪'}</h1>
        <p class="panel-sub">${desktopReq ? '授权完成后会自动回到桌面软件，无需在此页面继续操作。' : '当前浏览器已登录。桌面端授权请在 ConeCode 桌面软件中发起。'}</p>
      </div>
      ${joinInviteHtml}
      <div class="account-profile">
        <span class="avatar" aria-hidden="true">${esc(initials(user.name))}</span>
        <div class="account-profile-info">
          <div class="account-profile-name">${esc(user.name)}</div>
          <div class="account-profile-email">${esc(user.email)}</div>
        </div>
      </div>
      <div class="meta-list">${metaRows}</div>
      ${noticeHtml('error', state.authorizeError)}
      ${desktopReq ? '' : `<div class="desktop-note">${ICONS.desktop}<p>在桌面软件的「团队与账号 → 同步」中点击「打开 account.agibase.dev 登录」，浏览器会自动完成跳转授权。</p></div>`}
      <div class="panel-actions">
        ${mainAction}
        ${!desktopReq ? `<button type="button" class="btn btn-secondary btn-block" data-action="account-settings">${ICONS.settings}<span>账号设置</span></button>` : ''}
        <button type="button" class="btn ${desktopReq ? 'btn-ghost' : 'btn-secondary'} btn-block" data-action="logout">退出登录</button>
      </div>`;
  }

  function renderSettings() {
    stopCooldownTicker();
    applyTheme();
    const panel = document.getElementById('panel');
    if (!panel) return;
    const user = state.user || {};
    const sourceLabels = { email: '邮箱验证码 / 密码', google: 'Google', github: 'GitHub' };
    const sourceLabel = sourceLabels[user.registrationSource] || '邮箱';
    const linked = Array.isArray(user.linkedProviders) && user.linkedProviders.length ? user.linkedProviders.map((p) => sourceLabels[p] || p).join('、') : '暂无';
    panel.innerHTML = `${desktopBannerHtml()}
      <button type="button" class="back-btn" data-action="account-back">${ICONS.back}返回账号</button>
      <div class="panel-head"><h1>账号设置</h1><p class="panel-sub">管理你的显示信息，并查看账号的登录与注册来源。</p></div>
      ${noticeHtml('error', state.settingsError)}${noticeHtml('info', state.settingsInfo)}
      <form id="settings-form" class="form-stack" novalidate>
        <div class="field"><label for="settings-name">姓名或昵称</label><div class="input-wrap"><span class="input-leading-icon">${ICONS.user}</span><input class="field-input has-leading-icon" id="settings-name" type="text" maxlength="50" autocomplete="name" value="${esc(user.name || '')}" required /></div></div>
        <div class="identity-strip"><span class="identity-label">登录邮箱</span><span class="identity-text">${esc(user.email || '')}</span></div>
        <div class="form-actions"><button type="submit" class="btn btn-primary btn-block"${state.settingsLoading ? ' disabled' : ''}>${state.settingsLoading ? busyLabel('正在保存…') : '保存设置'}</button></div>
      </form>
      <div class="settings-details">
        <div class="settings-detail"><span>注册来源</span><strong>${sourceLabel}</strong></div>
        <div class="settings-detail"><span>已关联登录方式</span><strong>${esc(linked)}</strong></div>
        <div class="settings-detail"><span>账号 ID</span><strong>${esc(user.accountId || '—')}</strong></div>
      </div>
      <div class="panel-actions"><button type="button" class="btn btn-secondary btn-block" data-action="logout">退出登录</button></div>`;
    document.getElementById('settings-form')?.addEventListener('submit', onSettingsSubmit);
    focusField('settings-name');
  }

  function renderSessionLoading() {
    const panel = document.getElementById('panel');
    if (!panel) return;
    panel.innerHTML = `<div aria-busy="true" aria-label="正在恢复登录状态"><div class="skeleton-block"><span class="skeleton-line w40"></span><span class="skeleton-line w70"></span><span class="skeleton-box"></span><span class="skeleton-btn"></span></div></div>`;
  }

  // ---------- Cooldown ticker ----------
  function cooldownRemaining() {
    if (!state.authCodeSent || !state.authCodeSentAt) return 0;
    return Math.max(0, Math.ceil((state.authCodeSentAt + CODE_COOLDOWN_MS - Date.now()) / 1000));
  }

  function syncCooldownUi() {
    const btn = document.getElementById('auth-resend');
    if (!btn) { stopCooldownTicker(); return; }
    const remain = cooldownRemaining();
    btn.disabled = state.authBusy || remain > 0;
    btn.textContent = state.authBusy ? '发送中…' : (remain > 0 ? `${remain} 秒后重发` : '重新发送');
  }

  function startCooldownTicker() {
    stopCooldownTicker();
    syncCooldownUi();
    if (document.getElementById('auth-resend')) {
      cooldownTimer = window.setInterval(syncCooldownUi, 500);
    }
  }

  function stopCooldownTicker() {
    if (cooldownTimer) { window.clearInterval(cooldownTimer); cooldownTimer = null; }
  }

  // ---------- Auth requests ----------
  function resetAuthFlow(keepEmail = true) {
    authRequestSeq++;
    state.authCodeSent = false;
    state.authCodeSentAt = 0;
    state.authCode = '';
    state.authChallengeToken = '';
    state.authPasswordSetup = false;
    state.authBusy = false;
    state.authError = '';
    state.authInfo = '';
    if (!keepEmail) state.authEmail = '';
  }

  async function onRequestCode(isResend = false) {
    if (state.authBusy) return;
    const emailEl = document.getElementById('auth-email');
    const emailInputValue = emailEl ? String(emailEl.value || '').trim().toLowerCase() : state.authEmail;
    const nameEl = document.getElementById('auth-name');
    const nameInputValue = nameEl ? String(nameEl.value || '').trim() : state.authName;
    const email = emailInputValue || state.authEmail;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      state.authError = '请输入有效的邮箱地址';
      renderAuth('auth-email');
      return;
    }
    if (state.authMode === 'register' && !nameInputValue && !isResend) {
      state.authError = '请填写姓名或昵称';
      renderAuth('auth-name');
      return;
    }

    const seq = ++authRequestSeq;
    state.authBusy = true;
    state.authError = '';
    state.authInfo = '';
    state.authEmail = email;
    if (!isResend) state.authAccountId = '';
    if (nameInputValue || !isResend) state.authName = nameInputValue;
    state.authChallengeToken = '';
    state.authPasswordSetup = false;
    renderAuth(isResend ? 'auth-code' : 'auth-email');

    try {
      const res = await api('/api/auth/request-code', 'POST', {
        email,
        mode: state.authMode,
      });
      if (seq !== authRequestSeq) return;
      if (!res.ok || !res.data.ok) {
        if (state.authMode === 'login' && res.data.code === 'ACCOUNT_NOT_REGISTERED') {
          state.authBusy = false;
          state.authMode = 'register';
          state.authInfo = '这个邮箱还没有 ConeCode 账号，已切换到注册流程。';
          state.authError = '';
          renderAuth('auth-name');
          return;
        }
        throw new Error(res.data.error || '验证码发送失败');
      }
      state.authCodeSent = true;
      state.authCodeSentAt = Date.now();
      state.authCode = '';
      state.authAccountId = typeof res.data.accountId === 'string' ? res.data.accountId : '';
      state.authBusy = false;
      renderAuth('auth-code');
    } catch (err) {
      if (seq !== authRequestSeq) return;
      state.authBusy = false;
      const msg = err.message || '验证码发送失败';
      state.authError = msg;
      // Guide an unknown email straight into registration. The email stays in
      // the form so the user can continue without repeating the first step.
      if (state.authMode === 'login' && /尚未注册|未注册|账号不存在/.test(msg)) {
        state.authMode = 'register';
        state.authInfo = '这个邮箱还没有 ConeCode 账号，已切换到注册流程。';
        state.authError = '';
        renderAuth('auth-name');
        return;
      }
      // Only the per-email 60s resend cooldown ("验证码已发送") means a code is already in flight;
      // the IP-wide rate limit ("验证码请求过于频繁") sends no code and must stay on the email step.
      if (msg.includes('验证码已发送')) {
        state.authCodeSent = true;
        state.authCodeSentAt = Date.now();
      }
      renderAuth(isResend ? 'auth-code' : 'auth-email');
    }
  }

  async function onDirectPasswordSubmit() {
    if (state.authBusy) return;
    const email = String(document.getElementById('auth-email')?.value || state.authEmail).trim().toLowerCase();
    const password = String(document.getElementById('auth-password')?.value || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      state.authError = '请输入有效的邮箱地址';
      renderAuth('auth-email');
      return;
    }
    if (password.length < 8) {
      state.authError = '密码长度至少需要 8 位';
      renderAuth('auth-password');
      return;
    }
    const seq = ++authRequestSeq;
    state.authBusy = true;
    state.authEmail = email;
    state.authError = '';
    renderAuth('auth-password');
    try {
      const res = await api('/api/auth/password', 'POST', { email, password });
      if (seq !== authRequestSeq) return;
      if (!res.ok || !res.data.ok || !res.data.token) {
        if (res.data.code === 'ACCOUNT_NOT_REGISTERED' || /账号不存在|尚未注册|未注册/.test(String(res.data.error || ''))) {
          state.authBusy = false;
          state.authMode = 'register';
          state.authInfo = '这个邮箱还没有 ConeCode 账号，已切换到注册流程。';
          state.authError = '';
          renderAuth('auth-name');
          return;
        }
        throw new Error(res.data.error || '邮箱或密码不正确');
      }
      saveSession(res.data.token, res.data.user);
      resetAuthFlow(true);
      renderAccount();
      void submitJoinInvite();
      toast(`欢迎回来，${res.data.user?.name || ''}`);
    } catch (err) {
      if (seq !== authRequestSeq) return;
      state.authBusy = false;
      state.authError = err.message || '邮箱或密码不正确';
      renderAuth('auth-password');
    }
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    if (state.authBusy) return;

    if (!state.authCodeSent && !state.authChallengeToken) {
      if (state.authMode === 'login' && state.loginMethod === 'password') {
        await onDirectPasswordSubmit();
        return;
      }
      await onRequestCode(false);
      return;
    }

    const isReg = state.authMode === 'register';
    if (state.authChallengeToken) {
      const password = String(document.getElementById('auth-password')?.value || '');
      if (password.length < 8) {
        state.authError = '密码长度至少需要 8 位';
        renderAuth('auth-password');
        return;
      }
      const seq = ++authRequestSeq;
      state.authBusy = true;
      state.authError = '';
      renderAuth();
      try {
        const res = await api('/api/auth/password', 'POST', { challengeToken: state.authChallengeToken, password });
        if (seq !== authRequestSeq) return;
        if (!res.ok || !res.data.ok || !res.data.token) throw new Error(res.data.error || '密码验证失败');
        saveSession(res.data.token, res.data.user);
        const passwordWasSet = state.authPasswordSetup;
        resetAuthFlow(true);
        renderAccount();
        void submitJoinInvite();
        toast(passwordWasSet ? `账号已创建，欢迎加入，${res.data.user?.name || ''}` : `欢迎回来，${res.data.user?.name || ''}`);
      } catch (err) {
        if (seq !== authRequestSeq) return;
        state.authBusy = false;
        state.authError = err.message || '密码验证失败';
        renderAuth('auth-password');
      }
      return;
    }

    const code = String(document.getElementById('auth-code')?.value || '').trim();
    const nameInput = String(document.getElementById('auth-name')?.value || '').trim();
    if (nameInput) state.authName = nameInput;
    state.authCode = code;
    state.authError = '';
    if (!/^\d{6}$/.test(code)) {
      state.authError = '请输入 6 位数字验证码';
      renderAuth('auth-code');
      return;
    }

    const seq = ++authRequestSeq;
    state.authBusy = true;
    renderAuth('auth-code');
    try {
      const res = await api('/api/auth/verify-code', 'POST', { email: state.authEmail, code, name: state.authName });
      if (seq !== authRequestSeq) return;
      if (!res.ok || !res.data.ok || !res.data.challengeToken) {
        throw new Error(res.data.error || '验证码验证失败');
      }
      state.authBusy = false;
      state.authChallengeToken = res.data.challengeToken;
      state.authPasswordSetup = Boolean(res.data.passwordSetupRequired);
      state.authAccountId = typeof res.data.user?.accountId === 'string' ? res.data.user.accountId : '';
      state.authCode = '';
      state.authError = '';
      state.authInfo = '';
      renderAuth('auth-password');
    } catch (err) {
      if (seq !== authRequestSeq) return;
      state.authBusy = false;
      state.authError = err.message || '验证码验证失败';
      renderAuth('auth-code');
    }
  }

  async function onSettingsSubmit(e) {
    e.preventDefault();
    if (state.settingsLoading) return;
    const name = String(document.getElementById('settings-name')?.value || '').trim();
    if (!name || name.length > 50) {
      state.settingsError = '姓名或昵称需要为 1–50 个字符';
      renderSettings();
      return;
    }
    state.settingsLoading = true;
    state.settingsError = '';
    state.settingsInfo = '';
    renderSettings();
    try {
      const res = await api('/api/account/settings', 'POST', { name });
      if (!res.ok || !res.data.ok) throw new Error(res.data.error || '保存设置失败');
      state.user = res.data.user || state.user;
      saveSession(state.token, state.user);
      state.settingsLoading = false;
      state.settingsInfo = '账号设置已保存。';
      renderSettings();
    } catch (err) {
      state.settingsLoading = false;
      state.settingsError = err.message || '保存设置失败';
      renderSettings();
    }
  }

  async function logout() {
    authRequestSeq++;
    clearDesktopTimer();
    stopCooldownTicker();
    try { await api('/api/auth/logout', 'POST', {}); } catch {}
    saveSession('', null);
    resetAuthFlow(true);
    state.authorizing = false;
    state.authorizeError = '';
    state.authInfo = '已退出当前账号。';
    renderAuth('auth-email');
  }

  // ---------- Desktop PKCE authorization ----------
  function getDesktopAuthRequest() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('authorize') !== '1') return null;
    return {
      redirectUri: params.get('redirect_uri') || '',
      state: params.get('state') || '',
      codeChallenge: params.get('code_challenge') || '',
      codeChallengeMethod: params.get('code_challenge_method') || '',
    };
  }

  function validateDesktopRequest(req) {
    if (!req) return '';
    try {
      const u = new URL(req.redirectUri);
      if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname) || !u.port
        || u.pathname !== '/callback' || u.username || u.password || u.search || u.hash) {
        return '授权回调地址无效，请回到桌面软件重新发起登录。';
      }
    } catch {
      return '授权回调地址无效，请回到桌面软件重新发起登录。';
    }
    if (!req.state || req.state.length > 200) return '授权状态参数无效，请回到桌面软件重新发起登录。';
    if (req.codeChallengeMethod !== 'S256' || !PKCE_CHALLENGE_RE.test(req.codeChallenge)) {
      return '桌面端授权校验参数（PKCE）缺失或无效，请回到桌面软件重新发起登录。';
    }
    return '';
  }

  function buildAuthorizeUrl(req) {
    const query = new URLSearchParams({
      redirect_uri: req.redirectUri,
      state: req.state,
      code_challenge: req.codeChallenge,
      code_challenge_method: req.codeChallengeMethod,
    });
    return `/api/auth/authorize?${query.toString()}`;
  }

  function clearDesktopTimer() {
    if (desktopAuthTimer) { window.clearTimeout(desktopAuthTimer); desktopAuthTimer = null; }
  }

  async function performDesktopAuthorize() {
    // OAuth sessions use the HttpOnly teams_session cookie and therefore do
    // not populate the bearer token kept in localStorage. A valid user loaded
    // from /api/auth/me must still be allowed to authorize the desktop client.
    if (desktopPreflightInFlight || (!state.token && !state.user)) return;
    const req = getDesktopAuthRequest();
    const validationError = validateDesktopRequest(req);
    if (validationError) {
      state.authorizeError = validationError;
      renderAccount();
      return;
    }

    desktopPreflightInFlight = true;
    state.authorizing = true;
    state.authorizeError = '';
    renderAccount();
    const url = buildAuthorizeUrl(req);
    try {
      // Preflight without following the 302 so invalid sessions/params show an inline error
      // instead of stranding the user on a raw JSON page.
      const preflight = await fetch(url, { method: 'GET', credentials: 'same-origin', redirect: 'manual', headers: { Accept: 'application/json, text/html' } });
      if (preflight.type === 'opaqueredirect' || preflight.status === 302 || preflight.status === 303) {
        window.location.assign(url);
        window.setTimeout(() => {
          if (!document.hidden) {
            desktopPreflightInFlight = false;
            state.authorizing = false;
            renderAccount();
          }
        }, 4000);
        return;
      }
      let message = `桌面端授权未完成（HTTP ${preflight.status}）`;
      try {
        const data = await preflight.json();
        if (data && data.error) message = String(data.error);
      } catch {}
      throw new Error(message);
    } catch (err) {
      desktopPreflightInFlight = false;
      state.authorizing = false;
      state.authorizeError = err.message || '无法完成桌面端授权，请重试或回到桌面软件重新发起';
      renderAccount();
    }
  }

  // ---------- Events ----------
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'auth-email') state.authEmail = t.value;
    else if (t.id === 'auth-name') state.authName = t.value;
    else if (t.id === 'auth-code') state.authCode = t.value.replace(/\s+/g, '');
  });

  document.addEventListener('click', (e) => {
    const oauthButton = e.target.closest('.oauth-btn.is-disabled');
    if (oauthButton) {
      e.preventDefault();
      toast(oauthButton.dataset.oauthDisabled === 'loading' ? '正在检查第三方登录服务，请稍候' : '该第三方登录方式尚未配置', true);
      return;
    }
    const target = e.target.closest('[data-action]');
    if (!target || target.disabled) return;
    switch (target.dataset.action) {
      case 'auth-mode': {
        const nextMode = target.dataset.mode === 'register' ? 'register' : 'login';
        if (nextMode === state.authMode) break;
        state.authMode = nextMode;
        resetAuthFlow(true);
        renderAuth(state.authMode === 'register' ? 'auth-name' : 'auth-email');
        break;
      }
      case 'auth-method': {
        if (state.authMode !== 'login') break;
        state.loginMethod = target.dataset.method === 'code' ? 'code' : 'password';
        resetAuthFlow(true);
        renderAuth('auth-email');
        break;
      }
      case 'auth-reset':
        resetAuthFlow(true);
        renderAuth('auth-email');
        break;
      case 'auth-email-edit':
        resetAuthFlow(true);
        renderAuth('auth-email');
        break;
      case 'auth-resend':
        void onRequestCode(true);
        break;
      case 'toggle-password': {
        const input = document.getElementById('auth-password');
        if (!input) break;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        target.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
        target.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
        target.setAttribute('aria-pressed', String(show));
        input.focus({ preventScroll: true });
        break;
      }
      case 'logout':
        void logout();
        break;
      case 'account-settings':
        state.settingsError = '';
        state.settingsInfo = '';
        renderSettings();
        break;
      case 'submit-join-invite':
        void submitJoinInvite();
        break;
      case 'account-back':
        state.settingsError = '';
        state.settingsInfo = '';
        renderAccount();
        break;
      case 'authorize-desktop':
        clearDesktopTimer();
        void performDesktopAuthorize();
        break;
      default:
        break;
    }
  });

  // ---------- Init ----------
  async function checkHealth() {
    try {
      const h = await fetch('/api/health', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      state.serviceOnline = h.ok;
    } catch {
      state.serviceOnline = false;
    }
    updateChrome();
  }

  async function loadOAuthProviders() {
    try {
      const response = await fetch('/api/auth/providers', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.providers) {
        state.oauthProviders = { google: Boolean(data.providers.google), github: Boolean(data.providers.github) };
      }
    } catch {} finally {
      state.oauthProvidersLoaded = true;
      if (!state.token && !state.user && !getDesktopAuthRequest()) renderAuth('auth-email');
    }
  }

  function consumeOAuthQuery() {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('oauth');
    if (!result) return '';
    const message = params.get('message') || '';
    params.delete('oauth');
    params.delete('message');
    const nextQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, document.title, cleanUrl);
    if (result === 'error') state.authError = message || '第三方登录失败，请重试';
    return result;
  }

  async function init() {
    applyTheme();
    const systemTheme = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    if (systemTheme) {
      if (typeof systemTheme.addEventListener === 'function') systemTheme.addEventListener('change', applyTheme);
      else systemTheme.addListener?.(applyTheme);
    }
    loadSavedSession();
    mountFrame();
    state.joinInvite = readJoinInvite();

    const oauthResult = consumeOAuthQuery();
    void loadOAuthProviders();

    if (oauthResult === 'success' && !state.token) {
      renderSessionLoading();
      try {
        const me = await api('/api/auth/me', 'GET');
        if (me.ok) {
          state.user = me.data.user || null;
          renderAccount();
          void submitJoinInvite();
          toast(`欢迎回来，${state.user?.name || ''}`);
          return;
        }
      } catch {}
      state.authError = '第三方登录已完成，但会话恢复失败，请重试';
      renderAuth('auth-email');
      return;
    }

    if (!state.token) {
      // OAuth uses an HttpOnly cookie, so restore that session even though there
      // is no bearer token in localStorage.
      if (oauthResult !== 'error') {
        renderSessionLoading();
        try {
          const me = await api('/api/auth/me', 'GET');
          if (me.ok) {
            state.user = me.data.user || null;
            renderAccount();
            void submitJoinInvite();
            void checkHealth();
            return;
          }
        } catch {}
      }
      renderAuth('auth-email');
      void checkHealth();
      return;
    }

    renderSessionLoading();
    void checkHealth();
    try {
      const me = await api('/api/auth/me', 'GET');
      if (me.ok) {
        state.user = me.data.user || state.user;
        saveSession(state.token, state.user);
        renderAccount();
        void submitJoinInvite();
        return;
      }
      if (!state.token) return; // 401 handler already switched to auth view.
    } catch {
      state.serviceOnline = false;
      updateChrome();
      toast('暂时无法验证登录状态，请检查网络后重试', true);
    }

    saveSession('', null);
    state.authError = '登录状态验证失败，请重新登录';
    renderAuth('auth-email');
  }

  void init();
})();
