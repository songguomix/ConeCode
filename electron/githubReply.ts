import { sanitizeReply } from '../src/core/githubReply/replyText';
import type {
  BotTaskCandidate,
  PrCheckListResult,
  PrCheckState,
  PrCheckSummary,
  PrMergeMethod,
  PrMergeResult,
  PullTasksResult,
  ReplyComment,
  ReplyContextResult,
  ReplyListResult,
  ReplyPostResult,
  ReplyThreadContext,
  ReplyThreadSummary,
} from '../src/types/githubReply.types';

/**
 * GitHub issue / pull request reply assistant used by the GitHub plugin.
 *
 * The main process owns these requests so the renderer never needs CORS:
 * listing open threads, loading one thread's context, and posting a confirmed
 * reply. A token is optional for public repositories; posting always needs one.
 */

const API_BASE = 'https://api.github.com';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_THREADS = 50;
const MAX_COMMENTS = 10;
const MAX_ISSUE_BODY = 20000;

export interface ReplyFetchResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

export type ReplyFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string }
) => Promise<ReplyFetchResponse>;

export interface ReplyRawOptions {
  repo?: unknown;
  token?: unknown;
  number?: unknown;
  body?: unknown;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function repoOf(value: unknown): string | null {
  const repo = text(value);
  return REPO_PATTERN.test(repo) ? repo : null;
}

function numberIn(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function mergeMethodOf(value: unknown): PrMergeMethod {
  return value === 'merge' || value === 'rebase' ? value : 'squash';
}

function headers(token: string): Record<string, string> {
  const result: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'ConeCode-GitHub-Plugin',
  };
  if (token) result.authorization = `Bearer ${token}`;
  return result;
}

export function statusMessage(status: number): string {
  if (status === 401) return 'GitHub rejected the token (401). Check that it is valid and not expired.';
  if (status === 403) {
    return 'GitHub denied the request (403). The token needs Issues and Pull requests read/write access, and the repository must be accessible to it.';
  }
  if (status === 404) {
    return 'GitHub could not find the repository or thread (404). Check owner/repo and that the token can access it.';
  }
  if (status === 410) return 'This thread is locked (410), so new comments cannot be posted.';
  if (status === 422) {
    return 'GitHub rejected the request (422). The thread may be locked or the repository may have issues disabled.';
  }
  if (status === 429) return 'GitHub rate limit reached (429). Try again in a few minutes.';
  return `GitHub request failed (HTTP ${status}).`;
}

function networkMessage(error: unknown, token: string): string {
  let message = error instanceof Error ? error.message : String(error);
  // Never echo credentials, even if a lower layer included them in an error.
  if (token) message = message.split(token).join('***');
  return `Could not reach GitHub: ${message}`;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string') {
        return (entry as { name: string }).name;
      }
      return '';
    })
    .filter(Boolean);
}

function mapSummary(raw: unknown): ReplyThreadSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const number = typeof item.number === 'number' ? item.number : NaN;
  if (!Number.isFinite(number) || number <= 0) return null;
  const user = item.user && typeof item.user === 'object' ? (item.user as Record<string, unknown>) : {};
  return {
    number,
    title: typeof item.title === 'string' && item.title.trim() ? item.title : `#${number}`,
    isPullRequest: Boolean(item.pull_request),
    author: typeof user.login === 'string' ? user.login : 'unknown',
    labels: stringArray(item.labels),
    comments: typeof item.comments === 'number' ? item.comments : 0,
    updatedAt: typeof item.updated_at === 'string' ? item.updated_at : '',
    url: typeof item.html_url === 'string' ? item.html_url : '',
  };
}

function mapComment(raw: unknown): ReplyComment | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'number') return null;
  const user = item.user && typeof item.user === 'object' ? (item.user as Record<string, unknown>) : {};
  return {
    id: item.id,
    author: typeof user.login === 'string' ? user.login : 'unknown',
    body: typeof item.body === 'string' ? item.body : '',
    createdAt: typeof item.created_at === 'string' ? item.created_at : '',
  };
}

