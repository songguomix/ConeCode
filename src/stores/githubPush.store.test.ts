import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGithubPushStore } from './githubPush.store';
import { useMarketStore } from './market.store';
import { useWorkspaceStore } from './workspace.store';
import { runGithubPushText } from './chat.store';
import { usePluginStore } from './plugin.store';

beforeEach(() => {
  vi.restoreAllMocks();
  useGithubPushStore.getState().cancel();
  useWorkspaceStore.setState({ rootPath: '/original' });
  useMarketStore.setState({ repo: 'old/repo' });
  usePluginStore.setState({ disabled: [] });
});
describe('AI GitHub push confirmation', () => {
  it('asks the user in the AI chat first without pushing or popups, then pushes after confirmed=true', async () => {
    const push = vi.spyOn(useMarketStore.getState(), 'pushRepo').mockResolvedValue({ ok: true, message: 'pushed' });
    const confirmSpy = vi.fn(() => true);
    (globalThis as any).window = { confirm: confirmSpy };
    const first = await runGithubPushText('fix', undefined, { repo: 'new/target' });
    expect(first).toContain('CONFIRMATION_REQUIRED');
    expect(first).toContain('new/target');
    expect(first).toContain('whether to upload/push');
    expect(push).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();

    useWorkspaceStore.setState({ rootPath: '/other' });
    expect(await runGithubPushText('fix', '/original', { repo: 'new/target', confirmed: true })).toBe('pushed');
    expect(push).toHaveBeenCalledWith('fix', { root: '/original', repo: 'new/target' });
    expect(useGithubPushStore.getState().pending).toBeNull();
  });
  it('does not push on cancellation or invalid input', async () => {
    const push = vi.spyOn(useMarketStore.getState(), 'pushRepo').mockResolvedValue({ ok: true, message: 'pushed' });
    const result = useGithubPushStore.getState().request();
    useGithubPushStore.getState().confirm('invalid');
    expect(useGithubPushStore.getState().pending).not.toBeNull();
    useGithubPushStore.getState().cancel();
    expect((await result).ok).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it('uses the branch pair and create-only choice approved for the captured workspace', async () => {
    const push = vi.spyOn(useMarketStore.getState(), 'pushRepo').mockResolvedValue({ ok: true, message: 'pushed' });
    const result = useGithubPushStore.getState().request('fix', { root: '/selected', repo: 'org/repo' });
    useWorkspaceStore.setState({ rootPath: '/other' });
    useMarketStore.setState({ repo: 'other/repo' });
    useGithubPushStore.getState().confirm('org/repo', {
      sourceBranch: 'stable', targetBranch: 'preview/v2', createTarget: true, commitChanges: false,
    });
    expect((await result).ok).toBe(true);
    expect(push).toHaveBeenCalledWith('fix', {
      root: '/selected', repo: 'org/repo', sourceBranch: 'stable', targetBranch: 'preview/v2',
      createTarget: true, commitChanges: false,
    });
  });
});
