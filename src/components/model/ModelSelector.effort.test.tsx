import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useChatStore, useLanguageStore, useModelStore } from '../../stores';
import ModelSelector from './ModelSelector';

vi.mock('../../stores/theme.store', () => ({ useThemeStore: () => ({ resolved: 'dark' }) }));
vi.mock('./ModeSwitch', () => ({ default: () => null }));
vi.mock('../../stores', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores')>();
  const snapshot = (store: any) => Object.assign((selector?: any) => selector ? selector(store.getState()) : store.getState(), store);
  return { ...stores, useChatStore: snapshot(stores.useChatStore), useModelStore: snapshot(stores.useModelStore),
    useLanguageStore: snapshot(stores.useLanguageStore), useThemeStore: () => ({ resolved: 'dark' }) };
});

describe('Thinking intensity selector', () => {
  it.each(['conecode-free', 'custom'])('allows chat models without capability metadata on %s', (providerId) => {
    const model = { id: 'unknown', name: 'New model', providerId, supportsText: true, supportsReasoning: false,
      supportsVision: false, supportsFunctionCalling: false, supportsAudioInput: false, supportsAudioOutput: false,
      supportsImageGeneration: false, enabled: true, contextWindow: 4096, maxOutputTokens: 1024 };
    useModelStore.setState({ selectedModelId: model.id, selectedProviderId: providerId, models: new Map([[providerId, [model]]]) });
    const { t } = useLanguageStore.getState();
    for (const [value, label] of [['auto', 'effortAutoShort'], ['low', 'effortFast'], ['medium', 'effortBalanced'], ['high', 'effortDeep']] as const) {
      useChatStore.getState().setReasoningEffort(value);
      const html = renderToStaticMarkup(<ModelSelector />);
      expect(html).toContain('aria-label="' + t('thinkingEffort') + '"');
      expect(html).toContain('>' + t(label) + '</span>');
    }
    useModelStore.setState({ selectedModelId: null });
    expect(renderToStaticMarkup(<ModelSelector />)).not.toContain(t('thinkingEffort'));
  });

  it('keeps effort left of the model trigger so the model selector sits next to send', () => {
    const model = { id: 'order-check', name: 'Order model', providerId: 'custom', supportsText: true, supportsReasoning: true,
      supportsVision: false, supportsFunctionCalling: false, supportsAudioInput: false, supportsAudioOutput: false,
      supportsImageGeneration: false, enabled: true, contextWindow: 4096, maxOutputTokens: 1024 };
    useModelStore.setState({ selectedModelId: model.id, selectedProviderId: 'custom', models: new Map([['custom', [model]]]) });
    const html = renderToStaticMarkup(<ModelSelector />);
    const { t } = useLanguageStore.getState();
    expect(html).toContain('composer-model-trigger');
    expect(html.indexOf(t('thinkingEffort'))).toBeLessThan(html.indexOf('composer-model-trigger'));
    useModelStore.setState({ selectedModelId: null });
  });
});