async function readJson(response: ReplyFetchResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Lists open issues and pull requests, newest activity first. */
export async function listReplyThreads(
  options: ReplyRawOptions = {},
  request: ReplyFetch = fetch
): Promise<ReplyListResult> {
  const repo = repoOf(options.repo);
  if (!repo) {
    return { ok: false, items: [], message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  }
  const token = text(options.token);
  try {
    const response = await request(
      `${API_BASE}/repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=30`,
      { headers: headers(token) }
    );
    if (!response.ok) return { ok: false, items: [], message: statusMessage(response.status) };
    const data = await readJson(response);
    if (!Array.isArray(data)) {
      return { ok: false, items: [], message: 'GitHub returned an unexpected response.' };
    }
    const items = data
      .map(mapSummary)
      .filter((item): item is ReplyThreadSummary => item !== null)
      .slice(0, MAX_THREADS);
    return { ok: true, items };
  } catch (error) {
    return { ok: false, items: [], message: networkMessage(error, token) };
  }
}

/** Loads one thread plus its most recent comments (oldest first). */
export async function getReplyThread(
  options: ReplyRawOptions = {},
  request: ReplyFetch = fetch
): Promise<ReplyContextResult> {
  const repo = repoOf(options.repo);
  if (!repo) {
    return { ok: false, message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  }
  const number = numberIn(options.number);
  if (number === null) {
    return { ok: false, message: 'Select an issue or pull request first.' };
  }
  const token = text(options.token);
  try {
    const response = await request(`${API_BASE}/repos/${repo}/issues/${number}`, {
      headers: headers(token),
    });
    if (!response.ok) return { ok: false, message: statusMessage(response.status) };
    const raw = await readJson(response);
    const summary = mapSummary(raw);
    if (!summary || !raw || typeof raw !== 'object') {
      return { ok: false, message: 'GitHub returned an unexpected response.' };
    }
    const issue = raw as Record<string, unknown>;

    let recentComments: ReplyComment[] = [];
    const commentsResponse = await request(
      `${API_BASE}/repos/${repo}/issues/${number}/comments?per_page=${MAX_COMMENTS}&sort=created&direction=desc`,
      { headers: headers(token) }
    );
    if (commentsResponse.ok) {
      const data = await readJson(commentsResponse);
      if (Array.isArray(data)) {
        recentComments = data
          .map(mapComment)
          .filter((comment): comment is ReplyComment => comment !== null)
          .reverse();
      }
    }

    const context: ReplyThreadContext = {
      ...summary,
      repo,
      state: typeof issue.state === 'string' ? issue.state : 'open',
      body: typeof issue.body === 'string' ? issue.body.slice(0, MAX_ISSUE_BODY) : '',
      recentComments,
    };
    return { ok: true, context };
  } catch (error) {
    return { ok: false, message: networkMessage(error, token) };
  }
}

/** Posts a confirmed reply. Secrets and empty content are blocked before the request. */
export async function postReply(
  options: ReplyRawOptions = {},
  request: ReplyFetch = fetch
): Promise<ReplyPostResult> {
  const repo = repoOf(options.repo);
  if (!repo) {
    return { ok: false, message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  }
  const number = numberIn(options.number);
  if (number === null) return { ok: false, message: 'Select an issue or pull request first.' };
  const token = text(options.token);
  if (!token) {
    return { ok: false, message: 'Save a GitHub token (with Issues write access) before posting a reply.' };
  }
  const sanitized = sanitizeReply(options.body);
  if (!sanitized.ok) return { ok: false, message: sanitized.message };

  try {
    const response = await request(
      `${API_BASE}/repos/${repo}/issues/${number}/comments`,
      {
        method: 'POST',
        headers: { ...headers(token), 'content-type': 'application/json' },
        body: JSON.stringify({ body: sanitized.body }),
      }
    );
    if (!response.ok) return { ok: false, message: statusMessage(response.status) };
    const data = await readJson(response);
    if (!data || typeof data !== 'object') {
      return { ok: false, message: 'GitHub returned an unexpected response.' };
    }
    const record = data as Record<string, unknown>;
    return {
      ok: true,
      id: typeof record.id === 'number' ? record.id : undefined,
      url: typeof record.html_url === 'string' ? record.html_url : undefined,
      message: `Reply posted to #${number}.`,
    };
  } catch (error) {
    return { ok: false, message: networkMessage(error, token) };
  }
}

// ---- Built-in Bot: PR checks and task pull --------------------------------

interface BotRawOptions extends ReplyRawOptions {
  limit?: unknown;
  labels?: unknown;
  assignee?: unknown;
  includePrs?: unknown;
}

class GithubHttpError extends Error {}

function clampLimit(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}

function loginOf(value: unknown): string {
  if (value && typeof value === 'object' && typeof (value as { login?: unknown }).login === 'string') {
    return (value as { login: string }).login;
  }
  return '';
}

export function summarizeCheckRuns(raw: unknown): Pick<PrCheckSummary, 'checkState' | 'checksTotal' | 'failedChecks' | 'pendingChecks'> {
  const runs = raw && typeof raw === 'object' && Array.isArray((raw as { check_runs?: unknown }).check_runs)
    ? (raw as { check_runs: unknown[] }).check_runs
    : [];
  const failedChecks: string[] = [];
  let pendingChecks = 0;
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    const record = run as { name?: unknown; status?: unknown; conclusion?: unknown };
    if (record.status !== 'completed') {
      pendingChecks += 1;
      continue;
    }
    const conclusion = typeof record.conclusion === 'string' ? record.conclusion : '';
    if (conclusion !== 'success' && conclusion !== 'neutral' && conclusion !== 'skipped') {
      failedChecks.push(typeof record.name === 'string' && record.name ? record.name : 'check');
    }
  }
  const checkState: PrCheckState = failedChecks.length
    ? 'failure'
    : pendingChecks
      ? 'pending'
      : runs.length
        ? 'success'
        : 'none';
  return { checkState, checksTotal: runs.length, failedChecks, pendingChecks };
}

function prSummaryText(
  pr: Pick<PrCheckSummary, 'checkState' | 'checksTotal' | 'failedChecks' | 'pendingChecks' | 'checksMessage' | 'mergeable' | 'mergeableState'>,
): string {
  const ci = pr.checkState === 'failure'
    ? `CI failed (${pr.failedChecks.slice(0, 3).join(', ')})`
    : pr.checkState === 'pending'
      ? `CI running (${pr.pendingChecks} pending)`
      : pr.checkState === 'success'
        ? `CI passed (${pr.checksTotal})`
        : pr.checksMessage || 'No CI checks';
  const merge = pr.mergeable === false || pr.mergeableState === 'dirty'
    ? 'merge conflict'
    : pr.mergeable === true && pr.mergeableState === 'clean'
      ? 'mergeable'
      : `merge state: ${pr.mergeableState || 'unknown'}`;
  return `${ci} · ${merge}`;
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  }));
  return out;
}

