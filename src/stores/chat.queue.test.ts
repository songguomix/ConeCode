import { useMemoryV2Store } from './memoryV2.store';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useChatStore, resetNativeToolFallback } from './chat.store';
import { useModelStore } from './model.store';
import { useSettingsStore } from './settings.store';
import { useWorkspaceStore } from './workspace.store';
import { useTodosStore } from './todos.store';
import { useMemoryStore } from './memory.store';
import { useCodeChangesStore } from './codeChanges.store';
import type { AIModel } from '../types';

// opencode-style follow-ups: typed mid-run, sent when the turn ends.

let streamCalls: any[];
let queued: any[];
let created: any[];
let transcripts: Record<string, any[]>;

const model: AIModel = {
  id: 'gpt-test', name: 'GPT Test', providerId: 'p1',
  supportsText: true, supportsVision: false, supportsImageGeneration: false,
  supportsAudioInput: false, supportsAudioOutput: false,
  supportsFunctionCalling: true, supportsReasoning: false,
  contextWindow: 128000, maxOutputTokens: 8192, enabled: true,
};

const textResponse = (content: string) => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
const fakeRun = () => ({ content: '', reasoningContent: '', status: 'thinking', toolName: null }) as any;

function installStubs() {
  streamCalls = [];
  queued = [];
  created = [];
  transcripts = {};
  (globalThis as any).window = {
    electronAPI: {
      chat: {
        stream: async (params: any) => {
          streamCalls.push(params);
          return queued.shift() ?? textResponse('done');
        },
        stop: vi.fn(async () => true),
      },
      message: {
        create: async (m: any) => {
          created.push(m);
          (transcripts[m.conversationId] ||= []).push(m);
          return m;
        },
        list: async (id: string) => transcripts[id] || [],
        delete: async () => true,
      },
      conversation: {
        create: async (d: any) => ({ id: 'conv-new', title: 'New Chat', ...d, createdAt: 0, updatedAt: 0 }),
        update: async () => {},
        list: async () => [],
      },
      notification: { show: vi.fn(async () => true) },
      fs: {
        readFile: async () => null,
        writeFile: async () => true,
        readDir: async () => [],
        exists: async () => false,
        createDir: async () => true,
        stat: async () => ({ size: 1, isDirectory: false, isFile: true, createdAt: '', modifiedAt: '' }),
        search: async () => ({ matches: [], capped: false }),
        glob: async () => ({ files: [], capped: false }),
      },
      git: { status: async () => '', diff: async () => '' },
      net: { fetch: async () => '', search: async () => '', download: async () => '' },
      mcp: { call: async () => 'mcp ok' },
      app: { getSystemInfo: async () => ({ platform: 'darwin' }) },
    },
  };
}

function resetStores() {
  useModelStore.setState({ models: new Map([['p1', [model]]]), selectedModelId: 'gpt-test' });
  useSettingsStore.setState({ toolCallMode: 'auto', approvalMode: 'suggest', autoIncludeFileContext: false });
  useWorkspaceStore.setState({ rootPath: '/proj', extraRoots: [], mcpTools: [], contextFiles: [], selectedFile: null, fileContent: null, agentsMd: null });
  useTodosStore.getState().clearTodos();
  useChatStore.setState({
    messages: [],
    conversations: [{ id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 }],
    activeConversationId: 'conv1',
    isStreaming: false,
    planMode: false,
    error: null,
    messageEdits: {},
    streamingRuns: {},
    queuedMessages: {},
    workspaceSnapshots: new Map(),
  });
  useMemoryStore.setState({ entries: [], enabled: false, extracting: false, loaded: true });
  useCodeChangesStore.setState({ changes: [] });
}

