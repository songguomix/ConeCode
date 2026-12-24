import { describe, expect, it, vi } from 'vitest';
import { pullGithubSnapshot, pushGithubSnapshot } from './enterpriseConnector';

const auth = { token: vi.fn(async () => 'github-token') };

describe('enterprise GitHub connector', () => {
  it('rejects unsafe repository and path values before using credentials', async () => {
    const fetchImpl = vi.fn();
    const result = await pullGithubSnapshot(auth, { repo: 'https://github.com/a/b', path: '../secrets.json' }, fetchImpl as any);
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(auth.token).not.toHaveBeenCalled();
  });

  it('creates a new contents file when the target does not exist', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ message: 'Not Found' }) })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ content: { sha: 'new-sha', html_url: 'https://github.com/acme/app/blob/main/.agibase/data.json' } }) });
    const result = await pushGithubSnapshot(auth, { repo: 'acme/app', path: '.agibase/data.json', content: '{"schema":1}', branch: 'main' }, fetchImpl as any);
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toMatchObject({ branch: 'main', content: 'eyJzY2hlbWEiOjF9' });
  });

  it('reads and decodes a JSON contents response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ type: 'file', sha: 'sha-1', content: 'eyJvayI6dHJ1ZX0=' }) });
    const result = await pullGithubSnapshot(auth, { repo: 'acme/app', path: '.agibase/data.json' }, fetchImpl as any);
    expect(result).toEqual({ ok: true, content: '{"ok":true}', sha: 'sha-1', url: undefined, branch: undefined });
  });
});

