import { describe, expect, it, vi } from 'vitest';

vi.mock('../../stores', () => ({ useWorkspaceStore: { getState: () => ({ rootPath: '' }), }, }));
import { applyRemoteAccountMetadata, type RemoteTeamModel } from './remoteSync';
import { syncDistributedModelsToProviders } from './useEnterpriseSession';
import { useProviderStore } from '../../stores/provider.store';

describe('remote account refresh metadata', () => {
  it('refreshes the display name used by derived avatars and keeps accountId separate', () => {
    const current = {
      baseUrl: 'https://account.example.com',
      email: 'old@example.com',
      token: 'token',
      userName: 'Old Name',
      userId: 'old-user',
      accountId: 'old-account',
    };
    const next = applyRemoteAccountMetadata(current, {
      id: 'new-user',
      email: 'new@example.com',
      name: 'New Name',
      accountId: 'new-account',
      role: 'member',
    });

    expect(next.userName).toBe('New Name');
    expect(next.userId).toBe('new-user');
    expect(next.accountId).toBe('new-account');
    expect(next.email).toBe('new@example.com');
    expect(applyRemoteAccountMetadata(next, {
      id: 'new-user',
      email: 'new@example.com',
      name: 'New Name',
      accountId: 'new-account',
      role: 'member',
    })).toBe(next);
  });
});

describe('distributed model provider hydration', () => {
  it('updates a marked provider with the shared URL, key and model without duplicating it', async () => {
    const update = vi.fn(async (_id: string, config: any) => ({ id: 'local-1', ...config }));
    const list = vi.fn(async () => [{
      id: 'local-1', sharedModelId: 'shared-1', name: '旧名称', type: 'custom', baseUrl: 'https://old.example',
      apiKey: 'old-key', defaultModel: 'old-model', timeout: 60000, enabled: true, createdAt: 0, updatedAt: 0,
    }]);
    const modelList = vi.fn(async () => []);
    vi.stubGlobal('window', {
      electronAPI: {
        provider: { list, create: vi.fn(), update, delete: vi.fn() },
        model: { list: modelList },
      },
    });
    const model: RemoteTeamModel = {
      id: 'shared-1', name: '团队 GPT', provider: 'openai', model: 'gpt-4.1',
      endpoint: 'https://api.example/v1', apiKey: 'shared-secret', enabled: true, assignedUserIds: [], updatedAt: 1,
    };

    await syncDistributedModelsToProviders([model]);

    expect(update).toHaveBeenCalledWith('local-1', expect.objectContaining({
      name: '团队 GPT', type: 'openai', baseUrl: 'https://api.example/v1', apiKey: 'shared-secret',
      defaultModel: 'gpt-4.1', sharedModelId: 'shared-1', enabled: true,
    }));
    expect(modelList).toHaveBeenCalledWith('local-1');
  });
});

describe('distributed model provider lifecycle', () => {
  it('creates, updates and revokes providers from the visible model distribution', async () => {
    const records: any[] = [];
    const calls = { create: [] as any[], update: [] as any[], delete: [] as string[] };
    const providerApi = {
      list: vi.fn(async () => records.map((item) => ({ ...item }))),
      create: vi.fn(async (config: any) => {
        const provider = { ...config, id: `provider-${records.length + 1}`, createdAt: 1, updatedAt: 1 };
        records.push(provider);
        calls.create.push(config);
        return provider;
      }),
      update: vi.fn(async (id: string, config: any) => {
        const index = records.findIndex((item) => item.id === id);
        const provider = { ...records[index], ...config, id, updatedAt: 2 };
        records[index] = provider;
        calls.update.push({ id, config });
        return provider;
      }),
      delete: vi.fn(async (id: string) => {
        calls.delete.push(id);
        const index = records.findIndex((item) => item.id === id);
        if (index >= 0) records.splice(index, 1);
        return true;
      }),
    };
    (globalThis as any).window = {
      electronAPI: {
        provider: providerApi,
        model: { list: vi.fn(async () => []) },
      },
    };
    useProviderStore.setState({ providers: [], activeProviderId: null, loading: false, error: null });
    const model = {
      id: 'model-shared-1', workspaceId: '', name: '团队评审', provider: 'openai', model: 'gpt-4.1',
      endpoint: 'https://gateway.example/v1', apiKey: 'sk-shared-1', enabled: true, assignedUserIds: [], updatedAt: 1,
    };

    await syncDistributedModelsToProviders([model]);
    expect(calls.create[0]).toMatchObject({
      name: '团队评审', type: 'openai', baseUrl: 'https://gateway.example/v1', apiKey: 'sk-shared-1', defaultModel: 'gpt-4.1', sharedModelId: 'model-shared-1',
    });
    expect(records).toHaveLength(1);

    await syncDistributedModelsToProviders([{ ...model, endpoint: 'https://gateway.example/v2', apiKey: 'sk-shared-2', updatedAt: 2 }]);
    expect(calls.update[0]).toMatchObject({ id: 'provider-1', config: { baseUrl: 'https://gateway.example/v2', apiKey: 'sk-shared-2' } });
    expect(records[0].apiKey).toBe('sk-shared-2');

    await syncDistributedModelsToProviders([]);
    expect(calls.delete).toEqual(['provider-1']);
    expect(records).toHaveLength(0);
  });
});
