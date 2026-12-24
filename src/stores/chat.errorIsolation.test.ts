import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useChatStore, selectConversationError, resetNativeToolFallback } from './chat.store';
import { useModelStore } from './model.store';
import { useSettingsStore } from './settings.store';
import { useWorkspaceStore } from './workspace.store';
import type { AIModel, Conversation } from '../types';

const model: AIModel = {
  id: 'gpt-test', name: 'GPT Test', providerId: 'p1',
  supportsText: true, supportsVision: false, supportsImageGeneration: false,
  supportsAudioInput: false, supportsAudioOutput: false,
  supportsFunctionCalling: true, supportsReasoning: false,
  contextWindow: 128000, maxOutputTokens: 8192, enabled: true,
};

const conv = (id: string): Conversation => ({
  id, title: id, providerId: 'p1', modelId: 'gpt-test',
  rootPath: null, isChatMode: true, createdAt: 1, updatedAt: 1,
});

beforeEach(() => {
  (globalThis as any).window = {
    electronAPI: {
      chat: { stream: vi.fn(async () => ({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })), stop: vi.fn(async () => true) },
      message: { create: vi.fn(async (m: any) => m), list: vi.fn(async () => []), delete: vi.fn(async () => true) },
      conversation: { update: vi.fn(async () => {}), list: vi.fn(async () => []), create: vi.fn(async (d: any) => ({ ...d, id: 'new', createdAt: 1, updatedAt: 1 })) },
      notification: { show: vi.fn(async () => true) },
      fs: { readFile: async () => null, writeFile: async () => true, readDir: async () => [], exists: async () => false, createDir: async () => true, stat: async () => ({ size: 1, isDirectory: false, isFile: true }) },
      app: { getSystemInfo: async () => ({ platform: 'darwin' }) },
    },
  };
  resetNativeToolFallback();
  useModelStore.setState({ models: new Map([['p1', [model]]]), selectedModelId: 'gpt-test' });
  useSettingsStore.setState({ toolCallMode: 'auto', approvalMode: 'suggest', autoIncludeFileContext: false });
  useWorkspaceStore.setState({ rootPath: null, mcpTools: [], contextFiles: [], selectedFile: null, fileContent: null, agentsMd: null });
  useChatStore.setState({
    conversations: [conv('conv-a'), conv('conv-b')],
    activeConversationId: 'conv-b',
    messages: [],
    streamingRuns: {},
    queuedMessages: {},
    messageEdits: {},
    isStreaming: false,
    error: null,
    errorConversationId: null,
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('conversation-scoped chat errors', () => {
  it('does not show conversation A failure in conversation B or clear it while B is active', async () => {
    let rejectStream!: (err: Error) => void;
    const streamFailed = new Promise<never>((_, reject) => { rejectStream = reject; });
    vi.mocked(window.electronAPI.chat.stream).mockImplementationOnce(() => streamFailed);

    // A starts while active, then the user switches to B before the request fails.
    useChatStore.setState({ activeConversationId: 'conv-a' });
    const runA = useChatStore.getState().continueGeneration('conv-a');
    await vi.waitFor(() => expect(window.electronAPI.chat.stream).toHaveBeenCalledTimes(1));
    await useChatStore.getState().setActiveConversation('conv-b');

    rejectStream(new Error('401 Invalid API key from conversation A'));
    await runA;

    const afterFailure = useChatStore.getState();
    expect(afterFailure.activeConversationId).toBe('conv-b');
    expect(afterFailure.error).toContain('conversation A');
    expect(afterFailure.errorConversationId).toBe('conv-a');
    expect(selectConversationError(afterFailure, 'conv-b')).toBeNull();
    expect(selectConversationError(afterFailure, 'conv-a')).toContain('conversation A');

    // Dismissing/clearing on B must not wipe A's unseen error.
    afterFailure.clearError();
    expect(useChatStore.getState().errorConversationId).toBe('conv-a');

    await useChatStore.getState().setActiveConversation('conv-a');
    const backOnA = useChatStore.getState();
    expect(selectConversationError(backOnA, backOnA.activeConversationId)).toContain('conversation A');
    backOnA.clearError();
    expect(useChatStore.getState().error).toBeNull();
    expect(useChatStore.getState().errorConversationId).toBeNull();
  });

  it('never attributes one conversation error to another selected conversation', () => {
    useChatStore.setState({ error: 'quota exceeded for A', errorConversationId: 'conv-a' });
    const state = useChatStore.getState();
    expect(selectConversationError(state, 'conv-a')).toBe('quota exceeded for A');
    expect(selectConversationError(state, 'conv-b')).toBeNull();
    expect(selectConversationError(state, null)).toBeNull();
  });
});
