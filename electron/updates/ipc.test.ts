import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { registerUpdateIpc } from './ipc';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(), download: vi.fn(), on: vi.fn(), send: vi.fn(), fromPartition: vi.fn(),
  createReadStream: vi.fn(), unlinkSync: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/downloads' },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: mocks.send } }] },
  ipcMain: { handle: mocks.handle },
  session: { fromPartition: mocks.fromPartition },
  net: {}, shell: {},
}));

vi.mock('node:fs', () => ({ default: {
  mkdirSync: vi.fn(), existsSync: () => false, createReadStream: mocks.createReadStream, unlinkSync: mocks.unlinkSync,
} }));

function downloadItem(urls: string[]) {
  return Object.assign(new EventEmitter(), {
    getURLChain: () => urls,
    getURL: () => urls[urls.length - 1],
    getTotalBytes: () => 128,
    getReceivedBytes: () => 128,
    getSavePath: () => '/downloads/ConeCode.dmg',
    setSavePath: vi.fn(),
  });
}

describe('update download IPC', () => {
  it('uses an isolated session and only adopts the download that started at the requested URL', async () => {
    mocks.fromPartition.mockReturnValue({ on: mocks.on, downloadURL: mocks.download });
    registerUpdateIpc();
    expect(mocks.fromPartition).toHaveBeenCalledWith('conecode-updates', { cache: false });
    const handleDownload = mocks.handle.mock.calls.find(([channel]) => channel === 'update:download')![1];
    const willDownload = mocks.on.mock.calls.find(([event]) => event === 'will-download')![1];

    const initialUrl = 'https://agibase.dev/api/download/release-1';
    const redirected = 'https://release-assets.githubusercontent.com/conecode.dmg';
    await expect(handleDownload({}, 'https://AGIBASE.dev:443/api/download/release-1#release', 'ConeCode.dmg')).resolves.toEqual({ ok: true });
    expect(mocks.download).toHaveBeenCalledWith(initialUrl);

    // A different original URL is rejected even if it redirects to the pending URL.
    const unrelated = downloadItem(['https://agibase.dev/api/download/other', initialUrl]);
    const unrelatedEvent = { preventDefault: vi.fn() };
    willDownload(unrelatedEvent, unrelated);
    expect(unrelatedEvent.preventDefault).toHaveBeenCalledOnce();
    expect(unrelated.setSavePath).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    await expect(handleDownload({}, initialUrl)).resolves.toEqual({ ok: false, error: 'busy' });

    const expected = downloadItem([initialUrl, redirected]);
    const expectedEvent = { preventDefault: vi.fn() };
    willDownload(expectedEvent, expected);
    expect(expectedEvent.preventDefault).not.toHaveBeenCalled();
    expect(expected.setSavePath).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith('update:download-progress', { state: 'downloading', received: 0, total: 128 });
    expected.emit('done', {}, 'completed');

    await expect(handleDownload({}, initialUrl, 'ConeCode.dmg')).resolves.toEqual({ ok: true });
    const evilRedirect = downloadItem([initialUrl, 'https://evil.example/payload.dmg']);
    const evilEvent = { preventDefault: vi.fn() };
    willDownload(evilEvent, evilRedirect);
    expect(evilEvent.preventDefault).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith('update:download-progress', { state: 'error', message: 'blocked-redirect' });

    const hash = 'a'.repeat(64);
    await expect(handleDownload({}, initialUrl, 'ConeCode.dmg', hash)).resolves.toEqual({ ok: true });
    const integrityItem = downloadItem([initialUrl, redirected]);
    const integrityEvent = { preventDefault: vi.fn() };
    willDownload(integrityEvent, integrityItem);
    const stream = new EventEmitter();
    mocks.createReadStream.mockReturnValueOnce(stream);
    integrityItem.emit('done', {}, 'completed');
    stream.emit('data', Buffer.from('wrong bytes'));
    stream.emit('end');
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.unlinkSync).toHaveBeenCalledWith('/downloads/ConeCode.dmg');
    expect(mocks.send).toHaveBeenCalledWith('update:download-progress', { state: 'error', message: 'integrity-mismatch' });
  });
});
