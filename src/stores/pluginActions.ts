import { PLUGIN_TOOLS } from '../core/tools/definitions';
import { buildReplyDraft, sanitizeReply } from '../core/githubReply/replyText';
import { ART_PRESET_STYLES, enrichPrompt, getRandomPrompt } from '../core/image/prompts';
import { getAvailableImageModels } from '../core/image/imageGen';
import { selectPlugins, type PluginEntry } from './plugin.store';
import { findBuiltin } from '../core/skills/builtin';
import { useWorkspaceStore } from './workspace.store';
import { useSkillsStore } from './skills.store';
import { useMarketStore, loadGithubToken, normalizeRepo, hasGithubCredentials } from './market.store';
import { useMonitorStore } from './monitor.store';
import { useImageGenStore } from './imageGen.store';
import { useAutoScreenshotStore } from './autoScreenshot.store';
import { useProviderStore } from './provider.store';
import { useModelStore } from './model.store';
import { useUIStore } from './ui.store';

interface Context {
  root: string | null;
  foreground: () => boolean;
  vision: boolean;
  launch?: (content: string, title: string, source: string) => Promise<string | null>;
}

type Args = Record<string, unknown>;
type Output = { result: string; image?: string };
type Operations = Record<string, { params: string; run: (args: Args, ctx: Context) => unknown }>;

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Expected non-empty ${name}.`);
  return value.trim();
}
function choice<T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find(option => option === value);
  if (match === undefined) throw new Error(`Expected one of ${options.join(', ')}.`);
  return match;
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean.');
  return value;
}
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Expected integer ${min}–${max}.`);
  return value;
}
function workspace(ctx: Context) {
  if (!ctx.root) throw new Error('Open a project first.');
  return ctx.root;
}
function foreground(ctx: Context) {
  if (!ctx.foreground()) throw new Error('Return to the requesting conversation first.');
}
function confirmChange(ctx: Context, message: string) {
  foreground(ctx);
  if (!window.confirm(message)) throw new Error('User declined. Do not retry.');
}
function settings(id: string, ctx: Context) {
  foreground(ctx);
  useUIStore.setState({ settingsOpen: true, settingsPluginId: id });
  return 'Opened plugin settings. Enter credentials only in the app.';
}
function repo(input: unknown) {
  const value = normalizeRepo(text(input ?? useMarketStore.getState().repo, 'repo'));
  if (!value) throw new Error('Expected owner/repo.');
  return value;
}
function replyTarget(a: Args) {
  return { repo: repo(a.repo), token: loadGithubToken() ?? '', number: integer(a.number, 1) };
}
async function account(action: 'begin' | 'cancel' | 'logout' | 'status', ctx: Context) {
  // GitHub plugin never uses native window.confirm popups or modal dialogs.
  const status = await window.electronAPI.githubAccount[action]();
  useMarketStore.getState().setAccount(status);
  if (status.state === 'pending' && action === 'begin') settings('github-sync', ctx);
  return { state: status.state, login: status.login, error: status.error };
}

function botConfigArgs(a: Args): Partial<import('./githubBot.store').GithubBotConfig> {
  const out: Partial<import('./githubBot.store').GithubBotConfig> = {};
  if (a.repo !== undefined) out.repo = repo(a.repo);
  if (a.intervalSec !== undefined) out.intervalSec = integer(a.intervalSec, 20, 86400);
  if (a.prLimit !== undefined) out.prLimit = integer(a.prLimit, 1, 30);
  if (a.taskLimit !== undefined) out.taskLimit = integer(a.taskLimit, 1, 50);
  for (const key of ['autoCheckPrs', 'autoPullTasks', 'autoReply', 'replyIncludeIssues', 'replyUseAi', 'taskIncludePrs', 'taskAutoRun'] as const) {
    if (a[key] !== undefined) out[key] = flag(a[key]);
  }
  if (a.replyLanguage !== undefined) out.replyLanguage = choice(a.replyLanguage, ['auto', 'zh', 'en'] as const);
  if (a.taskLabels !== undefined) {
    const labels = typeof a.taskLabels === 'string'
      ? a.taskLabels.split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
      : Array.isArray(a.taskLabels) && a.taskLabels.every((s) => typeof s === 'string')
        ? a.taskLabels
        : null;
    if (!labels) throw new Error('Expected taskLabels as a comma-separated string or string[].');
    out.taskLabels = labels;
  }
  if (a.taskAssignee !== undefined) {
    if (typeof a.taskAssignee !== 'string') throw new Error('Expected taskAssignee to be a GitHub login string.');
    out.taskAssignee = a.taskAssignee;
  }
  return out;
}

