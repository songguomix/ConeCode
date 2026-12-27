import { describe, expect, it, vi } from 'vitest';
import { checkPullRequests, getReplyThread, listReplyThreads, mergePullRequest, postReply, pullBotTasks, statusMessage, summarizeCheckRuns } from './githubReply';

type ReplyInit = { method?: string; headers?: Record<string, string>; body?: string };

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const issue = {
  number: 7,
  title: 'Crash when starting the app',
  body: 'Steps to reproduce: run it.',
  user: { login: 'alice' },
  labels: [{ name: 'bug' }],
  comments: 2,
  updated_at: '2025-01-01T00:00:00Z',
  html_url: 'https://github.com/acme/widgets/issues/7',
  state: 'open',
};

const pullRequest = {
  ...issue,
  number: 9,
  title: 'Add caching',
  pull_request: { url: 'https://api.github.com/repos/acme/widgets/pulls/9' },
};

describe('GitHub reply list', () => {
  it('returns open issues and pull requests from the API', async () => {
    const request = vi.fn(async (_url: string, _init?: ReplyInit) =>
      response(200, [issue, pullRequest, { garbage: true }])
    );
    const result = await listReplyThreads({ repo: 'acme/widgets', token: 't' }, request);
    expect(result.ok).toBe(true);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ number: 7, isPullRequest: false, author: 'alice', labels: ['bug'] });
    expect(result.items[1]).toMatchObject({ number: 9, isPullRequest: true });
    expect(request.mock.calls[0][0]).toContain('/repos/acme/widgets/issues?state=open');
  });

  it('rejects invalid repositories without calling GitHub', async () => {
    const request = vi.fn();
    const result = await listReplyThreads({ repo: 'not a repo', token: '' }, request);
    expect(result.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('maps HTTP failures to actionable messages', async () => {
    const request = vi.fn(async () => response(401, {}));
    const result = await listReplyThreads({ repo: 'acme/widgets', token: 'bad' }, request);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('401');
    expect(statusMessage(403)).toContain('read/write');
    expect(statusMessage(404)).toContain('owner/repo');
  });

  it('never echoes the token in transport errors', async () => {
    const token = 'ghp_supersecrettokenvalue0123456789';
    const request = vi.fn(async () => {
      throw new Error(`connect failed for ${token}`);
    });
    const result = await listReplyThreads({ repo: 'acme/widgets', token }, request);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(token);
    expect(result.message).toContain('***');
  });
});

describe('GitHub reply context', () => {
  it('loads the thread body and most recent comments in chronological order', async () => {
    const request = vi.fn(async (url: string) => {
      if (url.includes('/comments')) {
        return response(200, [
          { id: 2, body: 'second', user: { login: 'bob' }, created_at: '2025-01-02T00:00:00Z' },
          { id: 1, body: 'first', user: { login: 'carol' }, created_at: '2025-01-01T00:00:00Z' },
        ]);
      }
      return response(200, issue);
    });
    const result = await getReplyThread({ repo: 'acme/widgets', number: 7 }, request);
    expect(result.ok).toBe(true);
    expect(result.context?.repo).toBe('acme/widgets');
    expect(result.context?.recentComments.map((comment) => comment.id)).toEqual([1, 2]);
    expect(request.mock.calls[0][0]).toContain('/issues/7');
    expect(request.mock.calls[1][0]).toContain('per_page=10');
  });

  it('still returns the thread when comments cannot be loaded', async () => {
    const request = vi.fn(async (url: string) =>
      url.includes('/comments') ? response(500, {}) : response(200, pullRequest)
    );
    const result = await getReplyThread({ repo: 'acme/widgets', number: 9 }, request);
    expect(result.ok).toBe(true);
    expect(result.context?.isPullRequest).toBe(true);
    expect(result.context?.recentComments).toEqual([]);
  });

  it('requires a valid thread number', async () => {
    const request = vi.fn();
    const result = await getReplyThread({ repo: 'acme/widgets', number: 0 }, request);
    expect(result.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('GitHub reply posting', () => {
  it('posts a sanitized reply and returns the comment link', async () => {
    const request = vi.fn(async (_url: string, _init?: ReplyInit) =>
      response(201, { id: 99, html_url: 'https://github.com/acme/widgets/issues/7#issuecomment-99' })
    );
    const result = await postReply(
      { repo: 'acme/widgets', token: 't', number: 7, body: 'Thanks @everyone for the report!' },
      request
    );
    expect(result.ok).toBe(true);
    expect(result.id).toBe(99);
    expect(result.url).toContain('issuecomment-99');
    const init = request.mock.calls[0][1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body)).body).not.toContain('@everyone');
  });

  it('refuses to post without a token', async () => {
    const request = vi.fn();
    const result = await postReply({ repo: 'acme/widgets', token: '', number: 7, body: 'hi' }, request);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('token');
    expect(request).not.toHaveBeenCalled();
  });

  it('blocks replies that contain secrets', async () => {
    const request = vi.fn();
    const result = await postReply(
      { repo: 'acme/widgets', token: 't', number: 7, body: 'here: ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
      request
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain('secret');
    expect(request).not.toHaveBeenCalled();
  });

  it('reports locked threads and empty replies', async () => {
    const locked = await postReply(
      { repo: 'acme/widgets', token: 't', number: 7, body: 'hello' },
      vi.fn(async () => response(422, {}))
    );
    expect(locked.ok).toBe(false);
    expect(locked.message).toContain('422');

    const empty = await postReply(
      { repo: 'acme/widgets', token: 't', number: 7, body: '   ' },
      vi.fn()
    );
    expect(empty.ok).toBe(false);
  });
});

describe('GitHub Bot PR checks and task pull', () => {
  it('merges a pull request with the selected method and head SHA', async () => {
    const request = vi.fn(async (_url: string, _init?: ReplyInit) =>
      response(200, { merged: true, sha: 'merge-sha', message: 'Pull Request successfully merged' })
    );
    const result = await mergePullRequest({ repo: 'acme/widgets', token: 't', number: 11, method: 'squash', sha: 'head-sha' }, request);
    expect(result).toMatchObject({ ok: true, merged: true, sha: 'merge-sha' });
    expect(request.mock.calls[0][0]).toContain('/repos/acme/widgets/pulls/11/merge');
    expect(request.mock.calls[0][1]?.method).toBe('PUT');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ merge_method: 'squash', sha: 'head-sha' });
  });

  it('requires a token and surfaces GitHub merge failures without calling twice', async () => {
    const request = vi.fn(async () => response(409, { message: 'Merge conflict' }));
    const missing = await mergePullRequest({ repo: 'acme/widgets', number: 11 }, request);
    expect(missing.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
    const failed = await mergePullRequest({ repo: 'acme/widgets', token: 't', number: 11 }, request);
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain('Merge conflict');
  });

  it('summarizes check runs by failure, pending and passing conclusions', () => {
    expect(summarizeCheckRuns({ check_runs: [
      { name: 'build', status: 'completed', conclusion: 'success' },
      { name: 'docs', status: 'completed', conclusion: 'skipped' },
    ] })).toEqual({ checkState: 'success', checksTotal: 2, failedChecks: [], pendingChecks: 0 });

    expect(summarizeCheckRuns({ check_runs: [
      { name: 'unit', status: 'completed', conclusion: 'failure' },
      { name: 'e2e', status: 'in_progress', conclusion: null },
    ] })).toMatchObject({ checkState: 'failure', failedChecks: ['unit'], pendingChecks: 1 });

    expect(summarizeCheckRuns({ check_runs: [{ name: 'e2e', status: 'queued', conclusion: null }] }).checkState).toBe('pending');
    expect(summarizeCheckRuns({ check_runs: [] }).checkState).toBe('none');
  });

  it('checks open PRs for CI status and merge conflicts while skipping PRs closed mid-scan', async () => {
    const prList = [
      { number: 11, title: 'Green PR', user: { login: 'alice' }, labels: [], updated_at: '2026-01-01', html_url: 'https://github.com/acme/widgets/pull/11', head: { sha: 'sha11' } },
      { number: 12, title: 'Broken PR', user: { login: 'bob' }, labels: [{ name: 'bug' }], updated_at: '2026-01-02', html_url: 'https://github.com/acme/widgets/pull/12', head: { sha: 'sha12' } },
      { number: 13, title: 'Closed PR', user: { login: 'carol' }, labels: [], updated_at: '2026-01-03', html_url: 'https://github.com/acme/widgets/pull/13' },
    ];
    const request = vi.fn(async (url: string) => {
      if (url.includes('/pulls?')) return response(200, prList);
      if (url.endsWith('/pulls/13')) return response(404, { message: 'Not Found' });
      if (url.endsWith('/pulls/11')) return response(200, { ...prList[0], draft: false, mergeable: true, mergeable_state: 'clean' });
      if (url.endsWith('/pulls/12')) return response(200, { ...prList[1], draft: false, mergeable: false, mergeable_state: 'dirty' });
      if (url.includes('/commits/sha11/check-runs')) {
        return response(200, { check_runs: [{ name: 'build', status: 'completed', conclusion: 'success' }] });
      }
      if (url.includes('/commits/sha12/check-runs')) {
        return response(200, { check_runs: [{ name: 'unit-test', status: 'completed', conclusion: 'failure' }] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const result = await checkPullRequests({ repo: 'acme/widgets', token: 't', limit: 10 }, request);
    expect(result.ok).toBe(true);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ number: 11, checkState: 'success', mergeable: true });
    expect(result.items[1]).toMatchObject({ number: 12, checkState: 'failure', mergeable: false, failedChecks: ['unit-test'] });
    expect(result.items[1].summary).toContain('merge conflict');
  });

  it('degrades gracefully when check-runs permission is denied and surfaces PR list auth errors', async () => {
    const prList = [{ number: 5, title: 'PAT scope', user: { login: 'a' }, labels: [], head: { sha: 'abc' } }];
    const request = vi.fn(async (url: string) => {
      if (url.includes('/pulls?')) return response(200, prList);
      if (url.endsWith('/pulls/5')) return response(200, { ...prList[0], mergeable: null, mergeable_state: 'unknown' });
      return response(403, { message: 'Resource not accessible by personal access token' });
    });
    const result = await checkPullRequests({ repo: 'acme/widgets', token: 't' }, request);
    expect(result.ok).toBe(true);
    expect(result.items[0].checksMessage).toContain('403');
    expect(result.items[0].checkState).toBe('none');

    const denied = await checkPullRequests({ repo: 'acme/widgets', token: 'bad' }, vi.fn(async () => response(401, {})));
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('401');
  });

  it('pulls open issues matching any label, filters PRs by default, and applies assignee and limit', async () => {
    const raw = [
      { number: 20, title: 'PR with task label', pull_request: { url: 'x' }, user: { login: 'a' }, labels: [{ name: 'task' }], body: 'pr body' },
      { number: 21, title: 'Fix crash', user: { login: 'b' }, labels: [{ name: 'TASK' }], body: 'repro steps', assignees: [{ login: 'alice' }], html_url: 'https://github.com/acme/widgets/issues/21' },
      { number: 22, title: 'Docs', user: { login: 'c' }, labels: [{ name: 'docs' }], body: 'docs' },
      { number: 23, title: 'Improve UX', user: { login: 'd' }, labels: [{ name: 'enhancement' }], body: 'ux', assignees: [{ login: 'bob' }] },
    ];
    const request = vi.fn(async (_url: string) => response(200, raw));

    const anyLabel = await pullBotTasks({ repo: 'acme/widgets', token: 't', labels: ['task', 'enhancement'] }, request);
    expect(anyLabel.ok).toBe(true);
    expect(anyLabel.items.map((item) => item.number)).toEqual([21, 23]);

    const includePrs = await pullBotTasks({ repo: 'acme/widgets', labels: ['task'], includePrs: true, limit: 1 }, request);
    expect(includePrs.items.map((item) => item.number)).toEqual([20]);

    const assigned = await pullBotTasks({ repo: 'acme/widgets', assignee: 'alice' }, request);
    expect(assigned.items.map((item) => item.number)).toEqual([21]);
    expect(String(request.mock.calls[request.mock.calls.length - 1][0])).toContain('assignee=alice');

    const badRepo = await pullBotTasks({ repo: 'nope', token: 't' }, request);
    expect(badRepo.ok).toBe(false);
  });
});
