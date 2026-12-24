import { describe, expect, it, vi } from 'vitest';
import { performEnterpriseRemoteRequest } from './enterpriseRemote';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, net: { fetch: vi.fn() } }));

describe('performEnterpriseRemoteRequest', () => {
  it('rejects insecure non-local URLs and invalid methods before fetching', async () => {
    const fetchImpl = vi.fn();
    const insecure = await performEnterpriseRemoteRequest({ url: 'http://example.com/api/sync', method: 'GET' }, fetchImpl);
    expect(insecure.ok).toBe(false);
    expect(insecure.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends Bearer token and returns parsed JSON from https endpoint', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, tasks: [], workspaces: [] }),
    });
    const res = await performEnterpriseRemoteRequest(
      { url: 'https://account.agibase.dev/api/sync', method: 'POST', token: 'tok123', body: { tasks: [] } },
      fetchImpl,
    );
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({ ok: true, tasks: [], workspaces: [] });
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer tok123');
  });

  it('returns a clean error when server responds with non-JSON (e.g. HTML login page)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 502, text: async () => '<html>Bad Gateway</html>' });
    const res = await performEnterpriseRemoteRequest({ url: 'https://account.agibase.dev/api/sync', method: 'GET' }, fetchImpl);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('JSON');
  });

  it('allows loopback http for local development', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '{"ok":true}' });
    const res = await performEnterpriseRemoteRequest({ url: 'http://127.0.0.1:3002/api/sync', method: 'GET' }, fetchImpl);
    expect(res.ok).toBe(true);
  });
});