async function inspectPullRequest(
  repo: string,
  listItem: Record<string, unknown>,
  token: string,
  request: ReplyFetch,
): Promise<PrCheckSummary | null> {
  const summary = mapSummary(listItem);
  if (!summary) return null;
  const detailResponse = await request(`${API_BASE}/repos/${repo}/pulls/${summary.number}`, { headers: headers(token) });
  // The PR may have been closed or merged between the list and detail calls.
  if (detailResponse.status === 404) return null;
  if (!detailResponse.ok) throw new GithubHttpError(statusMessage(detailResponse.status));
  const detailRaw = await readJson(detailResponse);
  const detail = detailRaw && typeof detailRaw === 'object' ? detailRaw as Record<string, unknown> : {};
  const head = detail.head && typeof detail.head === 'object' ? detail.head as Record<string, unknown> : {};
  const listHead = listItem.head && typeof listItem.head === 'object' ? listItem.head as Record<string, unknown> : {};
  const headSha = typeof head.sha === 'string' && head.sha ? head.sha : typeof listHead.sha === 'string' ? listHead.sha : '';
  const mergeable = typeof detail.mergeable === 'boolean' ? detail.mergeable : null;
  const mergeableState = typeof detail.mergeable_state === 'string' ? detail.mergeable_state : '';

  let checks: Pick<PrCheckSummary, 'checkState' | 'checksTotal' | 'failedChecks' | 'pendingChecks'> & { checksMessage?: string } = {
    checkState: 'none', checksTotal: 0, failedChecks: [], pendingChecks: 0,
  };
  let checksMessage: string | undefined;
  if (headSha) {
    const runsResponse = await request(
      `${API_BASE}/repos/${repo}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=50`,
      { headers: headers(token) },
    );
    if (runsResponse.ok) checks = summarizeCheckRuns(await readJson(runsResponse));
    else checksMessage = statusMessage(runsResponse.status);
  }

  const item: PrCheckSummary = {
    number: summary.number,
    title: summary.title,
    author: summary.author,
    draft: detail.draft === true || listItem.draft === true,
    labels: summary.labels,
    updatedAt: summary.updatedAt,
    url: summary.url,
    headSha,
    mergeable,
    mergeableState,
    ...checks,
    ...(checksMessage ? { checksMessage } : {}),
    summary: '',
  };
  item.summary = prSummaryText(item);
  return item;
}

