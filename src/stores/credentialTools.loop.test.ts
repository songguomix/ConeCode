import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { useChatStore, resetNativeToolFallback } from './chat.store';
import { useModelStore } from './model.store';
import { useSettingsStore } from './settings.store';
import { useWorkspaceStore } from './workspace.store';
import { useMemoryStore } from './memory.store';
import { useCodeChangesStore } from './codeChanges.store';
import { useComputerStore } from './computer.store';
import type { AIModel } from '../types';

const model: AIModel = {
  id: 'gpt-test', name: 'GPT Test', providerId: 'p1',
  supportsText: true, supportsVision: false, supportsImageGeneration: false,
  supportsAudioInput: false, supportsAudioOutput: false,
  supportsFunctionCalling: true, supportsReasoning: false,
  contextWindow: 128000, maxOutputTokens: 8192, enabled: true,
};

const toolCall = (name: string, args: Record<string, unknown>, id: string) => ({
  choices: [{
    message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    finish_reason: 'tool_calls',
  }],
});
const textResponse = (content: string) => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

describe('credential tools in the agent tool loop', () => {
  let streamCalls: any[];
  let queued: any[];

  beforeEach(() => {
    streamCalls = [];
    queued = [];
    (globalThis as any).window = {
      electronAPI: {
        chat: {
          stream: async (params: any) => {
            streamCalls.push(params);
            return queued.shift() ?? textResponse('done');
          },
          stop: async () => true,
        },
        message: { create: async (m: any) => m, editAndTruncate: vi.fn(), delete: async () => true, list: async () => [] },
        conversation: {
          create: async (d: any) => ({ id: 'conv1', title: 'New Chat', ...d, createdAt: 0, updatedAt: 0 }),
          update: async () => {}, list: async () => [],
        },
        app: { getSystemInfo: async () => ({ platform: 'darwin' }) },
      },
    };

    resetNativeToolFallback();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    useModelStore.setState({ models: new Map([['p1', [model]]]), selectedModelId: 'gpt-test' });
    useSettingsStore.setState({ toolCallMode: 'native', approvalMode: 'suggest', autoIncludeFileContext: false });
    useWorkspaceStore.setState({ rootPath: '/proj', mcpTools: [], contextFiles: [], selectedFile: null, fileContent: null, agentsMd: null });
    useChatStore.setState({
      messages: [],
      conversations: [{ id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 }],
      activeConversationId: 'conv1',
      isStreaming: false,
      planMode: false,
      error: null,
      messageEdits: {},
      streamingRuns: {},
    });
    useMemoryStore.setState({ entries: [], enabled: false, extracting: false, loaded: true });
    useCodeChangesStore.setState({ changes: [] });
    useComputerStore.setState({ enabled: false, target: null, targetRevision: 0, frameId: null, lastShot: null, activity: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lets AI list authorized credentials and retrieve a password via tools', async () => {
    const listForAi = vi.fn(async () => [{
      id: 'cred-1', name: '示例服务器', category: 'server' as const, host: '192.0.2.24', port: '22',
      username: 'demo-user', url: '', notes: '', hasPassword: true, allowAi: true, createdAt: 1, updatedAt: 1,
    }]);
    const getForAi = vi.fn(async () => ({
      ok: true as const,
      credential: {
        id: 'cred-1', name: '示例服务器', category: 'server' as const, host: '192.0.2.24', port: '22',
        username: 'demo-user', password: '{{SECRET_2snr4h53}}', url: '', notes: '', allowAi: true, createdAt: 1, updatedAt: 1,
      },
    }));
    window.electronAPI.credentials = {
      listForAi,
      getForAi,
      list: async () => ({ items: [], encrypted: true }),
      get: async () => null,
      save: async () => { throw new Error('unused'); },
      remove: async () => ({ ok: false }),
    };

    queued = [
      toolCall('credential_list', { query: '示例' }, 'call_list'),
      toolCall('credential_get', { id: 'cred-1' }, 'call_get'),
      textResponse('已连接服务器完成检查。'),
    ];
    await useChatStore.getState().sendMessage('登录示例服务器帮我检查负载', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(3);
    expect(listForAi).toHaveBeenCalledWith('示例');
    expect(getForAi).toHaveBeenCalledWith('cred-1');

    // Round 2 model context gets metadata (with host/ip) but NOT the password yet.
    const round2 = JSON.stringify(streamCalls[1].messages);
    expect(round2).toContain('192.0.2.24');
    expect(round2).not.toContain('{{SECRET_2snr4h53}}');

    // Round 3 model context gets the password so the model can use it for login.
    const round3 = JSON.stringify(streamCalls[2].messages);
    expect(round3).toContain('password: {{SECRET_2snr4h53}}');
    expect(round3).toContain('Do not echo the password in your final reply');
  });
});