describe('mid-run message queue', () => {
  beforeEach(() => {
    installStubs();
    resetNativeToolFallback();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    resetStores();
  });

  it('queues while streaming and sends when the run ends', async () => {
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    const verdict = useChatStore.getState().enqueueMessage('conv1', 'and another thing', 'p1', 'gpt-test');
    expect(verdict).toBe('queued');
    expect(streamCalls).toHaveLength(0);
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(1);

    queued = [textResponse('follow-up done')];
    useChatStore.setState({ streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].conversationId).toBe('conv1');
    expect(created.some((m) => m.content === 'and another thing')).toBe(true);
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(0);
  });

  it('searches the queued conversation’s own folders when both chats share a primary folder', async () => {
    const original = { ...useChatStore.getState().conversations[0], rootPath: '/proj', extraRoots: ['/reference'] };
    useWorkspaceStore.setState({ extraRoots: [{ path: '/reference', files: [] }] });
    const snapshot = useWorkspaceStore.getState().saveSnapshot();
    useChatStore.setState({ conversations: [original], streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'find the notes', 'p1', 'gpt-test');
    useChatStore.setState({
      activeConversationId: 'conv2', conversations: [original, { ...original, id: 'conv2', extraRoots: ['/other'] }],
      workspaceSnapshots: new Map([['conv1', snapshot]]), streamingRuns: {},
    });
    useWorkspaceStore.setState({ extraRoots: [{ path: '/other', files: [] }] });

    const glob = vi.fn(async (_query: { pattern: string; dir?: string }) => ({ files: [], capped: false }));
    window.electronAPI.fs.glob = glob;
    queued = [{ choices: [{ message: {
      role: 'assistant', content: '', tool_calls: [{
        id: 'glob-notes', type: 'function', function: { name: 'glob', arguments: '{"pattern":"**/*.md"}' },
      }],
    }, finish_reason: 'tool_calls' }] }, textResponse('done')];

    await useChatStore.getState().flushQueue('conv1');

    expect(glob.mock.calls.map(([query]) => query.dir)).toEqual(['/proj', '/reference']);
    expect(useWorkspaceStore.getState().allRoots()).toEqual(['/proj', '/other']);
  });

  it('flushes automatically through endRun (stop path)', async () => {
    queued = [textResponse('after stop')];
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'queued behind stop', 'p1', 'gpt-test');
    useChatStore.getState().stopGeneration('conv1');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(created.some((m) => m.content === 'queued behind stop')).toBe(true);
  });

  it('immediately drains multiple queued turns in FIFO order after completion', async () => {
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    for (const content of ['first follow-up', 'second follow-up', 'third follow-up']) {
      useChatStore.getState().enqueueMessage('conv1', content, 'p1', 'gpt-test');
    }
    queued = [textResponse('first done'), textResponse('second done'), textResponse('third done')];
    useChatStore.setState({ streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(3));
    expect(created.filter((m) => m.role === 'user' && !m.isToolResult).map((m) => m.content))
      .toEqual(['first follow-up', 'second follow-up', 'third follow-up']);
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(0);
  });

  it('retrieves memory for a queued task when it is delivered', async () => {
    const previous = useMemoryV2Store.getState();
    const beginTask = vi.fn(async (task: string) => ({ records: `Memory for ${task}`, wiki: '' }));
    useMemoryV2Store.setState({ active: true, initialized: true, rootPath: '/proj', beginTask });
    try {
      await useChatStore.getState().sendMessage('original task', 'p1', 'gpt-test');
      useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
      expect(useChatStore.getState().enqueueMessage('conv1', 'next task', 'p1', 'gpt-test')).toBe('queued');
      useChatStore.setState({ streamingRuns: {} });
      await useChatStore.getState().flushQueue('conv1');
      expect(streamCalls).toHaveLength(2);
      expect(beginTask.mock.calls.map(([task]) => task)).toEqual(['original task', 'next task']);
      expect(JSON.stringify(streamCalls[1].messages)).toContain('Memory for next task');
      expect(JSON.stringify(streamCalls[1].messages)).not.toContain('Memory for original task');
      await vi.waitFor(() => expect(useChatStore.getState().streamingRuns.conv1).toBeUndefined());
    } finally {
      useMemoryV2Store.setState(previous);
    }
  });

  it('uses a steered message at the next model step, before ordinary follow-ups', async () => {
    let finish!: (result: any) => void;
    let finishSteered!: (result: any) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      if (streamCalls.length === 1) return new Promise((resolve) => { finish = resolve; });
      if (streamCalls.length === 2) return new Promise((resolve) => { finishSteered = resolve; });
      return textResponse('follow-up complete');
    });
    const live = useChatStore.getState().sendMessage('original request', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    const store = useChatStore.getState();
    store.enqueueMessage('conv1', 'normal follow-up', 'p1', 'gpt-test');
    const icon = 'data:image/png;base64,AQID';
    useWorkspaceStore.getState().addPastedImage(icon, 'icon.png');
    store.enqueueMessage('conv1', 'change direction', 'p1', 'gpt-test', 'composer');
    store.steerQueuedMessage('conv1', useChatStore.getState().queuedMessages.conv1[1].id);
    expect(streamCalls).toHaveLength(1);
    finish(textResponse('first step complete'));

    await vi.waitFor(() => expect(streamCalls).toHaveLength(2));
    const messages = streamCalls[1].messages;
    expect(messages[messages.length - 1]).toMatchObject({
      role: 'user', content: [{ type: 'image_url', image_url: { url: icon } }, { type: 'text', text: 'change direction' }],
    });
    expect(useChatStore.getState().queuedMessages.conv1.map((item) => item.content)).toEqual(['normal follow-up']);
    expect(window.electronAPI.chat.stop).not.toHaveBeenCalled();
    finishSteered(textResponse('updated direction complete'));
    await live;
    await vi.waitFor(() => expect(streamCalls).toHaveLength(3));
    expect(created.filter((message) => message.role === 'user').map((message) => message.content))
      .toEqual(['original request', 'change direction', 'normal follow-up']);
  });

  it('keeps the exact steer write failure visible without sending the message again', async () => {
    let finish!: (result: any) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return new Promise((resolve) => { finish = resolve; });
    });
    const create = window.electronAPI.message.create;
    const write = vi.fn(async (message: any) => {
      if (message.content === 'cannot write') throw new Error('Disk is full');
      return create(message);
    });
    window.electronAPI.message.create = write;
    const live = useChatStore.getState().sendMessage('original request', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    const store = useChatStore.getState();
    store.enqueueMessage('conv1', 'cannot write', 'p1', 'gpt-test');
    store.steerQueuedMessage('conv1', useChatStore.getState().queuedMessages.conv1[0].id);
    finish(textResponse('first step complete'));
    await live;
    await store.flushQueue('conv1');
    expect(streamCalls).toHaveLength(1);
    expect(write.mock.calls.filter(([message]) => message.content === 'cannot write')).toHaveLength(1);
    expect(useChatStore.getState().queuedMessages.conv1).toMatchObject([{ content: 'cannot write', steer: false, steerError: 'Disk is full' }]);
  });

  it('serializes concurrent flushes while the first queued response is pending', async () => {
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'first', 'p1', 'gpt-test');
    useChatStore.getState().enqueueMessage('conv1', 'second', 'p1', 'gpt-test');
    useChatStore.setState({ streamingRuns: {} });
    let finish!: (value: any) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      if (streamCalls.length === 1) return await new Promise((resolve) => { finish = resolve; });
      return textResponse('done');
    });
    const firstFlush = useChatStore.getState().flushQueue('conv1');
    const secondFlush = useChatStore.getState().flushQueue('conv1');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(useChatStore.getState().queuedMessages.conv1.map((m) => m.content)).toEqual(['second']);
    finish(textResponse('first done'));
    await Promise.all([firstFlush, secondFlush]);
    expect(streamCalls).toHaveLength(2);
    expect(created.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['first', 'second']);
  });

  it('holds the queue during a pending change but passes legacy questions', async () => {
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'wait for it', 'p1', 'gpt-test');
    useChatStore.getState().steerQueuedMessage('conv1', useChatStore.getState().queuedMessages.conv1[0].id);
    useChatStore.setState({ streamingRuns: {} });
    useCodeChangesStore.setState({
      changes: [{
        id: 'c1', kind: 'edit', filePath: '/proj/a.ts', originalCode: 'o', newCode: 'n',
        description: '', status: 'pending', createdAt: 1, conversationId: 'conv1', messageId: 'm',
      }] as any,
    });
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(0);
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(1);

    useCodeChangesStore.setState({ changes: [] });
    transcripts.conv1 = [{ id: 'q', conversationId: 'conv1', role: 'assistant', content: 'pick one', isQuestion: true, createdAt: 2 }];
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(1);
    expect(useChatStore.getState().queuedMessages.conv1 ?? []).toHaveLength(0);
  });

  it('leaves queued messages intact when it cannot check for an unanswered question', async () => {
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'follow-up', 'p1', 'gpt-test');
    useChatStore.setState({ streamingRuns: {} });
    window.electronAPI.message.list = vi.fn().mockRejectedValue(new Error('Unable to read conversation'));

    await useChatStore.getState().flushQueue('conv1');

    expect(useChatStore.getState().error).toBe('Unable to read conversation');
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(1);
    expect(streamCalls).toHaveLength(0);
  });

  it('drops the queue with a deleted conversation and never double-sends', async () => {
    useChatStore.setState({
      streamingRuns: { conv1: fakeRun() },
      conversations: [],
    });
    // enqueue needs the conversation to exist — re-add, queue, then delete.
    useChatStore.setState({
      conversations: [{ id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 }],
    });
    useChatStore.getState().enqueueMessage('conv1', 'orphan', 'p1', 'gpt-test');
    useChatStore.setState({ conversations: [], streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(0);
    expect(useChatStore.getState().queuedMessages.conv1).toBeUndefined();

    // A live run always wins over the queue.
    useChatStore.setState({
      conversations: [{ id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 }],
      streamingRuns: { conv1: fakeRun() },
    });
    useChatStore.getState().enqueueMessage('conv1', 'later', 'p1', 'gpt-test');
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(0);
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(1);
  });

  it.each([true, false])('sends an image-only composer follow-up with its own images when busy is %s', async (busy) => {
    const icons = ['data:image/png;base64,AQID', 'data:image/png;base64,BAUG'];
    const textFile = { path: '/proj/readme.md', content: 'Notes' };
    useWorkspaceStore.setState({ contextFiles: [textFile] });
    for (const [i, icon] of icons.entries()) useWorkspaceStore.getState().addPastedImage(icon, `icon${i}.png`);
    if (busy) useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    expect(useChatStore.getState().enqueueMessage('missing', '', 'p1', 'gpt-test', 'composer')).toBe('dropped');
    expect(useChatStore.getState().enqueueMessage('conv1', '', 'p1', 'gpt-test', 'composer')).toBe(busy ? 'queued' : 'sent');
    expect(useWorkspaceStore.getState().contextFiles).toEqual([textFile]);
    const later = 'data:image/png;base64,BwgJ';
    useWorkspaceStore.getState().addPastedImage(later, 'later.png');
    if (busy) {
      expect(useChatStore.getState().queuedMessages.conv1[0].images).toEqual(icons);
      useChatStore.setState({ streamingRuns: {} });
      await useChatStore.getState().flushQueue('conv1');
    }
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(created.filter((m) => m.role === 'user')).toMatchObject([{ content: '', images: icons }]);
    const wireImages = streamCalls[0].messages.flatMap((m: any) => Array.isArray(m.content)
      ? m.content.filter((part: any) => part.type === 'image_url').map((part: any) => part.image_url.url) : []);
    expect(wireImages).toEqual(icons);
    expect(useWorkspaceStore.getState().contextFiles.map((f) => f.path)).toEqual([textFile.path, 'later.png']);
  });

  it('never drags the composer image into a programmatic queued turn', async () => {
    const pastedImage = {
      path: 'pasted-image.png',
      content: '',
      isImage: true,
      dataUrl: 'data:image/png;base64,AAAA',
    };
    useWorkspaceStore.setState({ contextFiles: [pastedImage] });
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    expect(useChatStore.getState().enqueueMessage('conv1', 'queued text only', 'p1', 'gpt-test')).toBe('queued');

    queued = [textResponse('done')];
    useChatStore.setState({ streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');

    const userMsg = created.find((m) => m.role === 'user' && m.content === 'queued text only');
    expect(userMsg).toBeTruthy();
    expect(userMsg.images).toBeUndefined();
    // The image stays in the composer, ready for the user's own next send.
    expect(useWorkspaceStore.getState().contextFiles).toEqual([pastedImage]);
  });

  it('keeps queued images until their transcript write succeeds and retries using the same message id', async () => {
    const icon = 'data:image/png;base64,AAEB';
    useWorkspaceStore.getState().addPastedImage(icon, 'icon.png');
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    const chat = useChatStore.getState();
    chat.enqueueMessage('conv1', '', 'p1', 'gpt-test', 'composer');
    const [item] = useChatStore.getState().queuedMessages.conv1;
    const create = window.electronAPI.message.create;
    window.electronAPI.message.create = vi.fn().mockRejectedValueOnce(new Error('Disk is full')).mockImplementation(create);
    useChatStore.setState({ streamingRuns: {} });
    await chat.flushQueue('conv1');
    expect(useChatStore.getState().queuedMessages.conv1).toEqual([{ ...item, deliveryError: 'Disk is full' }]);
    expect(useChatStore.getState().error).toBe('Disk is full');
    expect(streamCalls).toHaveLength(0);
    await chat.flushQueue('conv1');
    expect(created.filter((m) => m.role === 'user')).toMatchObject([{ id: item.id, images: [icon] }]);
    expect(useChatStore.getState().queuedMessages.conv1).toEqual([]);
  });

  it('still sends the composer image with the turn the user actually sends', async () => {
    const pastedImage = {
      path: 'pasted-image.png',
      content: '',
      isImage: true,
      dataUrl: 'data:image/png;base64,AAAA',
    };
    useWorkspaceStore.setState({ contextFiles: [pastedImage] });
    queued = [textResponse('described')];
    await useChatStore.getState().sendMessage('what is this?', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));

    const userMsg = created.find((m) => m.role === 'user' && m.content === 'what is this?');
    expect(userMsg.images).toEqual(['data:image/png;base64,AAAA']);
    expect(useWorkspaceStore.getState().contextFiles).toEqual([]);
  });

  it('delivers straight away on the streaming race and dequeues by id', async () => {
    queued = [textResponse('race reply')];
    const verdict = useChatStore.getState().enqueueMessage('conv1', 'already free', 'p1', 'gpt-test');
    expect(verdict).toBe('sent');
    // deliver is async — wait for the run it started.
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(useChatStore.getState().queuedMessages.conv1 || []).toHaveLength(0);

    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    useChatStore.getState().enqueueMessage('conv1', 'keep', 'p1', 'gpt-test');
    useChatStore.getState().enqueueMessage('conv1', 'drop', 'p1', 'gpt-test');
    const dropId = useChatStore.getState().queuedMessages.conv1[1].id;
    useChatStore.getState().dequeueMessage('conv1', dropId);
    expect(useChatStore.getState().queuedMessages.conv1.map((m) => m.content)).toEqual(['keep']);
  });

  it('carries previewContext to the model as reference data without polluting the user bubble or later turns', async () => {
    const ref = '[预览选中的坐标与元素]\n- 点1：20% × 30%';
    queued = [textResponse('applied')];
    await useChatStore.getState().sendMessage('改这里颜色', 'p1', 'gpt-test', { previewContext: ref });
    await vi.waitFor(() => expect(streamCalls.length).toBeGreaterThanOrEqual(1));

    const firstModelTexts = JSON.stringify(streamCalls[0].messages);
    expect(firstModelTexts).toContain('点1：20% × 30%');
    const userBubbles = created.filter((m) => m.role === 'user');
    expect(userBubbles.some((m) => m.content === '改这里颜色')).toBe(true);
    expect(userBubbles.every((m) => !String(m.content).includes('点1：20% × 30%'))).toBe(true);

    // A later turn without pins must not repeat the previous reference.
    queued = [textResponse('second done')];
    await useChatStore.getState().sendMessage('继续下一件事', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls.length).toBeGreaterThanOrEqual(2));
    expect(JSON.stringify(streamCalls[streamCalls.length - 1].messages)).not.toContain('点1：20% × 30%');
  });

  it('stores previewContext on queued messages and delivers it when the queue flushes', async () => {
    const ref = '[预览选中的坐标与元素]\n- 点1：40% × 60%';
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });
    const verdict = useChatStore.getState().enqueueMessage('conv1', '排队调整', 'p1', 'gpt-test', undefined, ref);
    expect(verdict).toBe('queued');
    expect(useChatStore.getState().queuedMessages.conv1[0].previewContext).toBe(ref);

    queued = [textResponse('done queued')];
    useChatStore.setState({ streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');
    expect(streamCalls).toHaveLength(1);
    expect(JSON.stringify(streamCalls[0].messages)).toContain('点1：40% × 60%');
    expect(created.find((m) => m.role === 'user' && m.content === '排队调整')).toBeTruthy();
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(0);
  });
it('captures dropped turn-scoped files into the queue, removes them from the box, and delivers them on flush', async () => {
    const dropped = { path: '/tmp/spec.custom', content: 'dropped spec content', turnScoped: true };
    const pinned = { path: '/proj/pinned.md', content: 'pinned stays', turnScoped: undefined };
    useWorkspaceStore.setState({ contextFiles: [dropped, pinned] });
    useChatStore.setState({ streamingRuns: { conv1: fakeRun() } });

    expect(useChatStore.getState().enqueueMessage('conv1', 'queued with drop', 'p1', 'gpt-test', 'composer')).toBe('queued');
    expect(useWorkspaceStore.getState().contextFiles).toEqual([pinned]);
    expect(useChatStore.getState().queuedMessages.conv1[0].contextFiles).toEqual([dropped]);

    queued = [textResponse('done queued drop')];
    useChatStore.setState({ streamingRuns: {} });
    await useChatStore.getState().flushQueue('conv1');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(JSON.stringify(streamCalls[0].messages)).toContain('dropped spec content');
    expect(useChatStore.getState().queuedMessages.conv1).toHaveLength(0);
    // The pinned file also still rides via workspace context in Work mode, and stays.
    expect(useWorkspaceStore.getState().contextFiles).toEqual([pinned]);
  });
});