/** Inspects open PRs for CI check results and merge conflicts without posting anything. */
export async function checkPullRequests(
  options: BotRawOptions = {},
  request: ReplyFetch = fetch,
): Promise<PrCheckListResult> {
  const repo = repoOf(options.repo);
  if (!repo) return { ok: false, items: [], message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  const token = text(options.token);
  const limit = clampLimit(options.limit, 10, 30);
  try {
    const listResponse = await request(
      `${API_BASE}/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${limit}`,
      { headers: headers(token) },
    );
    if (!listResponse.ok) return { ok: false, items: [], message: statusMessage(listResponse.status) };
    const listRaw = await readJson(listResponse);
    if (!Array.isArray(listRaw)) return { ok: false, items: [], message: 'GitHub returned an unexpected response.' };
    const checked = await mapPool(listRaw.slice(0, limit), 3, (raw) =>
      inspectPullRequest(repo, raw as Record<string, unknown>, token, request));
    return { ok: true, items: checked.filter((item): item is PrCheckSummary => item !== null) };
  } catch (error) {
    if (error instanceof GithubHttpError) return { ok: false, items: [], message: error.message };
    return { ok: false, items: [], message: networkMessage(error, token) };
  }
}

/** Merges one open pull request through GitHub's protected merge endpoint. */
export async function mergePullRequest(
  options: ReplyRawOptions & { method?: unknown; sha?: unknown } = {},
  request: ReplyFetch = fetch,
): Promise<PrMergeResult> {
  const repo = repoOf(options.repo);
  if (!repo) return { ok: false, message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  const number = numberIn(options.number);
  if (number === null) return { ok: false, message: 'Select a pull request first.' };
  const token = text(options.token);
  if (!token) return { ok: false, message: 'Save a GitHub token with pull-request write access before merging.' };
  const method = mergeMethodOf(options.method);
  const sha = text(options.sha);
  try {
    const response = await request(`${API_BASE}/repos/${repo}/pulls/${number}/merge`, {
      method: 'PUT',
      headers: { ...headers(token), 'content-type': 'application/json' },
      body: JSON.stringify({ merge_method: method, ...(sha ? { sha } : {}) }),
    });
    const raw = await readJson(response);
    const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    if (!response.ok) {
      const detail = typeof record.message === 'string' && record.message.trim() ? ` ${record.message.trim()}` : '';
      return { ok: false, message: `${statusMessage(response.status)}${detail}` };
    }
    const merged = record.merged === true;
    const message = typeof record.message === 'string' && record.message.trim()
      ? record.message.trim()
      : merged ? `Pull request #${number} merged.` : `Pull request #${number} was not merged.`;
    return {
      ok: merged,
      merged,
      ...(typeof record.sha === 'string' && record.sha ? { sha: record.sha } : {}),
      message,
    };
  } catch (error) {
    return { ok: false, message: networkMessage(error, token) };
  }
}

/** Lists open issues (and optionally PRs) matching task labels/assignee for the Bot queue. */
export async function pullBotTasks(
  options: BotRawOptions = {},
  request: ReplyFetch = fetch,
): Promise<PullTasksResult> {
  const repo = repoOf(options.repo);
  if (!repo) return { ok: false, items: [], message: 'Set the repository as owner/repo in the GitHub plugin first.' };
  const token = text(options.token);
  const limit = clampLimit(options.limit, 20, 50);
  const labels = Array.isArray(options.labels)
    ? [...new Set(options.labels.map((label) => text(label).toLowerCase()).filter(Boolean))]
    : [];
  const assignee = text(options.assignee);
  try {
    const query = new URLSearchParams({ state: 'open', sort: 'created', direction: 'desc', per_page: '50' });
    if (assignee) query.set('assignee', assignee);
    const response = await request(`${API_BASE}/repos/${repo}/issues?${query.toString()}`, { headers: headers(token) });
    if (!response.ok) return { ok: false, items: [], message: statusMessage(response.status) };
    const raw = await readJson(response);
    if (!Array.isArray(raw)) return { ok: false, items: [], message: 'GitHub returned an unexpected response.' };

    const items: BotTaskCandidate[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const base = mapSummary(record);
      if (!base) continue;
      if (base.isPullRequest && options.includePrs !== true) continue;
      if (labels.length && !base.labels.some((label) => labels.includes(label.toLowerCase()))) continue;
      const assignees = Array.isArray(record.assignees) ? record.assignees.map(loginOf).filter(Boolean) : [];
      if (assignee && !assignees.some((login) => login.toLowerCase() === assignee.toLowerCase())) continue;
      items.push({
        number: base.number,
        title: base.title,
        body: typeof record.body === 'string' ? record.body.slice(0, 4000) : '',
        isPullRequest: base.isPullRequest,
        author: base.author,
        labels: base.labels,
        assignees,
        comments: base.comments,
        updatedAt: base.updatedAt,
        url: base.url,
      });
      if (items.length >= limit) break;
    }
    return { ok: true, items };
  } catch (error) {
    return { ok: false, items: [], message: networkMessage(error, token) };
  }
}
