import type { GithubAccountStatus } from '../src/types/github.types';

export interface EnterpriseGithubRequest {
  repo: string;
  path: string;
  branch?: string;
  content?: string;
  message?: string;
  sha?: string;
}

export interface EnterpriseGithubResult {
  ok: boolean;
  error?: string;
  content?: string;
  sha?: string;
  url?: string;
  branch?: string;
}

export interface EnterpriseGithubStatus {
  state: GithubAccountStatus['state'];
  login?: string;
  repo?: string;
}

type GithubFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
}>;

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function validateTarget(repo: unknown, filePath: unknown): { repo: string; path: string } | { error: string } {
  const cleanRepo = typeof repo === 'string' ? repo.trim() : '';
  const cleanPath = typeof filePath === 'string' ? filePath.trim().replace(/^\/+/, '') : '';
  if (!REPO_RE.test(cleanRepo)) return { error: '请输入 owner/repository 格式的 GitHub 仓库' };
  if (!cleanPath || cleanPath.length > 400 || cleanPath.split('/').some((part) => !part || part === '.' || part === '..')) {
    return { error: 'GitHub 数据文件路径无效' };
  }
  return { repo: cleanRepo, path: cleanPath };
}

function apiUrl(repo: string, path: string, branch?: string): string {
  const url = `https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  if (!branch) return url;
  return `${url}?ref=${encodeURIComponent(branch)}`;
}

function headers(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ConeCode-Enterprise-Connector',
  };
}

function githubError(status: number, data: any): string {
  const message = typeof data?.message === 'string' ? data.message : '';
  if (status === 401) return 'GitHub 登录已过期，请重新连接账号';
  if (status === 403) return 'GitHub 拒绝了请求，请检查仓库权限';
  if (status === 404) return 'GitHub 仓库或数据文件不存在，确认仓库名称和访问权限';
  if (status === 409) return 'GitHub 文件已被其他人更新，请先拉取最新快照';
  return message || `GitHub 请求失败（HTTP ${status}）`;
}

export async function githubConnectorStatus(
  auth: { status: () => Promise<GithubAccountStatus> },
  repo?: string,
): Promise<EnterpriseGithubStatus> {
  const status = await auth.status();
  return {
    state: status.state,
    ...(status.state === 'signed-in' && status.login ? { login: status.login } : {}),
    ...(typeof repo === 'string' && repo.trim() ? { repo: repo.trim() } : {}),
  };
}

export async function pullGithubSnapshot(
  auth: { token: () => Promise<string> },
  request: Pick<EnterpriseGithubRequest, 'repo' | 'path' | 'branch'>,
  fetchImpl: GithubFetch = (url, init) => fetch(url, init as RequestInit) as any,
): Promise<EnterpriseGithubResult> {
  const target = validateTarget(request.repo, request.path);
  if ('error' in target) return { ok: false, error: target.error };
  try {
    const token = await auth.token();
    if (!token) return { ok: false, error: '请先登录 GitHub 账号' };
    const response = await fetchImpl(apiUrl(target.repo, target.path, request.branch), { headers: headers(token) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: githubError(response.status, data) };
    if (data?.type !== 'file' || typeof data?.content !== 'string') return { ok: false, error: 'GitHub 数据文件不是普通文件' };
    let content = '';
    try { content = Buffer.from(data.content.replace(/\s/g, ''), 'base64').toString('utf8'); } catch { return { ok: false, error: 'GitHub 数据文件编码无效' }; }
    return { ok: true, content, sha: typeof data.sha === 'string' ? data.sha : undefined, url: data.html_url, branch: request.branch };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '无法连接 GitHub' };
  }
}

export async function pushGithubSnapshot(
  auth: { token: () => Promise<string> },
  request: Required<Pick<EnterpriseGithubRequest, 'repo' | 'path'>> & Omit<EnterpriseGithubRequest, 'repo' | 'path'>,
  fetchImpl: GithubFetch = (url, init) => fetch(url, init as RequestInit) as any,
): Promise<EnterpriseGithubResult> {
  const target = validateTarget(request.repo, request.path);
  if ('error' in target) return { ok: false, error: target.error };
  if (typeof request.content !== 'string' || request.content.length > 8 * 1024 * 1024) {
    return { ok: false, error: '数据快照为空或超过 GitHub 8 MB 限制' };
  }
  try {
    const token = await auth.token();
    if (!token) return { ok: false, error: '请先登录 GitHub 账号' };
    let sha = request.sha;
    if (!sha) {
      const current = await fetchImpl(apiUrl(target.repo, target.path, request.branch), { headers: headers(token) });
      if (current.ok) {
        const existing = await current.json().catch(() => ({}));
        if (typeof existing?.sha === 'string') sha = existing.sha;
      } else if (current.status !== 404) {
        const detail = await current.json().catch(() => ({}));
        return { ok: false, error: githubError(current.status, detail) };
      }
    }
    const body = {
      message: (typeof request.message === 'string' && request.message.trim() ? request.message.trim() : 'Update ConeCode enterprise snapshot').slice(0, 200),
      content: Buffer.from(request.content, 'utf8').toString('base64'),
      ...(request.branch ? { branch: request.branch } : {}),
      ...(sha ? { sha } : {}),
    };
    const response = await fetchImpl(apiUrl(target.repo, target.path), { method: 'PUT', headers: { ...headers(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: githubError(response.status, data) };
    return { ok: true, sha: data?.content?.sha, url: data?.content?.html_url, branch: request.branch };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '无法连接 GitHub' };
  }
}

