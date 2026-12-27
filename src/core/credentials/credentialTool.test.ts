import { describe, it, expect } from 'vitest';
import { runCredentialListTool, runCredentialGetTool, type CredentialToolClient } from './credentialTool';
import { BUILTIN_TOOLS, buildToolset, validateToolArgs, renderPromptToolList } from '../tools/definitions';
import { toolCallToAction, extractFileActions } from '../../stores/chat.store';
import type { CredentialSummary } from '../../../electron/credentialVault';

const summary = (over: Partial<CredentialSummary> & Pick<CredentialSummary, 'id' | 'name'>): CredentialSummary => ({
  category: 'server', host: '', port: '', username: '', url: '', notes: '', hasPassword: true,
  allowAi: true, createdAt: 1, updatedAt: 1, ...over,
});

function makeClient(items: CredentialSummary[]): CredentialToolClient & { requested: string[] } {
  const requested: string[] = [];
  return {
    requested,
    async listForAi(query?: string) {
      const q = (query || '').toLowerCase();
      return items.filter((it) => !q || `${it.name} ${it.host} ${it.username}`.toLowerCase().includes(q));
    },
    async getForAi(id: string) {
      requested.push(id);
      const found = items.find((it) => it.id === id);
      if (!found || !found.allowAi) return { ok: false as const, error: 'not authorized' };
      return {
        ok: true as const,
        credential: { ...found, password: 'PlainPass123' },
      };
    },
  };
}

describe('credential AI tools', () => {
  it('registers tools in native and prompt catalogs with proper mode gating', () => {
    expect(BUILTIN_TOOLS.some((t) => t.name === 'credential_list')).toBe(true);
    expect(BUILTIN_TOOLS.some((t) => t.name === 'credential_get')).toBe(true);

    const all = buildToolset({}).map((t) => t.name);
    expect(all).toContain('credential_list');
    expect(all).toContain('credential_get');

    const plan = buildToolset({ planMode: true }).map((t) => t.name);
    expect(plan).toContain('credential_list');
    expect(plan).not.toContain('credential_get');

    const chat = buildToolset({ isChatMode: true }).map((t) => t.name);
    expect(chat).not.toContain('credential_list');
    expect(chat).not.toContain('credential_get');

    expect(validateToolArgs('credential_get', { id: 'abc' })).toBeNull();
    expect(validateToolArgs('credential_get', { id: 123 })).not.toBeNull();
    expect(validateToolArgs('credential_list', { query: 'ssh' })).toBeNull();
    expect(renderPromptToolList()).toContain('credential_get');

    expect(toolCallToAction({ name: 'credential_get', arguments: { id: 'c1' } }))
      .toEqual({ action: expect.objectContaining({ action: 'credential_get', id: 'c1' }) });
    const parsed = extractFileActions('```json\n{"action":"credential_list","query":"prod"}\n```');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ action: 'credential_list', query: 'prod' });
  });

  it('lists authorized metadata without ever exposing passwords', async () => {
    const client = makeClient([
      summary({ id: 'c1', name: 'Prod', host: '10.0.0.1', username: 'root' }),
    ]);
    const out = await runCredentialListTool(client, { query: '10.0.0' });
    expect(out).toContain('id: c1');
    expect(out).toContain('host/ip: 10.0.0.1');
    expect(out).not.toContain('PlainPass123');
    expect(out).not.toContain('password: ');
  });

  it('retrieves password by id or unique query, and asks for id when ambiguous', async () => {
    const client = makeClient([
      summary({ id: 'c1', name: 'Prod Web', host: '10.0.0.1', username: 'root' }),
      summary({ id: 'c2', name: 'Prod DB', host: '10.0.0.2', username: 'pg' }),
    ]);

    const byQuery = await runCredentialGetTool(client, { query: 'Prod Web' });
    expect(byQuery).toContain('password: PlainPass123');
    expect(byQuery).toContain('host/ip: 10.0.0.1');

    const ambiguous = await runCredentialGetTool(client, { query: 'Prod' });
    expect(ambiguous).toContain('Multiple credentials matched');
    expect(ambiguous).toContain('c1');
    expect(ambiguous).toContain('c2');
    expect(ambiguous).not.toContain('PlainPass123');

    const byId = await runCredentialGetTool(client, { id: 'c2' });
    expect(byId).toContain('username: pg');
    expect(byId).toContain('password: PlainPass123');
    expect(client.requested).toEqual(['c1', 'c2']);

    expect(await runCredentialGetTool(client, {})).toContain('needs "id"');
    expect(await runCredentialGetTool(client, { id: 'nope' })).toContain('Error:');
  });
});
