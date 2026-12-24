import { ipcMain, net } from 'electron';

export interface EnterpriseRemoteRequestPayload {
  url: string;
  method?: 'GET' | 'POST';
  token?: string;
  body?: unknown;
}

export interface EnterpriseRemoteResponse {
  ok: boolean;
  status: number;
  data?: unknown;
  error?: string;
}

type FetchLike = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

/** Validates URL, method and size so the renderer cannot use this as an arbitrary proxy. */
export async function performEnterpriseRemoteRequest(
  payload: unknown,
  fetchImpl?: FetchLike,
): Promise<EnterpriseRemoteResponse> {
  try {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, status: 400, error: '无效的请求参数' };
    }
    const input = payload as EnterpriseRemoteRequestPayload;
    if (typeof input.url !== 'string' || input.url.length > 2048) {
      return { ok: false, status: 400, error: '无效的服务器地址' };
    }
    const parsed = new URL(input.url);
    const isLoopbackHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
      return { ok: false, status: 400, error: '远端地址必须使用 HTTPS（本机调试可用 localhost HTTP）' };
    }
    const method = input.method === 'POST' ? 'POST' : input.method === 'GET' ? 'GET' : null;
    if (!method) return { ok: false, status: 400, error: '不支持的请求方法' };
    const token = typeof input.token === 'string' && input.token.length <= 4096 ? input.token : '';
    const bodyText = input.body !== undefined ? JSON.stringify(input.body) : undefined;
    if (bodyText && bodyText.length > 4 * 1024 * 1024) {
      return { ok: false, status: 413, error: '请求内容过大' };
    }
    const doFetch: FetchLike = fetchImpl || ((u, init) => net.fetch(u, { ...init, bypassCustomProtocolHandlers: true }));
    const response = await doFetch(input.url, {
      method,
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        ...(bodyText ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(bodyText !== undefined ? { body: bodyText } : {}),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await response.text();
    if (text.length > 8 * 1024 * 1024) return { ok: false, status: response.status, error: '服务器响应过大' };
    try {
      const data = JSON.parse(text) as unknown;
      return { ok: response.ok, status: response.status, data };
    } catch {
      return { ok: false, status: response.status, error: '服务器未返回 JSON，请确认地址指向 account.agibase.dev' };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, status: 0, error: `无法连接远端服务器：${reason}` };
  }
}

export function registerEnterpriseRemoteIpc(): void {
  ipcMain.handle('enterprise:remote-request', (_event, payload: unknown) => performEnterpriseRemoteRequest(payload));
}
