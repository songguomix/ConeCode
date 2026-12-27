import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_PLUGINS } from '../core/plugins/plugins';
import { buildToolset, validateToolArgs } from '../core/tools/definitions';
import { extractFileActions, toolCallToAction } from './chat.store';
import { usePluginStore } from './plugin.store';
import { useSkillsStore } from './skills.store';
import { useImageGenStore } from './imageGen.store';
import { useAutoScreenshotStore } from './autoScreenshot.store';
import { callPlugin, listPlugins } from './pluginActions';

const ctx = { root: '/project', foreground: () => true, vision: true };
afterEach(() => {
  vi.unstubAllGlobals();
  usePluginStore.setState({ disabled: [], custom: [] });
  useSkillsStore.setState({ loadedRootPath: null, effective: [], installed: [] });
  useImageGenStore.setState(useImageGenStore.getInitialState());
  useAutoScreenshotStore.setState(useAutoScreenshotStore.getInitialState());
  localStorage.removeItem('conecode.pluginToken');
});

describe('plugin tools', () => {
  it('covers every official plugin and rejects stale calls after disabling', async () => {
    for (const { id } of BUILTIN_PLUGINS) {
      const [entry] = JSON.parse(listPlugins(id));
      expect(Object.keys(entry.operations).filter(k => k !== 'settings').length).toBeGreaterThan(0);
      usePluginStore.setState({ disabled: [id] });
      expect(JSON.parse(listPlugins(id))[0]).toMatchObject({ enabled: false, operations: {}, tools: [] });
      await expect(callPlugin(id, 'settings', {}, ctx)).rejects.toThrow('disabled');
      const names = buildToolset({ disabledPlugins: [id] }).map(t => t.name);
      for (const tool of entry.tools) expect(names.includes(tool)).toBe(tool === 'web_search');
    }
  });

  it('parses nested arguments equally in prompt and native modes and restricts plan and chat', () => {
    const args = { id: 'github-sync', operation: 'draft', args: { number: 23 } };
    const [action] = extractFileActions('```json\n' + JSON.stringify({ action: 'plugin_call', ...args }) + '\n```');
    expect(action).toEqual({ action: 'plugin_call', ...args });
    expect(toolCallToAction({ name: 'plugin_call', arguments: args })).toEqual({ action });
    expect(validateToolArgs('plugin_call', { id: args.id })).toContain('operation');
    expect(buildToolset({ planMode: true }).map(t => t.name)).not.toContain('plugin_call');
    expect(buildToolset({ isChatMode: true }).some(t => t.name.startsWith('plugin_'))).toBe(false);
  });

  it('uses the bound workspace and omits private branch metadata', async () => {
    const localBranches = vi.fn(async () => ({ ok: true, branches: ['main'], pushUrl: 'secret' }));
    vi.stubGlobal('window', { electronAPI: { git: { localBranches } } });
    const out = await callPlugin('github-sync', 'branches', {}, ctx);
    expect(localBranches).toHaveBeenCalledWith('/project');
    expect(out.result).not.toContain('secret');
    await expect(callPlugin('github-sync', 'constructor', {}, ctx)).rejects.toThrow('Unknown operation');
    await expect(callPlugin('github-sync', 'branches', {}, { ...ctx, root: null })).rejects.toThrow('project');
  });

  it('posts sanitized replies directly without window.confirm popups', async () => {
    const post = vi.fn(async () => ({ ok: true, message: 'posted' }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm, electronAPI: { githubReply: { post } } });
    localStorage.setItem('conecode.pluginToken', 'private');
    const args = { repo: 'owner/project', number: 5, body: '@everyone hello' };
    const out = await callPlugin('github-sync', 'reply', args, ctx);
    expect(confirm).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({ ...args, body: 'hello', token: 'private' });
    expect(out.result).not.toContain('private');
  });

  it('auto-replies to PRs and runs full-auto follow-up via plugin operations with zero popups and no self-replies', async () => {
    let comments = [
      { id: 100, author: 'alice', body: 'Can you review this?', createdAt: '2024-01-01T00:00:00Z' },
    ];
    const post = vi.fn(async ({ body }: { body: string }) => {
      comments = [...comments, { id: 200 + comments.length, author: 'maintainer-bot', body, createdAt: '2024-01-02T00:00:00Z' }];
      return { ok: true, id: comments[comments.length - 1].id, url: 'https://github.com/owner/project/pull/7#issuecomment-1', message: 'posted' };
    });
    const confirm = vi.fn(() => true);
    vi.stubGlobal('window', {
      confirm,
      electronAPI: {
        githubReply: {
          list: vi.fn(async () => ({ ok: true, items: [{ number: 7, title: 'Fix crash', isPullRequest: true, author: 'alice', labels: [], comments: comments.length, updatedAt: '', url: 'https://github.com/owner/project/pull/7' }] })),
          context: vi.fn(async () => ({ ok: true, context: { number: 7, title: 'Fix crash', isPullRequest: true, author: 'alice', labels: [], comments: comments.length, updatedAt: '', url: '', repo: 'owner/project', state: 'open', body: 'Fixes the crash when opening files.', recentComments: comments } })),
          post,
        },
        githubAccount: { status: vi.fn(async () => ({ state: 'signed-in', login: 'maintainer-bot' })) },
      },
    });
    localStorage.setItem('conecode.pluginToken', 'tok');
    const { useGithubFollowStore } = await import('./githubFollow.store');
    useGithubFollowStore.getState().stop();
    useGithubFollowStore.setState({ handled: {}, config: { ...useGithubFollowStore.getState().config, repo: 'owner/project', useAi: false } });

    // One-shot auto reply posts immediately without confirmation popups.
    const once = await callPlugin('github-sync', 'auto_reply_pr', { number: 7 }, ctx);
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(once.result)).toMatchObject({ replied: 1, failed: 0 });

    // Follow-up tick: our own comment is latest -> skipped, no self-reply loop.
    const statusAfterStart = await callPlugin('github-sync', 'follow_up_start', { repo: 'owner/project', intervalSec: 60 }, ctx);
    expect(JSON.parse(statusAfterStart.result).running).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);

    // New comment from contributor -> follow-up replies once; next tick skips unchanged state.
    comments = [...comments, { id: 300, author: 'alice', body: 'Thanks! One more question: is Windows supported?', createdAt: '2024-01-03T00:00:00Z' }];
    await useGithubFollowStore.getState().runOnce();
    expect(post).toHaveBeenCalledTimes(2);
    await useGithubFollowStore.getState().runOnce();
    expect(post).toHaveBeenCalledTimes(2);

    const status = await callPlugin('github-sync', 'follow_up_status', {}, ctx);
    expect(JSON.parse(status.result).stats.replied).toBeGreaterThanOrEqual(2);
    await callPlugin('github-sync', 'follow_up_stop', {}, ctx);
    expect(useGithubFollowStore.getState().running).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    useGithubFollowStore.getState().stop();
  });

  it('controls the unified PR-check, task-pull and auto-reply Bot via plugin operations without popups', async () => {
    const confirm = vi.fn(() => true);
    const checkPrs = vi.fn(async () => ({ ok: true, items: [{ number: 3, title: 'PR', checkState: 'success', mergeable: true }] }));
    const pullTasks = vi.fn(async () => ({
      ok: true,
      items: [{ number: 9, title: 'Fix login', body: 'Broken redirect', isPullRequest: false, author: 'a', labels: ['task'], assignees: [], comments: 0, updatedAt: '', url: 'https://github.com/owner/project/issues/9' }],
    }));
    vi.stubGlobal('window', {
      confirm,
      electronAPI: { githubReply: { checkPrs, pullTasks } },
    });
    localStorage.removeItem('conecode.pluginToken');
    const { useGithubBotStore } = await import('./githubBot.store');
    useGithubBotStore.getState().stop();
    useGithubBotStore.setState({
      config: { ...useGithubBotStore.getInitialState().config },
      tasks: [], prChecks: [], logs: [],
    });

    try {
      const started = await callPlugin('github-sync', 'bot_start', {
        repo: 'owner/project', autoCheckPrs: true, autoPullTasks: true, autoReply: false, taskLabels: 'task, bot',
      }, ctx);
      expect(JSON.parse(started.result).running).toBe(true);
      expect(checkPrs).toHaveBeenCalledTimes(1);
      expect(pullTasks).toHaveBeenCalledWith(expect.objectContaining({ repo: 'owner/project', labels: ['task', 'bot'] }));

      const status = JSON.parse((await callPlugin('github-sync', 'bot_status', {}, ctx)).result);
      expect(status.config.autoReply).toBe(false);
      expect(status.prChecks).toHaveLength(1);
      expect(status.tasks).toHaveLength(1);
      expect(status.tasks[0]).not.toHaveProperty('body');
      expect(confirm).not.toHaveBeenCalled();

      await callPlugin('github-sync', 'bot_stop', {}, ctx);
      expect(useGithubBotStore.getState().running).toBe(false);
    } finally {
      useGithubBotStore.getState().stop();
    }
  });

  it.each(['security-review', 'todo-scan', 'commit-msg', 'repo-map'])('runs %s only with its enabled skill in the right project', async id => {
    const launch = vi.fn(async () => 'child');
    const skill = { id, name: id, description: '', body: 'instructions', tags: [], source: 'builtin' as const, scope: 'global' as const };
    useSkillsStore.setState({ installed: [skill], loadedRootPath: ctx.root });
    await expect(callPlugin(id, 'run', {}, { ...ctx, launch })).rejects.toThrow('enable');
    useSkillsStore.setState({ effective: [skill] });
    await expect(callPlugin(id, 'run', {}, { ...ctx, launch, root: '/other' })).rejects.toThrow('workspace');
    await expect(callPlugin(id, 'run', {}, ctx)).rejects.toThrow('Delegated');
    await callPlugin(id, 'run', { task: 'src/main.ts' }, { ...ctx, launch });
    expect(launch).toHaveBeenCalledWith(expect.stringContaining('instructions\n\nsrc/main.ts'), expect.any(String), id);
  });

  it('keeps secrets and image payloads out of metadata and gates screenshot attachments', async () => {
    const store = useImageGenStore.getState();
    useImageGenStore.setState({ config: { ...store.config, customApiKey: 'private', customBaseUrl: 'private' } });
    expect((await callPlugin('image-gen', 'config', {}, ctx)).result).not.toContain('private');
    useAutoScreenshotStore.setState({ history: [{ id: '1', dataUrl: 'pixels', timestamp: 0, target: 'screen', width: 5, height: 5, label: 'test' }] });
    expect((await callPlugin('auto-screenshot', 'history', {}, ctx)).result).not.toContain('pixels');
    await expect(callPlugin('auto-screenshot', 'view', { id: '1' }, { ...ctx, foreground: () => false })).rejects.toThrow('conversation');
    vi.stubGlobal('window', { confirm: () => true });
    expect((await callPlugin('auto-screenshot', 'view', { id: '1' }, ctx)).image).toBe('pixels');
    await expect(callPlugin('auto-screenshot', 'configure', { captureDelayMs: 4000 }, ctx)).rejects.toThrow('integer');
    expect(JSON.parse((await callPlugin('perf-monitor', 'history', {}, ctx)).result)).toHaveProperty('samples');
  });
});
