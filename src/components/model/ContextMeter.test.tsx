import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AIModel, Message } from '../../types';

vi.mock('../../stores/theme.store', () => ({ useThemeStore: vi.fn() }));
vi.mock('../../stores', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores')>();
  // Read the arranged state instead of Zustand's initial SSR snapshot.
  const snapshot = (store: any) => Object.assign((selector?: any) => selector ? selector(store.getState()) : store.getState(), store);
  return {
    ...stores,
    useChatStore: snapshot(stores.useChatStore),
    useLanguageStore: snapshot(stores.useLanguageStore),
    useModelStore: snapshot(stores.useModelStore),
    useProviderStore: snapshot(stores.useProviderStore),
    useSettingsStore: snapshot(stores.useSettingsStore),
    useWorkspaceStore: snapshot(stores.useWorkspaceStore),
  };
});

import ContextMeter from './ContextMeter';
import { useChatStore, useLanguageStore, useModelStore, useProviderStore } from '../../stores';

const model: AIModel = {
  id: 'gpt-5', name: 'GPT-5', providerId: 'p1', supportsText: true, supportsVision: true,
  supportsImageGeneration: false, supportsAudioInput: false, supportsAudioOutput: false,
  supportsFunctionCalling: true, supportsReasoning: true, contextWindow: 16_000,
  maxOutputTokens: 4_096, enabled: true,
};

function message(id: string, role: Message['role'], content: string, options: Partial<Message> = {}): Message {
  return { id, role, content, conversationId: 'chat', createdAt: 0, ...options };
}

describe('ContextMeter', () => {
  beforeEach(() => {
    useLanguageStore.getState().setLocale('en');
    useChatStore.setState({ activeConversationId: 'chat', streamingRuns: {} });
    useModelStore.setState({ models: new Map([['p1', [model]]]), selectedModelId: model.id, selectedProviderId: 'p1' });
    useProviderStore.setState({ providers: [{
      id: 'p1', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '',
      defaultModel: model.id, enabled: true, timeout: 1_000, createdAt: 0, updatedAt: 0,
    }] });
  });

  it('shows room remaining after earlier command logs are elided from the request', () => {
    useChatStore.setState({ messages: [
      message('first-task', 'user', 'Run the tests.'),
      ...Array.from({ length: 20 }, (_, index) => message(`log-${index}`, 'user', 'x'.repeat(4_000), { isToolResult: true })),
      message('next-task', 'user', 'Continue.'),
    ] });

    expect(renderToStaticMarkup(<ContextMeter />)).toMatch(/title="[1-9]\d*% context left"/);
  });

  it('counts an image attachment as an image and omits display-only reasoning', () => {
    const image = `data:image/png;base64,${'A'.repeat(80_000)}`;
    useChatStore.setState({ messages: [
      message('image', 'user', `![Screenshot](${image})`, { images: [image] }),
      message('reply', 'assistant', 'Reviewed.', { reasoning_content: 'x'.repeat(80_000) }),
    ] });

    expect(renderToStaticMarkup(<ContextMeter />)).toMatch(/title="9\d% context left"/);
  });
});
