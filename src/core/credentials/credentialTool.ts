import type { CredentialEntry, CredentialSummary } from '../../../electron/credentialVault';

// Renderer-side execution for the AI-facing `credential_list` and
// `credential_get` tools. Kept separate from chat.store so tests can run the
// full formatting / matching logic against a stubbed IPC client.

export interface CredentialToolClient {
  listForAi(query?: string): Promise<CredentialSummary[]>;
  getForAi(id: string): Promise<{ ok: true; credential: CredentialEntry } | { ok: false; error: string }>;
}

function formatSummary(item: CredentialSummary): string {
  const parts = [
    `id: ${item.id}`,
    `name: ${item.name}`,
    `category: ${item.category}`,
    item.host ? `host/ip: ${item.host}` : '',
    item.port ? `port: ${item.port}` : '',
    item.username ? `username: ${item.username}` : '',
    item.url ? `url: ${item.url}` : '',
    item.notes ? `notes: ${item.notes}` : '',
    `hasPassword: ${item.hasPassword}`,
  ].filter(Boolean);
  return `- ${parts.join(' | ')}`;
}

export async function runCredentialListTool(
  client: CredentialToolClient | undefined,
  args: { query?: string },
): Promise<string> {
  if (!client) return 'Error: saved credentials are only available in the ConeCode desktop app.';
  const items = await client.listForAi(args.query?.trim() || undefined);
  if (!items.length) {
    return 'No AI-accessible credentials saved. The user can add entries or enable "Allow AI access" under Settings → Passwords (密码凭据).';
  }
  return [
    `Saved credentials available to AI (${items.length}). Call credential_get with an entry's id to retrieve its password:`,
    ...items.map(formatSummary),
  ].join('\n');
}

export async function runCredentialGetTool(
  client: CredentialToolClient | undefined,
  args: { id?: string; query?: string },
): Promise<string> {
  if (!client) return 'Error: saved credentials are only available in the ConeCode desktop app.';
  const id = args.id?.trim();
  let targetId = id;

  if (!targetId) {
    const query = (args.query || '').trim();
    if (!query) return 'Error: credential_get needs "id" (preferred, from credential_list) or "query".';
    const matches = await client.listForAi(query);
    if (!matches.length) {
      return `No AI-accessible credential matched "${query}". Run credential_list to see all available entries, or ask the user to enable "Allow AI access".`;
    }
    if (matches.length > 1) {
      return [
        `Multiple credentials matched "${query}". Call credential_get again with a specific id:`,
        ...matches.slice(0, 10).map(formatSummary),
      ].join('\n');
    }
    targetId = matches[0].id;
  }

  const res = await client.getForAi(targetId);
  if (!res.ok) return `Error: ${res.error}`;
  const c = res.credential;
  return [
    `Credential "${c.name}" (${c.category}):`,
    c.host ? `host/ip: ${c.host}` : '',
    c.port ? `port: ${c.port}` : '',
    c.username ? `username: ${c.username}` : '',
    `password: ${c.password || '(none saved)'}`,
    c.url ? `url: ${c.url}` : '',
    c.notes ? `notes: ${c.notes}` : '',
    'Use these only for the user\'s requested task (login, ssh, API call, etc.). Do not echo the password in your final reply to the user.',
  ].filter(Boolean).join('\n');
}
