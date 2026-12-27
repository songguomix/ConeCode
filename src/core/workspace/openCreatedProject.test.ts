import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openCreatedProject } from './activateView';
import { useChatStore } from '../../stores/chat.store';
import { useUIStore } from '../../stores/ui.store';
import { useWorkspaceStore } from '../../stores/workspace.store';
import { useModelStore } from '../../stores/model.store';
import { useMemoryV2Store } from '../../stores/memoryV2.store';
import type { Conversation, Message } from '../../types';

let created: Conversation[];
let counts: Record<string, number>;
let messagesByConv: Record<string, Message[]>;
let dirAvailable: Record<string, boolean>;

function installStubs() {
  created = [];
  counts = {};
  messagesByConv = {};
  dirAvailable = { '/proj-a': true, '/proj-b': true };
  (globalThis as any).window = {
    electronAPI: {
      conversation: {
        create: vi.fn(async (data: any) => {
          const conv: Conversation = {
            id: `new-${created.length + 1}`,
            title: 'New Chat',
            createdAt: 0,
            updatedAt: 0,
            ...data,
          };
          created.push(conv);
          return conv;
        }),
        update: vi.fn(async () => undefined),
      },
      message: {
        list: vi.fn(async (id: string) => messagesByConv[id] ?? []),
        counts: vi.fn(async () => counts),
      },
      fs: {
        stat: vi.fn(async (path: string) => {
          const root = Object.keys(dirAvailable).find((r) => path === r || path.startsWith(`${r}/`));
          return { isDirectory: root ? dirAvailable[root] : true, isFile: false };
        }),
        readDir: vi.fn(async () => []),
        readFile: vi.fn(async () => null),
      },
      mcp: { reload: vi.fn(async () => []) },
      app: { getSystemInfo: vi.fn(async () => ({ platform: 'darwin', homedir: '/home/u' })) },
    },
  };
}

const blankWork = (id: string, rootPath: string, updatedAt = 1): Conversation => ({
  id,
  title: 'New Chat',
  providerId: 'p1',
  modelId: 'm1',
  rootPath,
  isChatMode: false,
  createdAt: updatedAt,
  updatedAt,
});

const userMessage = (conversationId: string): Message => ({
  id: `m-${conversationId}`,
  conversationId,
  role: 'user',
  content: 'hello',
  createdAt: 1,
});

beforeEach(() => {
  installStubs();
  useChatStore.setState({
    conversations: [],
    activeConversationId: null,
    messages: [],
    isStreaming: false,
    streamingRuns: {},
    queuedMessages: {},
    messageEdits: {},
    workspaceSnapshots: new Map(),
    agentMode: 'standard',
    error: null,
  });
  useUIStore.setState({ viewMode: 'chat' });
  useWorkspaceStore.setState({ rootPath: null, files: [], extraRoots: [] });
  useModelStore.setState({ models: new Map(), selectedModelId: null, selectedProviderId: null });
  useMemoryV2Store.setState({ active: false, initialized: true });
});

describe('openCreatedProject (new workspace auto-starts a conversation)', () => {
  it('creates and activates a conversation bound to the new workspace folder', async () => {
    await openCreatedProject('/proj-a');

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ rootPath: '/proj-a', isChatMode: false });
    expect(useChatStore.getState().activeConversationId).toBe(created[0].id);
    expect(useChatStore.getState().messages).toEqual([]);
    expect(useWorkspaceStore.getState().rootPath).toBe('/proj-a');
    expect(useUIStore.getState().viewMode).toBe('work');
  });

  it('reuses an existing unused blank conversation instead of creating a second one', async () => {
    useChatStore.setState({
      conversations: [blankWork('blank', '/proj-a', 2)],
      activeConversationId: null,
      messages: [],
    });
    counts = { blank: 0 };

    await openCreatedProject('/proj-a');

    expect(created).toHaveLength(0);
    expect(useChatStore.getState().conversations).toHaveLength(1);
    expect(useChatStore.getState().activeConversationId).toBe('blank');
    expect(useWorkspaceStore.getState().rootPath).toBe('/proj-a');
  });

  it('continues using the already-active blank conversation for that workspace', async () => {
    useChatStore.setState({
      conversations: [blankWork('active-blank', '/proj-a')],
      activeConversationId: 'active-blank',
      messages: [],
    });
    counts = { 'active-blank': 0 };

    await openCreatedProject('/proj-a');

    expect(created).toHaveLength(0);
    expect(useChatStore.getState().activeConversationId).toBe('active-blank');
  });

  it('creates a fresh conversation when every conversation in that folder was used', async () => {
    const used = { ...blankWork('used', '/proj-a'), title: 'Build feature' };
    useChatStore.setState({
      conversations: [used],
      activeConversationId: null,
      messages: [],
    });
    counts = { used: 1 };
    messagesByConv.used = [userMessage('used')];

    await openCreatedProject('/proj-a');

    expect(created).toHaveLength(1);
    expect(useChatStore.getState().activeConversationId).toBe(created[0].id);
    expect(useChatStore.getState().conversations[0].id).not.toBe('used');
  });

  it('rejects when the workspace folder cannot be opened so the dialog stays open', async () => {
    dirAvailable['/proj-a'] = false;

    await expect(openCreatedProject('/proj-a')).rejects.toThrow();
  });

  it('opens several selected folders together as ONE multi-root workspace conversation', async () => {
    await openCreatedProject(['/proj-a', '/proj-b', '/proj-c']);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ rootPath: '/proj-a', extraRoots: ['/proj-b', '/proj-c'], isChatMode: false });
    expect(useChatStore.getState().activeConversationId).toBe(created[0].id);
    expect(useChatStore.getState().conversations).toHaveLength(1);
    expect(useWorkspaceStore.getState().rootPath).toBe('/proj-a');
    expect(useWorkspaceStore.getState().extraRoots.map((r) => r.path)).toEqual(['/proj-b', '/proj-c']);
    expect(useUIStore.getState().viewMode).toBe('work');
  });

  it('binds multiple folders onto a reused blank conversation without opening another one', async () => {
    useChatStore.setState({
      conversations: [blankWork('blank', '/proj-a', 2)],
      activeConversationId: null,
      messages: [],
    });
    counts = { blank: 0 };

    await openCreatedProject(['/proj-a', '/proj-b']);

    expect(created).toHaveLength(0);
    expect(useChatStore.getState().activeConversationId).toBe('blank');
    expect(useChatStore.getState().conversations).toHaveLength(1);
    expect(useChatStore.getState().conversations[0].extraRoots).toEqual(['/proj-b']);
    expect(useWorkspaceStore.getState().rootPath).toBe('/proj-a');
    expect(useWorkspaceStore.getState().extraRoots.map((r) => r.path)).toEqual(['/proj-b']);
  });

  it('deduplicates repeated folders and skips nested folders that would double-list files', async () => {
    await openCreatedProject(['/proj-a/', '/proj-a', '/proj-a/nested']);

    expect(useWorkspaceStore.getState().rootPath).toBe('/proj-a');
    expect(useWorkspaceStore.getState().extraRoots).toEqual([]);
  });

  it('rejects when an extra folder cannot be mounted so the dialog stays open', async () => {
    dirAvailable['/proj-b'] = false;

    await expect(openCreatedProject(['/proj-a', '/proj-b'])).rejects.toThrow();
  });
});