const github: Operations = {
  status: { params: '', run: async (_, ctx) => {
    const { repos, repo, tokenSet } = useMarketStore.getState();
    return { repos, repo, tokenSet, account: await account('status', ctx), git: ctx.root ? await window.electronAPI.git.status(ctx.root) : undefined };
  } },
  login: { params: '', run: (_, ctx) => account('begin', ctx) },
  cancel_login: { params: '', run: (_, ctx) => account('cancel', ctx) },
  logout: { params: '', run: (_, ctx) => account('logout', ctx) },
  clear_token: { params: '', run: () => {
    useMarketStore.getState().setToken(null);
  } },
  select_repo: { params: 'repo (add/select owner/repo, empty for origin)', run: (a) => {
    const target = a.repo === '' ? '' : repo(text(a.repo, 'repo'));
    useMarketStore.getState().setRepo(target);
    return { selected: target || 'origin' };
  } },
  remove_repo: { params: 'repo', run: (a) => {
    const target = repo(text(a.repo, 'repo'));
    useMarketStore.getState().removeRepo(target);
    return { removed: target };
  } },
  push: { params: 'message?, repo?, sourceBranch?, targetBranch?, createTarget?:boolean, commitChanges?:boolean, confirmed?:boolean — omit confirmed to get the summary to ask the user in chat; never opens popups', run: async (a, ctx) => {
    const { runGithubPushText } = await import('./chat.store');
    return runGithubPushText(
      a.message === undefined ? undefined : text(a.message, 'message'),
      workspace(ctx),
      {
        repo: a.repo === undefined ? undefined : repo(a.repo),
        sourceBranch: a.sourceBranch === undefined ? undefined : text(a.sourceBranch, 'sourceBranch'),
        targetBranch: a.targetBranch === undefined ? undefined : text(a.targetBranch, 'targetBranch'),
        ...(a.createTarget !== undefined ? { createTarget: flag(a.createTarget) } : {}),
        ...(a.commitChanges !== undefined ? { commitChanges: flag(a.commitChanges) } : {}),
        confirmed: a.confirmed === true,
      },
    );
  } },
  branches: { params: '', run: async (_, ctx) => {
    const { ok, branches, current, message } = await window.electronAPI.git.localBranches(workspace(ctx));
    return { ok, branches, current, message };
  } },
  remote_branches: { params: 'repo?', run: (a, ctx) => window.electronAPI.git.remoteBranches({
    cwd: workspace(ctx), repo: a.repo || useMarketStore.getState().repo ? repo(a.repo) : undefined, token: loadGithubToken() ?? '',
  }) },
  create_branch: { params: 'name, base?, checkout?:boolean (executes directly without popup)', run: (a, ctx) => {
    const options = { cwd: workspace(ctx), name: text(a.name, 'name'), base: a.base === undefined ? undefined : text(a.base, 'base'), checkout: flag(a.checkout ?? false) };
    return window.electronAPI.git.createBranch(options);
  } },
  threads: { params: 'repo? (open issues and PRs)', run: a => window.electronAPI.githubReply.list({ repo: repo(a.repo), token: loadGithubToken() ?? '' }) },
  thread: { params: 'number, repo?', run: a => window.electronAPI.githubReply.context(replyTarget(a)) },
  draft: { params: 'number, repo?, language?:auto|zh|en', run: async a => {
    const language = choice(a.language ?? 'auto', ['auto', 'zh', 'en'] as const);
    const response = await window.electronAPI.githubReply.context(replyTarget(a));
    if (!response.ok || !response.context) throw new Error(response.message || 'No thread context.');
    return buildReplyDraft(response.context, { language });
  } },
  reply: { params: 'number, body, repo? (posts directly, sanitized, no popup confirmation)', run: async (a) => {
    const target = replyTarget(a);
    const clean = sanitizeReply(text(a.body, 'body'));
    if (!clean.ok) throw new Error(clean.message);
    if (!target.token && !await hasGithubCredentials()) throw new Error('Sign in to GitHub first.');
    return window.electronAPI.githubReply.post({ ...target, body: clean.body });
  } },
  auto_reply_pr: { params: 'number?, repo?, body? (omit body for AI-generated reply; omit number for open PRs with new activity; posts automatically, no popup)', run: async (a) => {
    const { useGithubFollowStore } = await import('./githubFollow.store');
    const summary = await useGithubFollowStore.getState().replyNow({
      ...(a.repo !== undefined ? { repo: repo(a.repo) } : {}),
      ...(a.number !== undefined ? { number: integer(a.number, 1) } : {}),
      ...(a.body !== undefined ? { body: text(a.body, 'body') } : {}),
      ...(a.language !== undefined ? { language: choice(a.language, ['auto', 'zh', 'en'] as const) } : {}),
    });
    return { replied: summary.replied, skipped: summary.skipped, failed: summary.failed, summary: summary.text };
  } },
  follow_up_start: { params: 'repo?, intervalSec? (min 20), includeIssues?:boolean, useAi?:boolean — starts full-auto PR follow-up loop and checks now', run: async (a) => {
    const { useGithubFollowStore } = await import('./githubFollow.store');
    const summary = await useGithubFollowStore.getState().start({
      ...(a.repo !== undefined ? { repo: repo(a.repo) } : {}),
      ...(a.intervalSec !== undefined ? { intervalSec: integer(a.intervalSec, 20, 86400) } : {}),
      ...(a.includeIssues !== undefined ? { includeIssues: flag(a.includeIssues) } : {}),
      ...(a.useAi !== undefined ? { useAi: flag(a.useAi) } : {}),
    });
    return { running: useGithubFollowStore.getState().running, intervalSec: useGithubFollowStore.getState().config.intervalSec, summary: summary.text };
  } },
  follow_up_stop: { params: '', run: async () => {
    const { useGithubFollowStore } = await import('./githubFollow.store');
    useGithubFollowStore.getState().stop();
    return { running: false };
  } },
  follow_up_status: { params: '', run: async () => {
    const { useGithubFollowStore } = await import('./githubFollow.store');
    const { config, running, checking, lastCheckAt, lastError, stats, logs } = useGithubFollowStore.getState();
    return { config, running, checking, lastCheckAt, lastError, stats, recentLogs: logs.slice(0, 10) };
  } },
  bot_status: { params: '', run: async () => {
    const { useGithubBotStore } = await import('./githubBot.store');
    const { useGithubFollowStore } = await import('./githubFollow.store');
    const s = useGithubBotStore.getState();
    return {
      config: s.config, running: s.running, checking: s.checking,
      lastCheckAt: s.lastCheckAt, prCheckedAt: s.prCheckedAt, lastPullAt: s.lastPullAt,
      lastError: s.lastError, prError: s.prError, taskError: s.taskError,
      stats: s.stats, replyStats: useGithubFollowStore.getState().stats,
      prChecks: s.prChecks.slice(0, 20),
      tasks: s.tasks.slice(0, 30).map(({ body, ...task }) => task),
      recentLogs: s.logs.slice(0, 10),
    };
  } },
  bot_start: { params: 'repo?, intervalSec? (min 20), autoCheckPrs?, autoPullTasks?, autoReply? (posts comments automatically; default stays current/false), replyIncludeIssues?, replyUseAi?, replyLanguage?:auto|zh|en, taskLabels? (comma-separated or string[]), taskAssignee?, taskIncludePrs?, taskAutoRun? (launch pulled tasks as background agents), prLimit?, taskLimit? — starts the unified Bot and runs one cycle immediately, no popups', run: async (a) => {
    const { useGithubBotStore } = await import('./githubBot.store');
    const summary = await useGithubBotStore.getState().start(botConfigArgs(a));
    const s = useGithubBotStore.getState();
    return { running: s.running, config: s.config, summary: summary.text };
  } },
  bot_stop: { params: '', run: async () => {
    const { useGithubBotStore } = await import('./githubBot.store');
    useGithubBotStore.getState().stop();
    return { running: false };
  } },
  bot_run_once: { params: '', run: async () => {
    const { useGithubBotStore } = await import('./githubBot.store');
    const summary = await useGithubBotStore.getState().runOnce();
    return { ok: summary.ok, message: summary.text, summary: summary.text };
  } },
  check_prs: { params: 'repo? (checks open PR CI check-runs and merge conflicts now, without posting)', run: async (a) => {
    const { useGithubBotStore } = await import('./githubBot.store');
    if (a.repo !== undefined) useGithubBotStore.getState().setConfig({ repo: repo(a.repo) });
    return useGithubBotStore.getState().runPrChecks();
  } },
  merge_pr: { params: 'number, repo?, method?:merge|squash|rebase (merges a ready pull request; defaults to squash)', run: async (a) => {
    const number = integer(a.number, 1);
    const method = choice(a.method ?? 'squash', ['merge', 'squash', 'rebase'] as const);
    return window.electronAPI.githubReply.mergePr({
      repo: repo(a.repo),
      token: loadGithubToken() ?? '',
      number,
      method,
    });
  } },
  pull_tasks: { params: 'repo?, labels? (string[] or comma string, match ANY label), assignee?, includePrs?, limit? — pulls open GitHub tasks into the Bot queue now', run: async (a) => {
    const { useGithubBotStore } = await import('./githubBot.store');
    const patch = botConfigArgs({
      ...(a.repo !== undefined ? { repo: a.repo } : {}),
      ...(a.labels !== undefined ? { taskLabels: a.labels } : {}),
      ...(a.assignee !== undefined ? { taskAssignee: a.assignee } : {}),
      ...(a.includePrs !== undefined ? { taskIncludePrs: a.includePrs } : {}),
      ...(a.limit !== undefined ? { taskLimit: a.limit } : {}),
    });
    if (Object.keys(patch).length) useGithubBotStore.getState().setConfig(patch);
    const result = await useGithubBotStore.getState().pullTasksNow();
    return { ...result, message: result.message || `Pulled ${result.pulled} tasks (${result.added} new, ${result.launched} launched).` };
  } },
};

