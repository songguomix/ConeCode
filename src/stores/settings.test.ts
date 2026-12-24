import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCodeChangesStore, type CodeChange } from './codeChanges.store';
import { useSettingsStore } from './settings.store';

describe('settings persistence', () => {
  beforeEach(() => {
    useSettingsStore.setState({ language: 'en', sendWithEnter: true, conversationPredictionEnabled: false, settingsSaveError: false });
  });

  it('serializes rapid saves so the newest snapshot is written last', async () => {
    const releases: Array<() => void> = [];
    const writes: any[] = [];
    (globalThis as any).window = {
      electronAPI: {
        settings: {
          update: vi.fn((snapshot: any) => {
            writes.push(snapshot);
            return new Promise<void>((resolve) => releases.push(resolve));
          }),
        },
      },
    };

    useSettingsStore.getState().updateSettings({ language: 'zh' });
    useSettingsStore.getState().updateSettings({ language: 'ja' });
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].language).toBe('zh');

    releases.shift()!();
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].language).toBe('ja');
    releases.shift()!();
  });

  it('persists prediction opt-in and fails closed for legacy or corrupt values', async () => {
    const update = vi.fn(async (_snapshot: any) => {});
    (globalThis as any).window = { electronAPI: { settings: {
      get: async () => ({ language: 'zh', conversationPredictionEnabled: 'true' }), update,
    } } };
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState()).toMatchObject({ language: 'zh', conversationPredictionEnabled: false });

    useSettingsStore.getState().updateSettings({ conversationPredictionEnabled: true });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toMatchObject({ language: 'zh', conversationPredictionEnabled: true });
    await vi.waitFor(() => expect(useSettingsStore.getState().settingsSaveError).toBe(false));

    (globalThis as any).window.electronAPI.settings.get = async () => ({ language: 'zh', conversationPredictionEnabled: true });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().conversationPredictionEnabled).toBe(true);
  });

  it('surfaces a failed prediction preference write instead of claiming durability', async () => {
    const update = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    (globalThis as any).window = { electronAPI: { settings: { update } } };
    useSettingsStore.getState().updateSettings({ conversationPredictionEnabled: true });
    await vi.waitFor(() => expect(useSettingsStore.getState().settingsSaveError).toBe(true));
    expect(useSettingsStore.getState().conversationPredictionEnabled).toBe(true);

    useSettingsStore.getState().updateSettings({ conversationPredictionEnabled: false });
    await vi.waitFor(() => expect(useSettingsStore.getState().settingsSaveError).toBe(false));
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][0].conversationPredictionEnabled).toBe(false);
  });
});

describe('legacy execution settings', () => {
  it('discards stored opt-outs and never writes retired controls back to disk', async () => {
    const legacy = { approvalMode: 'suggest', approvalOverride: 'autoEdit', notifyApprovals: true, sandboxMode: 'off', language: 'zh' };
    const update = vi.fn();
    (globalThis as any).window = { electronAPI: { settings: { get: async () => legacy, update } } };
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState()).toMatchObject({
      language: 'zh', approvalMode: 'fullAuto', approvalOverride: null, sandboxMode: 'workspaceWrite', notifyApprovals: false,
    });
    await useSettingsStore.getState().saveSettings();
    expect(update).toHaveBeenCalledTimes(1);
    for (const key of ['approvalMode', 'approvalOverride', 'notifyApprovals', 'sandboxMode']) {
      expect(update.mock.calls[0][0]).not.toHaveProperty(key);
    }
  });

  it('never replays a stale proposal in response to a settings update', async () => {
    const run = vi.fn();
    (globalThis as any).window = { electronAPI: { exec: { run }, settings: { update: async () => {} } } };
    const command: CodeChange = {
      id: 'queued', kind: 'exec', status: 'pending', originalCode: '', newCode: 'pwd',
      description: '', filePath: '[Command]', providerId: 'p', modelId: 'm', cwd: '/project', createdAt: 1,
    };
    useCodeChangesStore.setState({ changes: [command] });
    useSettingsStore.getState().updateSettings({ approvalMode: 'suggest', sandboxMode: 'off' });
    expect(useSettingsStore.getState()).toMatchObject({ approvalMode: 'fullAuto', sandboxMode: 'workspaceWrite' });
    await useSettingsStore.getState().saveSettings();
    expect(run).not.toHaveBeenCalled();
    expect(useCodeChangesStore.getState().changes[0].status).toBe('pending');
  });
});
