(() => {
  'use strict';

  const LS_SESSION = 'conecode.teams.web.session.v1';
  const LS_VIEW = 'conecode.teams.viewMode';
  const LS_THEME = 'conecode.teams.theme';

  const STATUS_ORDER = ['todo', 'doing', 'review', 'done'];
  const STATUS_LABEL = { todo: '待开始', doing: '进行中', review: '待审核', done: '已完成' };
  const PRIORITIES = ['高', '中', '低'];

  const ICONS = {
    plus: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    search: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    sync: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-15.5 6M3 12a9 9 0 0 1 15.5-6"/><path d="M18 3v5h5M6 21v-5H1"/></svg>',
    grid: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>',
    user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/></svg>',
    users: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M15 21v-1a6 6 0 0 0-12 0v1"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-1a6 6 0 0 0-4-5.65M16 3.35a4 4 0 0 1 0 7.3"/></svg>',
    list: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
    board: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="5" height="16" rx="1.2"/><rect x="10" y="4" width="5" height="11" rx="1.2"/><rect x="17" y="4" width="4" height="14" rx="1.2"/></svg>',
    edit: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
    close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    logout: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
    sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    mail: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3 7 9 6 9-6"/></svg>',
    shield: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/><path d="m9 12 2 2 4-4"/></svg>',
    desktop: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  };

  const state = {
    token: '',
    user: null,
    workspaces: [],
    tasks: [],
    lastSyncAt: 0,
    syncing: false,
    activeWsId: 'all',
    statusFilter: 'all',
    query: '',
    viewMode: safeGet(LS_VIEW) || 'list',
    theme: safeGet(LS_THEME) || 'light',
    mobileNavOpen: false,
    authMode: 'login',
    authBusy: false,
    authError: '',
    authInfo: '',
    serviceOnline: true,
  };

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastRoot = document.getElementById('toast-root');

  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function safeSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch {}
  }
  function safeRemove(key) {
    try { window.localStorage.removeItem(key); } catch {}
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
  }

  function loadSavedSession() {
    try {
      const raw = JSON.parse(safeGet(LS_SESSION) || 'null');
      if (raw && typeof raw.token === 'string') {
        state.token = raw.token;
        state.user = raw.user || null;
      }
    } catch {}
  }

  function saveSession(token, user) {
    state.token = token || '';
    state.user = user || null;
    if (token) safeSet(LS_SESSION, JSON.stringify({ token, user }));
    else safeRemove(LS_SESSION);
  }

  function initials(name) {
    const text = String(name || '').trim();
    if (!text) return '?';
    if (/[一-龥]/.test(text)) return text.slice(-2);
    const parts = text.split(/[\s._@-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return text.slice(0, 2).toUpperCase();
  }

  function avatarHtml(name) {
    return `<span class="avatar">${esc(initials(name))}</span>`;
  }

  function relTime(ts) {
    if (!ts) return '—';
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60_000) return '刚刚';
    if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
    if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)} 天前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function prioHtml(priority) {
    const cls = priority === '高' ? 'prio-high' : priority === '中' ? 'prio-mid' : 'prio-low';
    return `<span class="ed-pill ${cls}">${esc(priority || '中')}</span>`;
  }

  function statusSelectHtml(task) {
    const opts = STATUS_ORDER.map((s) => `<option value="${s}"${task.status === s ? ' selected' : ''}>${STATUS_LABEL[s]}</option>`).join('');
    return `<select class="status-select st-${esc(task.status)}" data-status-task="${esc(task.id)}" aria-label="任务状态">${opts}</select>`;
  }

  function toast(message, isError = false) {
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
      res = await fetch(path, { method, headers, credentials: 'same-origin', body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      state.serviceOnline = false;
      throw new Error('无法连接到服务器，请检查网络后重试');
    }
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { throw new Error(`服务器响应异常（HTTP ${res.status}）`); }
    if (res.ok) state.serviceOnline = true;
    if (res.status === 401 && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/register')) {
      const hadSession = Boolean(state.token);
      saveSession('', null);
      state.workspaces = [];
      state.tasks = [];
      closeModal();
      if (hadSession) state.authError = '登录已过期，请重新登录';
      renderAuth();
    }
    return { ok: res.ok, status: res.status, data };
  }

  // ---------- Auth ----------
  function brandMarkHtml(large = false) {
    return `<img src="/app-icon.png" alt="" class="${large ? 'app-icon-lg' : 'app-icon'}" />`;
  }

  function renderAuth() {
    applyTheme();
    const isReg = state.authMode === 'register';
    appEl.innerHTML = `
      <div class="auth-page">
        <div class="auth-topbar">
          <button type="button" class="icon-btn" data-action="toggle-theme" aria-label="切换深浅色主题" title="切换主题">${ICONS.sun}</button>
        </div>
        <div class="auth-center">
          <div class="auth-brand-block">
            ${brandMarkHtml(true)}
            <div class="auth-brand-line">
              <span class="auth-brand-name serif-brand">ConeCode</span>
              <span class="tag-soft">团队工作区</span>
            </div>
            <p class="auth-brand-sub">个人空间独立，团队工作区协作，与桌面端实时同步。</p>
          </div>

          <div class="auth-card">
            <h1>${isReg ? '创建你的账号' : '登录团队工作区'}</h1>
            <p class="auth-card-sub">${isReg ? '注册后自动创建个人空间，也可以加入团队工作区。' : '使用邮箱和密码登录，自动同步你的云端工作区。'}</p>
            <div class="seg auth-seg" role="group" aria-label="登录或注册">
              <button type="button" class="${!isReg ? 'active' : ''}" data-action="auth-mode" data-mode="login" aria-pressed="${!isReg}">账号登录</button>
              <button type="button" class="${isReg ? 'active' : ''}" data-action="auth-mode" data-mode="register" aria-pressed="${isReg}">开放注册</button>
            </div>
            <form id="auth-form" class="form-stack" novalidate>
              ${state.authError ? `<div class="notice error" role="alert">${esc(state.authError)}</div>` : ''}
              ${state.authInfo ? `<div class="notice">${esc(state.authInfo)}</div>` : ''}
              ${isReg ? `<div class="field"><label for="auth-name">姓名 / 昵称</label><input id="auth-name" name="name" type="text" placeholder="例如：林墨" maxlength="50" autocomplete="name" required /></div>` : ''}
              <div class="field"><label for="auth-email">邮箱</label><input id="auth-email" name="email" type="email" placeholder="name@company.com" autocomplete="username" required /></div>
              <div class="field">
                <label for="auth-password">${isReg ? '设置密码' : '密码'}</label>
                <input id="auth-password" name="password" type="password" placeholder="${isReg ? '至少 8 个字符' : '输入登录密码'}" minlength="${isReg ? '8' : '1'}" autocomplete="${isReg ? 'new-password' : 'current-password'}" required />
                ${isReg ? '<span class="field-hint">密码至少 8 位，仅保存加密哈希。</span>' : ''}
              </div>
              <button type="submit" class="btn btn-primary btn-lg btn-block" id="auth-submit"${state.authBusy ? ' disabled' : ''}>${state.authBusy ? '请稍候…' : (isReg ? '注册并进入个人空间' : '登录并同步工作区')}</button>
            </form>
            <div class="auth-divider"><span>或</span></div>
            <button type="button" class="btn btn-secondary btn-lg btn-block github-login-btn" data-action="github-login">使用 GitHub 登录</button>
            <p class="field-hint auth-github-hint">登录后可把工作区保存到你有权限的 GitHub 仓库，并在其他设备拉取。</p>
          </div>

          <div class="auth-foot">
            <span class="ed-conn-badge${state.serviceOnline ? ' online' : ''}"><i></i>${state.serviceOnline ? 'account.agibase.dev 服务正常' : '服务暂时不可达'}</span>
            <span class="auth-foot-note">数据与 ConeCode 桌面端 Work 实时同步</span>
          </div>
        </div>
      </div>`;

    document.getElementById('auth-form')?.addEventListener('submit', onAuthSubmit);
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    if (state.authBusy) return;
    const isReg = state.authMode === 'register';
    const email = String(document.getElementById('auth-email')?.value || '').trim().toLowerCase();
    const password = String(document.getElementById('auth-password')?.value || '');
    const name = String(document.getElementById('auth-name')?.value || '').trim();
    state.authError = '';
    state.authInfo = '';
    if (!email || !email.includes('@')) { state.authError = '请输入有效的邮箱地址'; renderAuth(); return; }
    if (!password || (isReg && password.length < 8)) { state.authError = isReg ? '密码至少需要 8 个字符' : '请输入登录密码'; renderAuth(); return; }
    if (isReg && !name) { state.authError = '请填写你的姓名或昵称'; renderAuth(); return; }

    state.authBusy = true;
    renderAuth();
    try {
      const res = await api(isReg ? '/api/auth/register' : '/api/auth/login', 'POST', isReg ? { email, password, name } : { email, password });
      if (!res.ok || !res.data.ok || !res.data.token) {
        state.authError = res.data.error || '操作失败，请稍后重试';
        state.authBusy = false;
        renderAuth();
        return;
      }
      saveSession(res.data.token, res.data.user);
      state.authBusy = false;
      state.authError = '';
      state.activeWsId = 'all';
      state.statusFilter = 'all';
      renderShell();
      await loadSync({ silent: true });
      toast(isReg ? `注册成功，欢迎加入，${res.data.user?.name || name}！` : `欢迎回来，${res.data.user?.name || ''}！`);
    } catch (err) {
      state.authBusy = false;
      state.authError = err.message || '请求失败';
      renderAuth();
    }
  }

  async function logout() {
    try { await api('/api/auth/logout', 'POST', {}); } catch {}
    saveSession('', null);
    state.workspaces = [];
    state.tasks = [];
    state.activeWsId = 'all';
    state.authInfo = '已退出当前账号。';
    state.authError = '';
    closeModal();
    renderAuth();
  }

  // ---------- Shell & views ----------
  function activeWorkspace() {
    return state.workspaces.find((w) => w.id === state.activeWsId) || null;
  }

  function wsNameOf(id) {
    return state.workspaces.find((w) => w.id === id)?.name || '工作区';
  }

  function filteredTasks() {
    const q = state.query.trim().toLowerCase();
    return state.tasks.filter((t) => {
      if (state.activeWsId !== 'all' && t.workspaceId !== state.activeWsId) return false;
      if (state.statusFilter !== 'all' && t.status !== state.statusFilter) return false;
      if (q) {
        const hay = `${t.title} ${t.prompt} ${t.assignee} ${t.functionName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function renderShell() {
    applyTheme();
    const u = state.user || { name: '用户', email: '' };
    appEl.innerHTML = `
      <div class="shell">
        <aside class="sidebar${state.mobileNavOpen ? ' open' : ''}" id="sidebar" aria-label="工作区导航">
          <div class="sidebar-head">
            <div class="sidebar-brand">${brandMarkHtml()}<span class="serif-brand">ConeCode</span><span class="tag-mini">Teams</span></div>
            <button type="button" class="icon-btn sidebar-close" data-action="close-mobile-nav" aria-label="关闭侧栏">${ICONS.close}</button>
          </div>
          <nav class="sidebar-nav" id="sidebar-nav"></nav>
          <div class="sidebar-bottom">
            <div class="conn-card">
              <div class="conn-row"><span>云端同步</span><span class="ed-conn-badge online"><i></i>已连接</span></div>
              <div class="conn-sub" id="conn-sub">account.agibase.dev</div>
              <button type="button" class="btn btn-secondary btn-sm" data-action="refresh-sync">${ICONS.sync} 立即同步</button>
            </div>
            <div class="user-chip">
              ${avatarHtml(u.name)}
              <div class="user-chip-info">
                <div class="user-chip-name">${esc(u.name)}</div>
                <div class="user-chip-email">${esc(u.email)}</div>
              </div>
              <button type="button" class="icon-btn" data-action="logout" aria-label="退出登录" title="退出登录">${ICONS.logout}</button>
            </div>
          </div>
        </aside>
        <div class="main-col">
          <header class="topbar">
            <button type="button" class="icon-btn mobile-menu-btn" data-action="open-mobile-nav" aria-label="打开导航">${ICONS.menu}</button>
            <div class="topbar-crumb" id="topbar-crumb"></div>
            <div class="ed-search">
              ${ICONS.search}
              <input id="task-search" type="search" placeholder="搜索任务、负责人或提示词…" value="${esc(state.query)}" aria-label="搜索任务" />
            </div>
            <div class="topbar-actions">
              <div class="seg seg-compact" role="group" aria-label="视图方式">
                <button type="button" data-action="set-view" data-view="list" class="${state.viewMode === 'list' ? 'active' : ''}">${ICONS.list} 列表</button>
                <button type="button" data-action="set-view" data-view="board" class="${state.viewMode === 'board' ? 'active' : ''}">${ICONS.board} 看板</button>
              </div>
              <button type="button" class="icon-btn" data-action="toggle-theme" aria-label="切换深浅色主题" title="切换主题">${ICONS.sun}</button>
              <button type="button" class="btn btn-primary" data-action="new-task">${ICONS.plus} 新建任务</button>
            </div>
          </header>
          <main class="content" id="content"></main>
        </div>
      </div>`;

    document.getElementById('task-search')?.addEventListener('input', (e) => {
      state.query = e.target.value;
      renderContent();
    });

    renderSidebar();
    renderTopbarCrumb();
    renderContent();
  }

  function renderSidebar() {
    const nav = document.getElementById('sidebar-nav');
    if (!nav) return;
    const item = (id, icon, label, count, extra) => `
      <button type="button" class="nav-item${state.activeWsId === id ? ' active' : ''}" data-action="select-ws" data-ws-id="${esc(id)}" aria-current="${state.activeWsId === id ? 'true' : 'false'}">
        <span class="nav-item-icon">${icon}</span>
        <span class="nav-item-label">${esc(label)}</span>
        ${extra || ''}
        <span class="nav-count">${count}</span>
      </button>`;
    nav.innerHTML = `
      ${item('all', ICONS.grid, '全部工作区', state.tasks.length, '')}
      <div class="nav-group-label">
        <span>我的工作区</span>
        <button type="button" class="icon-btn" data-action="new-ws" aria-label="新建团队工作区" title="新建团队工作区">${ICONS.plus}</button>
      </div>
      ${state.workspaces.map((ws) => {
        const count = state.tasks.filter((t) => t.workspaceId === ws.id).length;
        return item(ws.id, ws.isPersonal ? ICONS.user : ICONS.users, ws.name, count, `<span class="ws-kind-mini">${ws.isPersonal ? '个人' : '团队'}</span>`);
      }).join('')}
      <div class="nav-tools">
        <button type="button" class="nav-item" data-action="github-workspace"><span class="nav-item-icon">↕</span><span class="nav-item-label">GitHub 工作区</span></button>
        ${state.user?.role === 'admin' ? '<button type="button" class="nav-item" data-action="admin-models"><span class="nav-item-icon">◆</span><span class="nav-item-label">模型分发</span></button>' : ''}
      </div>`;
  }

  function renderTopbarCrumb() {
    const crumb = document.getElementById('topbar-crumb');
    if (!crumb) return;
    const ws = activeWorkspace();
    crumb.innerHTML = ws ? `<span>工作区</span><span>/</span><strong>${esc(ws.name)}</strong>` : '<strong>全部工作区</strong>';
    const sub = document.getElementById('conn-sub');
    if (sub) sub.textContent = state.lastSyncAt ? `account.agibase.dev · ${relTime(state.lastSyncAt)}同步` : 'account.agibase.dev';
  }

  function renderContent() {
    const root = document.getElementById('content');
    if (!root) return;
    const ws = activeWorkspace();
    const scoped = state.activeWsId === 'all' ? state.tasks : state.tasks.filter((t) => t.workspaceId === state.activeWsId);
    const counts = { all: scoped.length, todo: 0, doing: 0, review: 0, done: 0 };
    for (const t of scoped) counts[t.status] = (counts[t.status] || 0) + 1;

    const title = ws ? ws.name : '全部工作区';
    const meta = ws
      ? (ws.isPersonal
        ? `你的专属个人空间，其他成员无法查看。共 ${scoped.length} 项任务。`
        : `${(ws.members || []).length} 名成员 · ${ws.role === 'owner' ? '由你创建' : `由 ${ws.owner} 创建`} · ${scoped.length} 项任务`)
      : `汇总你在 ${state.workspaces.length} 个可见工作区中的全部任务（${state.workspaces.length} 个工作区）。`;

    const filterPill = (key, label) => `<button type="button" role="tab" aria-selected="${state.statusFilter === key}" class="ed-tab${state.statusFilter === key ? ' active' : ''}" data-action="filter-status" data-status="${key}">${label}<span class="ed-tab-count">${counts[key]}</span></button>`;

    root.innerHTML = `
      <div class="ws-banner">
        <div>
          <div class="ws-title-row">
            <h1 class="ws-title">${esc(title)}</h1>
            ${ws ? `<span class="${ws.isPersonal ? 'tag-soft' : 'tag-accent'}">${ws.isPersonal ? '个人空间' : '团队工作区'}</span>` : '<span class="tag-soft">全局视图</span>'}
          </div>
          <p class="ws-meta">${esc(meta)}</p>
        </div>
        <div class="ws-actions">
          ${ws ? `
            ${!ws.isPersonal ? `<button type="button" class="btn btn-secondary" data-action="open-members" data-ws-id="${esc(ws.id)}">${ICONS.users} 成员</button>` : ''}
            <button type="button" class="btn btn-secondary" data-action="invite-open" data-ws-id="${esc(ws.id)}">${ICONS.mail} 邀请成员</button>
            ${!ws.isPersonal ? `<button type="button" class="btn btn-ghost btn-sm" data-action="rename-ws" data-ws-id="${esc(ws.id)}">重命名</button>` : ''}
            ${!ws.isPersonal && ws.role === 'owner' ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-ws" data-ws-id="${esc(ws.id)}">删除</button>` : ''}
          ` : `<button type="button" class="btn btn-secondary" data-action="new-ws">${ICONS.plus} 新建团队工作区</button>`}
        </div>
      </div>

      ${!ws ? `
        <div class="ed-sync-metrics">
          <div class="ed-metric"><strong>${counts.all}</strong><span>全部任务</span></div>
          <div class="ed-metric"><strong>${counts.doing}</strong><span>进行中</span></div>
          <div class="ed-metric"><strong>${counts.review}</strong><span>待审核</span></div>
          <div class="ed-metric"><strong>${counts.done}</strong><span>已完成</span></div>
        </div>` : ''}

      <div class="ed-tabs" role="tablist" aria-label="任务状态筛选">
        ${filterPill('all', '全部')}
        ${STATUS_ORDER.map((s) => filterPill(s, STATUS_LABEL[s])).join('')}
      </div>

      ${state.viewMode === 'board' ? renderBoard() : renderList()}
    `;
  }

  function emptyStateHtml() {
    const hasFilter = state.statusFilter !== 'all' || Boolean(state.query.trim());
    return `
      <div class="surface empty-state">
        <div class="empty-title">${hasFilter ? '没有符合筛选条件的任务' : '这个工作区还没有任务'}</div>
        <div class="empty-desc">${hasFilter ? '试试切换状态标签，或清空上方搜索关键词。' : '点击「新建任务」创建第一条任务，可设置提示词、负责人、功能与优先级。'}</div>
        ${!hasFilter ? '<button type="button" class="btn btn-primary" data-action="new-task">新建任务</button>' : '<button type="button" class="btn btn-secondary" data-action="clear-filter">清空筛选</button>'}
      </div>`;
  }

  function renderList() {
    const rows = filteredTasks();
    if (!rows.length) return emptyStateHtml();
    const showWs = state.activeWsId === 'all';
    return `
      <div class="surface">
        <div class="task-list-head"><span>任务与提示词</span><span>共 ${rows.length} 项</span></div>
        ${rows.map((t) => `
          <div class="task-row${t.status === 'done' ? ' is-done' : ''}" data-task-row="${esc(t.id)}">
            <div class="task-main-line">
              ${statusSelectHtml(t)}
              <div class="task-summary">
                <div class="task-title-line">
                  <button type="button" class="task-title-btn" data-action="edit-task" data-task-id="${esc(t.id)}">${esc(t.title)}</button>
                  ${prioHtml(t.priority)}
                  ${t.functionName ? `<span class="fn-tag">${esc(t.functionName)}</span>` : ''}
                </div>
                ${t.prompt ? `<div class="task-prompt">${esc(t.prompt)}</div>` : ''}
              </div>
              <div class="task-meta">
                ${showWs ? `<span class="ws-mini-tag hide-md" title="${esc(wsNameOf(t.workspaceId))}">${esc(wsNameOf(t.workspaceId))}</span>` : ''}
                <div class="assignee">${avatarHtml(t.assignee)}<span>${esc(t.assignee || '未指派')}</span></div>
                <span class="updated hide-md">${esc(relTime(t.updatedAt))}</span>
                <div class="row-actions">
                  <button type="button" class="icon-btn" data-action="edit-task" data-task-id="${esc(t.id)}" aria-label="编辑任务" title="编辑">${ICONS.edit}</button>
                  <button type="button" class="icon-btn" data-action="delete-task" data-task-id="${esc(t.id)}" aria-label="删除任务" title="删除">${ICONS.trash}</button>
                </div>
              </div>
            </div>
          </div>`).join('')}
      </div>`;
  }

  function renderBoard() {
    const scoped = filteredTasks();
    return `
      <div class="board-grid">
        ${STATUS_ORDER.map((st) => {
          const colTasks = scoped.filter((t) => t.status === st);
          return `
            <section class="board-col" aria-label="${STATUS_LABEL[st]}">
              <div class="board-col-head">
                <span class="board-col-title"><i class="dot dot-${st}"></i>${STATUS_LABEL[st]}</span>
                <span class="board-col-count">${colTasks.length}</span>
              </div>
              <div class="board-cards">
                ${colTasks.map((t) => `
                  <article class="k-card">
                    ${state.activeWsId === 'all' ? `<div class="k-ws-tag">${esc(wsNameOf(t.workspaceId))}</div>` : ''}
                    <button type="button" class="k-title" data-action="edit-task" data-task-id="${esc(t.id)}">${esc(t.title)}</button>
                    ${t.prompt ? `<p class="k-prompt">${esc(t.prompt)}</p>` : ''}
                    <div class="k-tags">${prioHtml(t.priority)}${t.functionName ? `<span class="fn-tag">${esc(t.functionName)}</span>` : ''}</div>
                    <div class="k-foot">
                      <div class="assignee">${avatarHtml(t.assignee)}<span>${esc(t.assignee || '未指派')}</span></div>
                      ${statusSelectHtml(t)}
                    </div>
                  </article>`).join('')}
              </div>
            </section>`;
        }).join('')}
      </div>`;
  }

  // ---------- Data sync ----------
  async function loadSync(opts = {}) {
    if (!state.token || state.syncing) return false;
    state.syncing = true;
    try {
      const res = await api('/api/sync', 'GET');
      if (!res.ok) return false;
      state.workspaces = Array.isArray(res.data.workspaces) ? res.data.workspaces : [];
      state.tasks = Array.isArray(res.data.tasks) ? res.data.tasks : [];
      state.lastSyncAt = Date.now();
      if (res.data.user) state.user = res.data.user;
      if (state.activeWsId !== 'all' && !state.workspaces.some((w) => w.id === state.activeWsId)) state.activeWsId = 'all';
      if (document.getElementById('content')) {
        renderSidebar();
        renderTopbarCrumb();
        renderContent();
      }
      return true;
    } catch (err) {
      if (!opts.silent) toast(err.message || '同步失败', true);
      return false;
    } finally {
      state.syncing = false;
    }
  }

  // ---------- Modals ----------
  function openModal({ title, bodyHtml, small = false, onMount }) {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-action="backdrop-close">
        <div class="modal${small ? ' modal-sm' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head">
            <h3 id="modal-title">${esc(title)}</h3>
            <button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭弹窗">${ICONS.close}</button>
          </div>
          <div class="modal-body">${bodyHtml}</div>
        </div>
      </div>`;
    const modalEl = modalRoot.querySelector('.modal');
    onMount?.(modalEl);
    modalEl.querySelector('input:not([type="hidden"]), select, textarea, button')?.focus();
  }

  function closeModal() {
    modalRoot.innerHTML = '';
  }

  function openTaskModal(taskId) {
    if (!state.workspaces.length) {
      toast('请稍候，正在获取你的工作区…', true);
      void loadSync();
      return;
    }
    const editing = taskId ? state.tasks.find((t) => t.id === taskId) : null;
    const defaultWs = activeWorkspace() ? activeWorkspace().id : (state.workspaces.find((w) => w.isPersonal) || state.workspaces[0]).id;
    const current = editing || {
      id: '', title: '', prompt: '', assignee: state.user?.name || '', functionName: '',
      status: 'todo', priority: '中', workspaceId: defaultWs,
    };
    openModal({
      title: editing ? '编辑任务' : '新建任务',
      bodyHtml: `
        <form id="task-form" class="modal-body">
          <div class="field">
            <label for="tf-title">任务名称</label>
            <input id="tf-title" maxlength="300" required value="${esc(current.title)}" placeholder="清晰描述要完成的事项" />
          </div>
          <div class="field">
            <label for="tf-prompt">提示词 / 任务说明</label>
            <textarea id="tf-prompt" placeholder="任务目标、上下文、执行要求或给 AI 的提示词…">${esc(current.prompt)}</textarea>
          </div>
          <div class="field">
            <label for="tf-ws">所属工作区</label>
            <select id="tf-ws">${state.workspaces.map((w) => `<option value="${esc(w.id)}"${w.id === current.workspaceId ? ' selected' : ''}>${esc(w.name)}${w.isPersonal ? '（个人空间）' : '（团队）'}</option>`).join('')}</select>
          </div>
          <div class="field-grid-2">
            <div class="field">
              <label for="tf-assignee">负责人</label>
              <input id="tf-assignee" maxlength="80" value="${esc(current.assignee)}" placeholder="负责人姓名" />
            </div>
            <div class="field">
              <label for="tf-fn">所属功能</label>
              <input id="tf-fn" maxlength="80" value="${esc(current.functionName)}" placeholder="如：客户端、后端、设计" />
            </div>
          </div>
          <div class="field-grid-2">
            <div class="field">
              <label for="tf-status">状态</label>
              <select id="tf-status">${STATUS_ORDER.map((s) => `<option value="${s}"${current.status === s ? ' selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label for="tf-prio">优先级</label>
              <select id="tf-prio">${PRIORITIES.map((p) => `<option value="${p}"${current.priority === p ? ' selected' : ''}>${p}</option>`).join('')}</select>
            </div>
          </div>
          <div class="notice error" id="tf-error" role="alert" hidden></div>
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">取消</button>
            <button type="submit" class="btn btn-primary" id="tf-save">${editing ? '保存修改' : '创建任务'}</button>
          </div>
        </form>`,
      onMount(modalEl) {
        const form = modalEl.querySelector('#task-form');
        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const title = document.getElementById('tf-title').value.trim();
          const errBox = document.getElementById('tf-error');
          if (!title) { errBox.textContent = '请填写任务名称'; errBox.hidden = false; return; }
          const btn = document.getElementById('tf-save');
          btn.disabled = true;
          btn.textContent = '保存中…';
          const payload = {
            id: editing ? editing.id : `t-${crypto.randomUUID()}`,
            title,
            prompt: document.getElementById('tf-prompt').value.trim(),
            assignee: document.getElementById('tf-assignee').value.trim() || state.user?.name || '',
            functionName: document.getElementById('tf-fn').value.trim(),
            status: document.getElementById('tf-status').value,
            priority: document.getElementById('tf-prio').value,
            workspaceId: document.getElementById('tf-ws').value,
            updatedAt: Date.now(),
          };
          try {
            const res = await api('/api/sync', 'POST', { tasks: [payload] });
            if (!res.ok) throw new Error(res.data.error || '保存失败');
            closeModal();
            await loadSync({ silent: true });
            toast(editing ? '任务已更新' : '任务已创建');
          } catch (err) {
            btn.disabled = false;
            btn.textContent = editing ? '保存修改' : '创建任务';
            errBox.textContent = err.message || '保存失败';
            errBox.hidden = false;
          }
        });
      },
    });
  }

  function openDeleteTaskModal(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    openModal({
      title: '删除任务',
      small: true,
      bodyHtml: `
        <p>确定要删除任务「${esc(task.title)}」吗？删除后云端和其他成员将同步移除。</p>
        <div class="modal-foot">
          <button type="button" class="btn btn-secondary" data-action="close-modal">取消</button>
          <button type="button" class="btn btn-danger" id="confirm-del-task">确认删除</button>
        </div>`,
      onMount(modalEl) {
        modalEl.querySelector('#confirm-del-task')?.addEventListener('click', async (e) => {
          e.target.disabled = true;
          try {
            const res = await api('/api/sync', 'POST', { deletedIds: { [task.id]: Date.now() } });
            if (!res.ok) throw new Error(res.data.error || '删除失败');
            closeModal();
            await loadSync({ silent: true });
            toast('任务已删除');
          } catch (err) {
            e.target.disabled = false;
            toast(err.message || '删除失败', true);
          }
        });
      },
    });
  }

  function openWorkspaceModal(mode, wsId) {
    const existing = wsId ? state.workspaces.find((w) => w.id === wsId) : null;
    const isRename = mode === 'rename';
    openModal({
      title: isRename ? '重命名团队工作区' : '新建团队工作区',
      small: true,
      bodyHtml: `
        <form id="ws-form" class="modal-body">
          <div class="field">
            <label for="ws-name">工作区名称</label>
            <input id="ws-name" maxlength="120" required value="${esc(isRename ? existing?.name || '' : '')}" placeholder="例如：客户端研发组、产品设计组" />
            <span class="field-hint">创建后可按邮箱邀请同事加入，团队工作区内的任务对成员共享。</span>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">取消</button>
            <button type="submit" class="btn btn-primary" id="ws-save">${isRename ? '保存' : '创建'}</button>
          </div>
        </form>`,
      onMount(modalEl) {
        modalEl.querySelector('#ws-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = document.getElementById('ws-name').value.trim();
          if (!name) return;
          const btn = document.getElementById('ws-save');
          btn.disabled = true;
          try {
            if (isRename && existing) {
              const res = await api('/api/sync', 'POST', { workspaces: [{ ...existing, name, updatedAt: Date.now() }] });
              if (!res.ok) throw new Error(res.data.error || '重命名失败');
              closeModal();
              await loadSync({ silent: true });
              toast('工作区已重命名');
            } else {
              const res = await api('/api/workspaces', 'POST', { name });
              if (!res.ok || !res.data.workspace) throw new Error(res.data.error || '创建失败');
              state.activeWsId = res.data.workspace.id;
              state.statusFilter = 'all';
              closeModal();
              await loadSync({ silent: true });
              toast(`已创建团队工作区「${name}」`);
            }
          } catch (err) {
            btn.disabled = false;
            toast(err.message || '操作失败', true);
          }
        });
      },
    });
  }

  function openDeleteWorkspaceModal(wsId) {
    const ws = state.workspaces.find((w) => w.id === wsId);
    if (!ws || ws.isPersonal) return;
    openModal({
      title: '删除团队工作区',
      small: true,
      bodyHtml: `
        <p>确定删除团队工作区「${esc(ws.name)}」？其中的共享任务也会从所有成员的工作区中移除（不会删除你的个人空间）。</p>
        <div class="modal-foot">
          <button type="button" class="btn btn-secondary" data-action="close-modal">取消</button>
          <button type="button" class="btn btn-danger" id="confirm-del-ws">删除工作区</button>
        </div>`,
      onMount(modalEl) {
        modalEl.querySelector('#confirm-del-ws')?.addEventListener('click', async (e) => {
          e.target.disabled = true;
          try {
            const res = await api('/api/sync', 'POST', { deletedWorkspaceIds: { [ws.id]: Date.now() } });
            if (!res.ok) throw new Error(res.data.error || '删除失败');
            state.activeWsId = 'all';
            closeModal();
            await loadSync({ silent: true });
            toast('团队工作区已删除');
          } catch (err) {
            e.target.disabled = false;
            toast(err.message || '删除失败', true);
          }
        });
      },
    });
  }

  function openInviteModal(wsId, extraHtml = '') {
    const defaultWs = wsId || activeWorkspace()?.id || state.workspaces[0]?.id || '';
    openModal({
      title: '邀请成员加入工作区',
      small: true,
      bodyHtml: `
        <form id="invite-form" class="modal-body">
          <div class="field">
            <label for="inv-ws">邀请加入的工作区</label>
            <select id="inv-ws">${state.workspaces.map((w) => `<option value="${esc(w.id)}"${w.id === defaultWs ? ' selected' : ''}>${esc(w.name)}${w.isPersonal ? '（个人空间）' : ''}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label for="inv-email">对方邮箱</label>
            <input id="inv-email" type="email" required placeholder="colleague@company.com" />
            <span class="field-hint">已注册用户会立即加入；尚未注册的邮箱也会记录邀请，对方注册后自动加入。</span>
          </div>
          <div id="inv-feedback" hidden></div>
          ${extraHtml}
          <div class="modal-foot">
            <button type="button" class="btn btn-secondary" data-action="close-modal">完成</button>
            <button type="submit" class="btn btn-primary" id="inv-submit">发送邀请</button>
          </div>
        </form>`,
      onMount(modalEl) {
        modalEl.querySelector('#invite-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('inv-submit');
          const wsSel = document.getElementById('inv-ws');
          const emailInput = document.getElementById('inv-email');
          const feedback = document.getElementById('inv-feedback');
          btn.disabled = true;
          try {
            const res = await api('/api/workspaces/invite', 'POST', { workspaceId: wsSel.value, email: emailInput.value.trim() });
            feedback.hidden = false;
            feedback.className = res.ok ? 'notice' : 'notice error';
            feedback.textContent = res.data.message || res.data.error || (res.ok ? '已邀请' : '邀请失败');
            if (res.ok) {
              emailInput.value = '';
              toast(res.data.message || '邀请成功');
              await loadSync({ silent: true });
            }
          } catch (err) {
            feedback.hidden = false;
            feedback.className = 'notice error';
            feedback.textContent = err.message || '邀请失败';
          } finally {
            btn.disabled = false;
          }
        });
      },
    });
  }

  function openMembersModal(wsId) {
    const ws = state.workspaces.find((w) => w.id === wsId);
    if (!ws) return;
    const members = Array.isArray(ws.members) ? ws.members : [];
    openModal({
      title: `成员 · ${ws.name}`,
      bodyHtml: `
        <p>${ws.isPersonal ? '这是你的个人空间，只有你本人可以看到其中的任务。' : `共 ${members.length} 位成员，成员可以查看并更新这个团队工作区里的任务。`}</p>
        <div class="member-list">
          ${members.map((m) => `
            <div class="member-row">
              ${avatarHtml(m.name)}
              <div class="member-row-info">
                <div class="member-row-name">${esc(m.name)}</div>
                <div class="member-row-email">${esc(m.email)}</div>
              </div>
              <span class="${m.id === ws.ownerId ? 'tag-accent' : 'tag-soft'}">${m.id === ws.ownerId ? '创建者' : '成员'}</span>
            </div>`).join('')}
        </div>
        ${ws.invitedCount ? `<p class="field-hint">另有 ${ws.invitedCount} 个邮箱已发出邀请，对方注册后自动加入。</p>` : ''}
        ${!ws.isPersonal ? `<div class="modal-foot"><button type="button" class="btn btn-primary" id="members-invite-btn">${ICONS.mail} 邀请新成员</button></div>` : ''}`,
      onMount(modalEl) {
        modalEl.querySelector('#members-invite-btn')?.addEventListener('click', () => {
          closeModal();
          openInviteModal(ws.id);
        });
      },
    });
  }

  function workspacePackage() {
    return JSON.stringify({ schema: 1, savedAt: Date.now(), workspaces: state.workspaces, tasks: state.tasks });
  }

  async function openGithubWorkspaceModal() {
    let repos = [];
    try {
      const res = await api('/api/github/repos', 'GET');
      if (!res.ok) throw new Error(res.data.error || '无法读取 GitHub 仓库');
      repos = Array.isArray(res.data.repos) ? res.data.repos : [];
    } catch (err) {
      toast(err.message || '无法读取 GitHub 仓库', true);
      return;
    }
    openModal({
      title: 'GitHub 工作区',
      bodyHtml: `
        <p class="modal-note">工作区数据会保存为仓库中的 JSON 文件。每次推送都会生成 GitHub 提交，其他设备可以从同一文件拉取。</p>
        <form id="github-ws-form" class="modal-body">
          <div class="field"><label for="gh-repo">GitHub 仓库</label><select id="gh-repo" required>${repos.map((repo) => `<option value="${esc(repo.fullName)}">${esc(repo.fullName)}${repo.private ? ' · 私有' : ''}</option>`).join('')}</select></div>
          <div class="field"><label for="gh-path">工作区文件路径</label><input id="gh-path" value=".conecode/workspace.json" maxlength="400" required /></div>
          <div class="field"><label for="gh-branch">分支（可选）</label><input id="gh-branch" placeholder="默认分支" maxlength="120" /></div>
          <div id="gh-feedback" hidden></div>
          <div class="modal-foot"><button type="button" class="btn btn-secondary" data-action="close-modal">取消</button><button type="button" class="btn btn-secondary" id="gh-pull">从 GitHub 拉取</button><button type="submit" class="btn btn-primary" id="gh-push">上传并提交</button></div>
        </form>`,
      onMount(modalEl) {
        const form = modalEl.querySelector('#github-ws-form');
        const feedback = modalEl.querySelector('#gh-feedback');
        const payload = () => ({ repo: modalEl.querySelector('#gh-repo').value, path: modalEl.querySelector('#gh-path').value.trim(), branch: modalEl.querySelector('#gh-branch').value.trim() || undefined });
        const showFeedback = (message, error = false) => { feedback.hidden = false; feedback.className = error ? 'notice error' : 'notice'; feedback.textContent = message; };
        modalEl.querySelector('#gh-pull')?.addEventListener('click', async (event) => {
          event.target.disabled = true;
          try {
            const target = payload();
            const query = new URLSearchParams({ repo: target.repo, path: target.path, ...(target.branch ? { branch: target.branch } : {}) });
            const res = await api(`/api/github/workspace?${query.toString()}`, 'GET');
            if (!res.ok) throw new Error(res.data.error || '拉取失败');
            const incoming = JSON.parse(res.data.content || '{}');
            if (!Array.isArray(incoming.tasks) || !Array.isArray(incoming.workspaces)) throw new Error('GitHub 工作区文件格式无效');
            state.tasks = incoming.tasks;
            state.workspaces = incoming.workspaces;
            closeModal();
            renderShell();
            toast('已从 GitHub 拉取工作区');
          } catch (err) { showFeedback(err.message || '拉取失败', true); }
          finally { event.target.disabled = false; }
        });
        form?.addEventListener('submit', async (event) => {
          event.preventDefault();
          const button = modalEl.querySelector('#gh-push');
          button.disabled = true;
          try {
            const target = payload();
            const res = await api('/api/github/workspace', 'POST', { ...target, content: workspacePackage(), message: 'Update ConeCode Teams workspace' });
            if (!res.ok) throw new Error(res.data.error || '上传失败');
            closeModal();
            toast('工作区已上传并提交到 GitHub');
          } catch (err) { showFeedback(err.message || '上传失败', true); }
          finally { button.disabled = false; }
        });
      },
    });
  }

  async function openAdminModal() {
    try {
      const res = await api('/api/admin/models', 'GET');
      if (!res.ok) throw new Error(res.data.error || '无法读取模型配置');
      const models = Array.isArray(res.data.models) ? res.data.models : [];
      openModal({
        title: '团队管理员 · 模型分发',
        bodyHtml: `<p class="modal-note">管理员在这里维护团队可用模型，并把待办和分工提示词分发给成员。</p><div class="admin-model-list">${models.map((model) => `<div class="admin-model-row"><strong>${esc(model.name)}</strong><span>${esc(model.provider)} · ${esc(model.model)}</span><em>${model.enabled ? '已启用' : '已停用'}</em></div>`).join('') || '<div class="field-hint">还没有模型配置。</div>'}</div><form id="admin-model-form" class="modal-body"><div class="field-grid-2"><div class="field"><label for="model-name">显示名称</label><input id="model-name" required /></div><div class="field"><label for="model-provider">Provider</label><input id="model-provider" placeholder="openai" required /></div></div><div class="field"><label for="model-id">模型标识</label><input id="model-id" placeholder="gpt-4.1" required /></div><div class="field"><label for="model-endpoint">Endpoint（可选）</label><input id="model-endpoint" placeholder="https://api.example.com/v1" /></div><div class="modal-foot"><button type="button" class="btn btn-secondary" data-action="close-modal">关闭</button><button type="submit" class="btn btn-primary">保存模型</button></div></form><div class="admin-assignment"><h4>分配待办</h4><div class="field"><label for="assignment-task">待办</label><select id="assignment-task">${state.tasks.map((task) => `<option value="${esc(task.id)}">${esc(task.title)}</option>`).join('')}</select></div><div class="field"><label for="assignment-user">成员</label><select id="assignment-user">${Array.from(new Map(state.workspaces.flatMap((ws) => ws.members || []).map((member) => [member.id, member])).values()).map((member) => `<option value="${esc(member.id)}">${esc(member.name)} · ${esc(member.email)}</option>`).join('')}</select></div><div class="field"><label for="assignment-prompt">分工提示词</label><textarea id="assignment-prompt" placeholder="给成员的执行要求、验收条件和上下文"></textarea></div><button type="button" class="btn btn-secondary" id="assignment-save">保存分配</button></div>`,
        onMount(modalEl) {
          modalEl.querySelector('#admin-model-form')?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const body = { name: modalEl.querySelector('#model-name').value.trim(), provider: modalEl.querySelector('#model-provider').value.trim(), model: modalEl.querySelector('#model-id').value.trim(), endpoint: modalEl.querySelector('#model-endpoint').value.trim() };
            const res = await api('/api/admin/models', 'POST', body);
            if (!res.ok) { toast(res.data.error || '模型保存失败', true); return; }
            closeModal();
            toast('模型配置已保存并分发给团队');
          });
          modalEl.querySelector('#assignment-save')?.addEventListener('click', async (event) => {
            const button = event.target;
            button.disabled = true;
            try {
              const res = await api('/api/admin/tasks/assign', 'POST', { taskId: modalEl.querySelector('#assignment-task').value, assigneeId: modalEl.querySelector('#assignment-user').value, assignmentPrompt: modalEl.querySelector('#assignment-prompt').value.trim() });
              if (!res.ok) throw new Error(res.data.error || '分配失败');
              await loadSync({ silent: true });
              toast('待办和分工提示词已分发');
            } catch (err) { toast(err.message || '分配失败', true); }
            finally { button.disabled = false; }
          });
        },
      });
    } catch (err) { toast(err.message || '管理员配置不可用', true); }
  }

  // ---------- Events ----------
  async function changeTaskStatus(taskId, status) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task || !STATUS_ORDER.includes(status)) return;
    const updated = { ...task, status, updatedAt: Date.now() };
    try {
      const res = await api('/api/sync', 'POST', { tasks: [updated] });
      if (!res.ok) throw new Error(res.data.error || '状态更新失败');
      await loadSync({ silent: true });
      toast(`已标记为「${STATUS_LABEL[status]}」`);
    } catch (err) {
      toast(err.message || '状态更新失败', true);
      renderContent();
    }
  }

  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'backdrop-close') {
      if (e.target === target) closeModal();
      return;
    }
    if (action === 'close-modal') { closeModal(); return; }

    switch (action) {
      case 'auth-mode':
        state.authMode = target.dataset.mode === 'register' ? 'register' : 'login';
        state.authError = '';
        state.authInfo = '';
        renderAuth();
        break;
      case 'github-login':
        window.location.assign('/api/auth/github/start?return_to=/');
        break;
      case 'logout':
        void logout();
        break;
      case 'select-ws':
        state.activeWsId = target.dataset.wsId || 'all';
        state.statusFilter = 'all';
        state.mobileNavOpen = false;
        renderShell();
        break;
      case 'filter-status':
        state.statusFilter = target.dataset.status || 'all';
        renderContent();
        break;
      case 'clear-filter':
        state.statusFilter = 'all';
        state.query = '';
        const si = document.getElementById('task-search');
        if (si) si.value = '';
        renderContent();
        break;
      case 'set-view':
        state.viewMode = target.dataset.view === 'board' ? 'board' : 'list';
        safeSet(LS_VIEW, state.viewMode);
        document.querySelectorAll('[data-action="set-view"]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.viewMode));
        renderContent();
        break;
      case 'toggle-theme':
        state.theme = state.theme === 'dark' ? 'light' : 'dark';
        safeSet(LS_THEME, state.theme);
        applyTheme();
        break;
      case 'open-mobile-nav':
        state.mobileNavOpen = true;
        document.getElementById('sidebar')?.classList.add('open');
        break;
      case 'close-mobile-nav':
        state.mobileNavOpen = false;
        document.getElementById('sidebar')?.classList.remove('open');
        break;
      case 'refresh-sync':
        void loadSync().then((ok) => toast(ok ? '已从云端同步最新工作区与任务' : '同步未完成，请稍后重试', !ok));
        break;
      case 'new-task':
        openTaskModal(null);
        break;
      case 'edit-task':
        openTaskModal(target.dataset.taskId);
        break;
      case 'delete-task':
        openDeleteTaskModal(target.dataset.taskId);
        break;
      case 'new-ws':
        openWorkspaceModal('create');
        break;
      case 'rename-ws':
        openWorkspaceModal('rename', target.dataset.wsId);
        break;
      case 'delete-ws':
        openDeleteWorkspaceModal(target.dataset.wsId);
        break;
      case 'invite-open':
        openInviteModal(target.dataset.wsId);
        break;
      case 'open-members':
        openMembersModal(target.dataset.wsId);
        break;
      case 'github-workspace':
        void openGithubWorkspaceModal();
        break;
      case 'admin-models':
        void openAdminModal();
        break;
      default:
        break;
    }
  });

  document.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-status-task]');
    if (!sel) return;
    void changeTaskStatus(sel.dataset.statusTask, sel.value);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (modalRoot.children.length) closeModal();
      else if (state.mobileNavOpen) {
        state.mobileNavOpen = false;
        document.getElementById('sidebar')?.classList.remove('open');
      }
    }
  });

  // Auto-refresh every 12s when tab is visible and no modal open, plus on visibility restore.
  window.setInterval(() => {
    if (state.token && document.visibilityState === 'visible' && !modalRoot.children.length) {
      void loadSync({ silent: true });
    }
  }, 12_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.token) void loadSync({ silent: true });
  });

  async function init() {
    applyTheme();
    loadSavedSession();
    // Public health check keeps login hero status honest.
    try {
      const h = await fetch('/api/health', { headers: { Accept: 'application/json' } });
      state.serviceOnline = h.ok;
    } catch { state.serviceOnline = false; }

    const githubResult = new URLSearchParams(window.location.search).get('github');
    if (githubResult === 'error') state.authError = 'GitHub 登录失败或被取消，请重试';

    // GitHub OAuth returns an HttpOnly session cookie. Resolve that cookie
    // before asking the user to type an email and password.
    if (!state.token) {
      try {
        const me = await api('/api/auth/me', 'GET');
        if (me.ok && me.data?.user) {
          state.user = me.data.user;
          state.authInfo = githubResult === 'connected' ? 'GitHub 登录成功' : '';
          renderShell();
          await loadSync({ silent: true });
          return;
        }
      } catch {}
    }

    if (!state.token) {
      renderAuth();
      return;
    }

    // Every open: verify saved token via /api/auth/me then pull this user's workspaces.
    try {
      const me = await api('/api/auth/me', 'GET');
      if (!me.ok) {
        saveSession('', null);
        renderAuth();
        return;
      }
      state.user = me.data.user || state.user;
      renderShell();
      const ok = await loadSync({ silent: true });
      if (!ok) toast('云端拉取暂未成功，可点击「立即同步」重试', true);
    } catch (err) {
      if (state.token) {
        renderShell();
        toast(err.message || '网络暂时不可用', true);
      }
    }
  }

  void init();
})();
