import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useLanguageStore, useModelStore, useProviderStore, useUIStore } from '../../stores';
import ModelSelector, { groupModels, resolveSharedModels } from './ModelSelector';
import type { AIModel } from '../../types';
import type { GroupSharedModel } from '../home/enterpriseStore';

vi.mock('../../stores/theme.store', () => ({ useThemeStore: () => ({ resolved: 'dark' }) }));
vi.mock('../../stores', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores')>();
  const snapshot = (store: any) => Object.assign((selector?: any) => selector ? selector(store.getState()) : store.getState(), store);
  return {
    ...stores,
    useChatStore: snapshot(stores.useChatStore),
    useModelStore: snapshot(stores.useModelStore),
    useProviderStore: snapshot(stores.useProviderStore),
    useLanguageStore: snapshot(stores.useLanguageStore),
    useUIStore: snapshot(stores.useUIStore),
    useThemeStore: () => ({ resolved: 'dark' }),
  };
});

const makeModel = (id: string, providerId: string, name = id): AIModel => ({
  id, name, providerId, supportsText: true, supportsReasoning: true,
  supportsVision: true, supportsFunctionCalling: true, supportsAudioInput: false, supportsAudioOutput: false,
  supportsImageGeneration: false, enabled: true, contextWindow: 131072, maxOutputTokens: 8192,
  pricing: { input: 0.2, output: 0.6 },
});

describe('Model selector popup layout and empty card', () => {
  const previousLocale = useLanguageStore.getState().locale;

  beforeEach(() => {
    useLanguageStore.getState().setLocale('zh');
    useUIStore.setState({ modelSelectorOpen: true });
    useModelStore.setState({
      models: new Map(), selectedModelId: null, selectedProviderId: null,
      favorites: [], recentModels: [], loading: false, limitOverrides: {},
    });
    useProviderStore.setState({ providers: [] });
  });

  afterEach(() => {
    useUIStore.setState({ modelSelectorOpen: false });
    useLanguageStore.getState().setLocale(previousLocale);
  });

  it('renders a minimal empty state with one clear message and refresh action, without header/footer clutter', () => {
    const { t } = useLanguageStore.getState();
    const html = renderToStaticMarkup(<ModelSelector />);
    expect(html).toContain('model-selector-popover');
    expect(html).toContain('model-selector-empty');
    expect(html).toContain(t('noModels'));
    expect(html.match(/未找到模型/g)).toHaveLength(1);
    expect(html).toContain('model-selector-search');
    expect(html).not.toContain('rounded-b-2xl');
  });

  it('shows loading placeholders instead of the empty card while models load', () => {
    useModelStore.setState({ loading: true });
    const { t } = useLanguageStore.getState();
    const html = renderToStaticMarkup(<ModelSelector />);
    expect(html).toContain(t('loadingModels'));
    expect(html).toContain('animate-pulse');
    expect(html).not.toContain('model-selector-empty');
  });

  it('renders single-line model items with context and accessible progressive actions', () => {
    const model = makeModel('chat-pro', 'custom', 'Chat Pro');
    useModelStore.setState({ models: new Map([['custom', [model]]]), selectedModelId: model.id, selectedProviderId: 'custom' });
    useProviderStore.setState({ providers: [{ id: 'custom', name: 'Custom API' } as any] });
    const html = renderToStaticMarkup(<ModelSelector />);
    expect(html).toContain('model-selector-item');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('131.1K');
    expect(html).not.toContain('$0.2/$0.6');
    expect(html).toContain('aria-label="编辑上下文长度 · Chat Pro"');
  });

  it('trims search, matches provider names and keeps orphaned provider models visible', () => {
    const official = makeModel('free-1', 'conecode-free');
    const orphan = makeModel('legacy-x', 'removed-provider', 'Legacy X');
    const custom = makeModel('alpha-1', 'custom', 'Alpha One');
    const models = new Map([['conecode-free', [official]], ['removed-provider', [orphan]], ['custom', [custom]]]);
    const providers = [
      { id: 'conecode-free', name: 'Free' },
      { id: 'custom', name: 'Custom API' },
    ];
    const t = (key: string) => key;

    expect(groupModels(models, '  CUSTOM  ', [], [], providers, t).flatMap((g) => g.models)).toEqual([custom]);

    const groups = groupModels(models, '', [], [], providers, t);
    expect(groups.find((g) => g.id === 'provider:removed-provider')?.models).toEqual([orphan]);
    expect(groups.flatMap((g) => g.models)).toHaveLength(3);

    // A provider named like the built-in group must not collide with React keys.
    const sameName = groupModels(
      new Map([['fav-provider', [makeModel('fav-1', 'fav-provider')]]]),
      '', ['fav-1'], [], [{ id: 'fav-provider', name: '收藏' }], () => '收藏',
    );
    expect(new Set(sameName.map((g) => g.id)).size).toBe(sameName.length);
  });

  it('scopes shared models to the active user and keeps unresolved entries visible', () => {
    const local = makeModel('gpt-team', 'custom', 'Team GPT');
    const shared = (patch: Partial<GroupSharedModel>): GroupSharedModel => ({
      id: patch.id || 'shared-1', workspaceId: 'group-a', name: 'Team GPT', provider: 'custom', model: 'gpt-team',
      enabled: true, assignedUserIds: [], updatedAt: 1, ...patch,
    });
    const visible = resolveSharedModels(
      [shared({}), shared({ id: 'shared-2', model: 'missing', name: 'Missing' }), shared({ id: 'hidden', assignedUserIds: ['other'] }), shared({ id: 'disabled', enabled: false })],
      new Map([['custom', [local]]]),
      [{ id: 'custom', name: 'Custom API' }],
      'self',
      '',
    );
    expect(visible).toHaveLength(2);
    expect(visible[0].model).toBe(local);
    expect(visible[1].model).toBeNull();
  });

  it('matches multiple hydrated providers by the shared provider key and model', () => {
    const first = makeModel('gpt-4.1', 'provider-1', 'GPT 4.1');
    const second = makeModel('gpt-4o', 'provider-2', 'GPT 4o');
    const shared = (model: string): GroupSharedModel => ({
      id: model, workspaceId: 'group-a', name: model, provider: 'openai', model,
      enabled: true, assignedUserIds: [], updatedAt: 1,
    });
    const resolved = resolveSharedModels(
      [shared(first.id), shared(second.id)],
      new Map([['provider-1', [first]], ['provider-2', [second]]]),
      [
        { id: 'provider-1', name: 'GPT 4.1', defaultModel: first.id, sharedProviderKey: 'openai' },
        { id: 'provider-2', name: 'GPT 4o', defaultModel: second.id, sharedProviderKey: 'openai' },
      ],
      'self',
      '',
    );
    expect(resolved.map((item) => item.model?.providerId)).toEqual(['provider-1', 'provider-2']);
  });
});