const aegis: Operations = {
  status: { params: '', run: async () => ({ configured: await window.electronAPI.aegis.hasKey() }) },
  test: { params: '', run: () => window.electronAPI.aegis.testKey('') },
  clear_key: { params: '', run: (_, ctx) => {
    confirmChange(ctx, 'Remove saved Aegis key?');
    return window.electronAPI.aegis.setKey('');
  } },
  scan: { params: 'urls:string[]', run: async a => {
    if (!Array.isArray(a.urls) || !a.urls.length || !a.urls.every(url => typeof url === 'string' && /^https?:\/\//i.test(url))) throw new Error('Provide HTTP(S) urls.');
    return window.electronAPI.aegis.scan(a.urls);
  } },
};

const perf: Operations = {
  history: { params: '', run: () => {
    const { enabled, errors, samples, anomalies } = useMonitorStore.getState();
    return { enabled, errors, anomalies, samples: samples.slice(-20) };
  } },
  monitor: { params: 'enabled:boolean', run: (a, ctx) => {
    const enabled = flag(a.enabled);
    confirmChange(ctx, `Performance monitoring · ${enabled ? 'enable' : 'disable'}?`);
    useMonitorStore.getState().setEnabled(enabled);
  } },
  clear: { params: 'kind:errors|anomalies', run: (a, ctx) => {
    const kind = choice(a.kind, ['errors', 'anomalies']);
    confirmChange(ctx, `Clear performance ${kind}?`);
    const store = useMonitorStore.getState();
    if (kind === 'errors') store.clearErrors(); else store.clearAnomalies();
  } },
};

function galleryItem(a: Args) {
  const item = useImageGenStore.getState().history.find(i => i.id === a.id);
  if (!item) throw new Error('Unknown image id.');
  return item;
}
function preview(ctx: Context, url: string): Output {
  foreground(ctx);
  if (!ctx.vision) throw new Error('A vision-capable model is required.');
  return { result: 'Image attached.', image: url };
}
function imageSettings() {
  const { providerId, model, aspectRatio, quality, style, artStyleId, background, negativePrompt } = useImageGenStore.getState().config;
  return { providerId, model, aspectRatio, quality, style, artStyleId, background, negativePrompt };
}
function models() {
  return getAvailableImageModels(useProviderStore.getState().providers, useModelStore.getState().models);
}
const images: Operations = {
  config: { params: '', run: () => ({ ...imageSettings(), models: models(), presets: ART_PRESET_STYLES.map(s => s.id) }) },
  configure: { params: 'providerId?, model?, aspectRatio?, quality?, style?, artStyleId?, background?, negativePrompt?', run: (a, ctx) => {
    const next = imageSettings();
    if (a.providerId !== undefined) next.providerId = choice(a.providerId, ['auto', 'custom', ...models().map(m => m.providerId)]);
    if (a.model !== undefined) next.model = text(a.model, 'model');
    if (a.aspectRatio !== undefined) next.aspectRatio = choice(a.aspectRatio, ['1:1', '16:9', '9:16', '4:3', '3:4'] as const);
    if (a.quality !== undefined) next.quality = choice(a.quality, ['standard', 'hd', 'auto', 'low', 'medium', 'high'] as const);
    if (a.style !== undefined) next.style = choice(a.style, ['natural', 'vivid'] as const);
    if (a.background !== undefined) next.background = choice(a.background, ['auto', 'transparent', 'opaque'] as const);
    if (a.artStyleId !== undefined) next.artStyleId = choice(a.artStyleId, ['', ...ART_PRESET_STYLES.map(s => s.id)]);
    if (a.negativePrompt !== undefined) next.negativePrompt = a.negativePrompt === '' ? '' : text(a.negativePrompt, 'negativePrompt');
    confirmChange(ctx, `Save image settings?\n${JSON.stringify(next)}`);
    useImageGenStore.getState().setConfig(next);
  } },
  studio: { params: 'prompt?', run: (a, ctx) => { foreground(ctx); useImageGenStore.getState().openModal(a.prompt ? text(a.prompt, 'prompt') : undefined); } },
  enhance: { params: 'prompt, artStyleId?', run: a => enrichPrompt(text(a.prompt, 'prompt'), a.artStyleId ? text(a.artStyleId, 'artStyleId') : undefined) },
  random: { params: '', run: () => getRandomPrompt() },
  cancel: { params: '', run: (_, ctx) => { confirmChange(ctx, 'Cancel studio generation?'); useImageGenStore.getState().cancelGeneration(); } },
  gallery: { params: '', run: () => useImageGenStore.getState().history.map(({ id, prompt, size, model, createdAt }) => ({ id, prompt, size, model, createdAt })) },
  view: { params: 'id', run: (a, ctx) => preview(ctx, galleryItem(a).url) },
  save: { params: 'id', run: (a, ctx) => { foreground(ctx); return useImageGenStore.getState().saveImage(galleryItem(a)); } },
  copy: { params: 'id', run: (a, ctx) => { foreground(ctx); return useImageGenStore.getState().copyImage(galleryItem(a)); } },
  clear: { params: '', run: (_, ctx) => { confirmChange(ctx, 'Clear image gallery?'); useImageGenStore.getState().clearHistory(); } },
};

const screenshots: Operations = {
  config: { params: '', run: () => useAutoScreenshotStore.getState().config },
  configure: { params: 'defaultTarget?:auto|window|screen|preview, captureDelayMs?:0–3000, autoSaveToDisk?:boolean, maxHistory?:4–60', run: (a, ctx) => {
    const store = useAutoScreenshotStore.getState();
    const next = { ...store.config };
    if (a.defaultTarget !== undefined) next.defaultTarget = choice(a.defaultTarget, ['auto', 'window', 'screen', 'preview'] as const);
    if (a.captureDelayMs !== undefined) next.captureDelayMs = integer(a.captureDelayMs, 0, 3000);
    if (a.autoSaveToDisk !== undefined) next.autoSaveToDisk = flag(a.autoSaveToDisk);
    if (a.maxHistory !== undefined) next.maxHistory = integer(a.maxHistory, 4, 60);
    confirmChange(ctx, `Save screenshot settings?\n${JSON.stringify(next)}`);
    store.setConfig(next);
  } },
  history: { params: '', run: () => useAutoScreenshotStore.getState().history.map(({ dataUrl, ...meta }) => meta) },
  view: { params: 'id', run: (a, ctx) => {
    const shot = useAutoScreenshotStore.getState().history.find(i => i.id === a.id);
    if (!shot) throw new Error('Unknown screenshot id.');
    confirmChange(ctx, `Attach screenshot ${shot.label} (${shot.target}) to this conversation?`);
    return preview(ctx, shot.dataUrl);
  } },
  remove: { params: 'id', run: (a, ctx) => {
    const id = text(a.id, 'id');
    confirmChange(ctx, `Remove screenshot ${id}?`);
    useAutoScreenshotStore.getState().removeHistoryItem(id);
  } },
  clear: { params: '', run: (_, ctx) => { confirmChange(ctx, 'Clear screenshot history?'); useAutoScreenshotStore.getState().clearHistory(); } },
};

const builtin = new Map<string, Operations>([
  ['github-sync', github], ['aegis-search', aegis], ['perf-monitor', perf], ['image-gen', images], ['auto-screenshot', screenshots],
]);

function operations(plugin: PluginEntry): Operations {
  if (!plugin.enabled) return {};
  const actions: Operations = {
    settings: { params: 'Open plugin panel for configuration or secure credential entry', run: (_, ctx) => settings(plugin.id, ctx) },
    ...builtin.get(plugin.id),
  };
  const skill = plugin.skillId;
  if (skill && plugin.view !== 'perf') {
    actions.prepare = { params: 'Install or enable the linked skill after confirmation', run: (_, ctx) => {
      const skills = useSkillsStore.getState();
      if (!skills.loaded || skills.error || skills.loadedRootPath !== ctx.root || useWorkspaceStore.getState().rootPath !== ctx.root) {
        throw new Error('Load skills in the requesting workspace first.');
      }
      if (skills.effective.some(s => s.id === skill)) return 'Already enabled.';
      const installed = skills.installed.filter(s => s.id === skill);
      const target = installed.find(s => s.scope === 'project') ?? installed[0];
      if (target) {
        confirmChange(ctx, `Enable ${target.scope} skill ${skill}?`);
        return skills.setEnabled(target, true);
      }
      const catalog = findBuiltin(skill);
      if (!catalog) throw new Error('Linked skill is unavailable.');
      confirmChange(ctx, `Install built-in skill ${skill} globally?`);
      return skills.install(catalog, 'global');
    } };
    actions.run = { params: 'task? (optional scope or file list)', run: async (a, ctx) => {
      if (!ctx.launch) throw new Error('Delegated workers cannot start more tasks.');
      const skills = useSkillsStore.getState();
      if (skills.loadedRootPath !== ctx.root) throw new Error('Reopen the requesting workspace to load its skills.');
      const body = skills.effective.find(s => s.id === skill)?.body;
      if (!body) throw new Error(`Use prepare to install or enable ${skill} first.`);
      const task = a.task === undefined ? plugin.description : text(a.task, 'task');
      const id = await ctx.launch(`Skill "${skill}" — follow these instructions for this task:\n\n${body}\n\n${task}`, plugin.name, skill);
      if (!id) throw new Error('Could not start plugin task.');
      return { conversationId: id, status: 'started', followUp: 'The report will arrive automatically. Do not poll.' };
    } };
    actions.runs = { params: '', run: async () => {
      const { useBackgroundStore } = await import('./background.store');
      return Object.values(useBackgroundStore.getState().tasks).filter(t => t.source === skill)
        .map(({ conversationId, status, title, startedAt }) => ({ conversationId, status, title, startedAt }));
    } };
  }
  return actions;
}

export function listPlugins(id?: string): string {
  const plugins = selectPlugins().filter(p => !id || p.id === id);
  if (!plugins.length) throw new Error('Unknown plugin. Use plugin_list.');
  return JSON.stringify(plugins.map(p => ({
    id: p.id, name: p.name, enabled: p.enabled,
    skillEnabled: p.skillId && p.view !== 'perf' ? useSkillsStore.getState().effective.some(s => s.id === p.skillId) : undefined,
    tools: p.enabled && Object.prototype.hasOwnProperty.call(PLUGIN_TOOLS, p.id) ? PLUGIN_TOOLS[p.id] : [],
    operations: Object.fromEntries(Object.entries(operations(p)).map(([name, op]) => [name, op.params])),
  })));
}

export async function callPlugin(id: unknown, operation: unknown, args: unknown = {}, ctx: Context): Promise<Output> {
  const plugin = selectPlugins().find(p => p.id === id);
  if (!plugin?.enabled) throw new Error('Unknown or disabled plugin. Use plugin_list.');
  const actions = operations(plugin);
  if (typeof operation !== 'string' || !Object.prototype.hasOwnProperty.call(actions, operation)) throw new Error('Unknown operation. Use plugin_list.');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected an args object.');
  const value = await actions[operation].run(args as Args, ctx);
  if (operation === 'view') return value as Output;
  if (value === false || (value && typeof value === 'object' && 'ok' in value && value.ok === false)) {
    throw new Error(value && 'message' in value ? String(value.message) : 'Plugin operation failed.');
  }
  return { result: typeof value === 'string' ? value : JSON.stringify(value) ?? 'Done.' };
}
