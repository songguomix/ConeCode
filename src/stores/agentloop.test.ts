import { useGoalStore } from './goal.store';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { orderForDisplay, useChatStore } from './chat.store';
import { useModelStore } from './model.store';
import { useProviderStore } from './provider.store';
import { useLanguageStore } from './language.store';
import { useSettingsStore } from './settings.store';
import { useWorkspaceStore } from './workspace.store';
import { useTodosStore } from './todos.store';
import { useMemoryStore } from './memory.store';
import { resetNativeToolFallback } from './chat.store';
import { useCodeChangesStore } from './codeChanges.store';
import { useComputerStore } from './computer.store';
import type { ComputerFrame, ComputerRequest } from '../core/computer/computer';
import { estimateChatMessageTokens } from '../core/model/context';
import type { AIModel, ChatMessage, Message } from '../types';

// End-to-end exercise of runAgentLoop against a fake provider, which is the only
// way to catch breakage BETWEEN the pieces the unit tests cover individually.

let streamCalls: any[];
let queued: any[];
let created: any[];
let files: Map<string, string>;

const model: AIModel = {
  id: 'gpt-test', name: 'GPT Test', providerId: 'p1',
  supportsText: true, supportsVision: false, supportsImageGeneration: false,
  supportsAudioInput: false, supportsAudioOutput: false,
  supportsFunctionCalling: true, supportsReasoning: false,
  contextWindow: 128000, maxOutputTokens: 8192, enabled: true,
};

function toolCallResponse(name: string, args: Record<string, any>, id = 'call_1') {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
      finish_reason: 'tool_calls',
    }],
  };
}

const textResponse = (content: string) => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

function installStubs() {
  streamCalls = [];
  queued = [];
  created = [];
  files = new Map([['/proj/a.ts', 'file body']]);

  (globalThis as any).window = {
    electronAPI: {
      chat: {
        stream: async (params: any) => {
          streamCalls.push(params);
          return queued.shift() ?? textResponse('done');
        },
        stop: async () => true,
      },
      message: {
        create: async (m: any) => { created.push(m); return m; },
        editAndTruncate: vi.fn(async (conversationId: string, _messageId: string, content: string) => ({
          id: 'edited', conversationId, role: 'user', content, createdAt: Date.now(),
        })),
        delete: async () => true,
        list: async () => [],
      },
      conversation: {
        create: async (d: any) => ({ id: 'conv1', title: 'New Chat', ...d, createdAt: 0, updatedAt: 0 }),
        update: async () => {},
        list: async () => [],
      },
      fs: {
        readFile: async (p: string) => files.get(p) ?? null,
        writeFile: async (p: string, c: string) => { files.set(p, c); return true; },
        deleteFile: async (p: string) => files.delete(p),
        rename: async (from: string, to: string) => {
          const value = files.get(from);
          if (value === undefined) return false;
          files.delete(from);
          files.set(to, value);
          return true;
        },
        copyFile: async (from: string, to: string) => {
          const value = files.get(from);
          if (value === undefined) return false;
          files.set(to, value);
          return true;
        },
        readDir: async () => [{ name: 'a.ts', path: '/proj/a.ts', isDirectory: false }],
        exists: async (p: string) => files.has(p),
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

describe('runAgentLoop with native tool calling', () => {
  beforeEach(() => {
    installStubs();
    resetNativeToolFallback();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    useModelStore.setState({ models: new Map([['p1', [model]]]), selectedModelId: 'gpt-test' });
    useSettingsStore.setState({ toolCallMode: 'auto', approvalMode: 'suggest', autoIncludeFileContext: false });
    useWorkspaceStore.setState({ rootPath: '/proj', mcpTools: [], contextFiles: [], selectedFile: null, fileContent: null, agentsMd: null });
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
    });
    // Memory extraction fires its own provider call after each turn; switch it
    // off here so these assertions describe the agent loop alone (it has its
    // own tests in memoryIntegration.test.ts).
    useMemoryStore.setState({ entries: [], enabled: false, extracting: false, loaded: true });
    useCodeChangesStore.setState({ changes: [] });
    useComputerStore.setState({ enabled: false, target: null, targetRevision: 0, frameId: null, lastShot: null, activity: [] });
  });

  it('uses the public AI component catalog and waits for local approval without sending layout values', async () => {
    const { useBlocks, approve, undo } = await import('./blocks.store');
    const { catalog } = await import('../core/blocks/protocol');
    const { empty } = await import('../core/blocks/storage');
    const data = empty();
    data.layout.blocks[0].size = 347.12345;
    useBlocks.setState({ data, raw: null });
    queued = [toolCallResponse('ui_catalog', {}), toolCallResponse('ui_propose', { changes: JSON.stringify(catalog.example) }, 'call_ui'), textResponse('Applied')];
    const task = useChatStore.getState().sendMessage('Customize the ConeCode sidebar', 'p1', model.id);
    await vi.waitFor(() => expect(useBlocks.getState().proposal).toBeTruthy());
    expect(useBlocks.getState().data.layout.manifests).toHaveLength(0);
    await approve(useBlocks.getState().proposal!);
    await task;
    expect(useBlocks.getState().data.layout.manifests[0].id).toBe('ai.focus');
    expect(JSON.stringify(streamCalls)).not.toContain('347.12345');
    expect(created.find(m => m.toolCallId === 'call_ui')).toMatchObject({ role: 'tool', content: 'Result for ui_propose:\napplied' });
    await undo();
    expect(useBlocks.getState().data.layout.manifests).toHaveLength(0);
  });

  it('sends the original request on a restored GPT selection without inheriting legacy chat consent', async () => {
    const confirm = vi.fn().mockResolvedValue('enable');
    Object.assign(window.electronAPI.app, { confirmGptConstraints: confirm });
    const restored = { ...model, id: 'gpt-4o' };
    useModelStore.setState({ models: new Map([['p1', [restored]]]) });
    useModelStore.getState().selectModel(restored.id, 'p1', false);
    useChatStore.setState(({ conversations }) => ({
      conversations: conversations.map((chat) => ({ ...chat, modelId: restored.id, gptConstraintState: 'ENABLED' })),
    }));

    await useChatStore.getState().sendMessage('Review the change', 'p1', restored.id);
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].messages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Review the change' }));
    expect(JSON.stringify(streamCalls[0].messages)).not.toContain('GPT_MODEL_DETECTED');
    expect(created.some((message) => message.isQuestion)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('saves response evidence locally without replaying it into the next request', async () => {
    const evidence = { model: 'reported-model', fingerprint: 'fp_local123' };
    queued = [{ ...textResponse('Ready'), _responseEvidence: evidence }, textResponse('Done')];
    await useChatStore.getState().sendMessage('First', 'p1', model.id);
    expect(created.find((row) => row.content === 'Ready')?.responseEvidence).toEqual(evidence);
    await useChatStore.getState().sendMessage('Next', 'p1', model.id);
    expect(streamCalls).toHaveLength(2);
    expect(JSON.stringify(streamCalls[1].messages)).not.toContain(evidence.fingerprint);
  });

  it('learns a selected alias from the IPC response and stops applying its choice after a switch', async () => {
    const confirm = vi.fn().mockResolvedValue('enable');
    Object.assign(window.electronAPI.app, { confirmGptConstraints: confirm });
    const alias = { ...model, id: 'team-reasoning-test' };
    const other = { ...model, id: 'other-model-test' };
    useModelStore.setState({ models: new Map([['p1', [alias, other]]]) });
    useModelStore.getState().selectModel(alias.id, 'p1');
    expect(confirm).not.toHaveBeenCalled();
    queued = [{
      ...textResponse('Ready'),
      _gptProbe: { isGpt: true, rawModel: alias.id, normalizedModel: 'o3-mini', source: 'response_header', isReasoningSeries: true },
    }];

    await useChatStore.getState().sendMessage('First request', 'p1', alias.id);
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.stringify(streamCalls[0].messages)).not.toContain('GPT_MODEL_DETECTED');
    await useChatStore.getState().sendMessage('Second request', 'p1', alias.id);
    expect(streamCalls[1].messages).toContainEqual(expect.objectContaining({
      role: 'developer', content: expect.stringContaining('GPT_MODEL_DETECTED'),
    }));

    useModelStore.getState().selectModel(other.id, 'p1');
    const reply = '```js\n// TODO: follow up\n```';
    queued = [textResponse(reply)];
    await useChatStore.getState().sendMessage('Third request', 'p1', other.id);
    expect(JSON.stringify(streamCalls[2].messages)).not.toContain('GPT_MODEL_DETECTED');
    expect(created[created.length - 1]?.content).toBe(reply);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('guards a stitched reply that started with constraints before the model selection changed', async () => {
    const gpt = { ...model, id: 'gpt-4o' };
    const other = { ...model, id: 'other-model' };
    Object.assign(window.electronAPI.app, { confirmGptConstraints: vi.fn().mockResolvedValue('enable') });
    useModelStore.setState({ models: new Map([['p1', [gpt, other]]]) });
    useModelStore.getState().selectModel(gpt.id, gpt.providerId);
    await Promise.resolve();

    queued = [
      { choices: [{ message: { role: 'assistant', content: '```js\n' }, finish_reason: 'length' }] },
      textResponse('// TODO: implement the function\n```'),
    ];
    const stream = window.electronAPI.chat.stream;
    window.electronAPI.chat.stream = async (params) => {
      const response = await stream(params);
      if (streamCalls.length === 1) useModelStore.getState().selectModel(other.id, other.providerId);
      return response;
    };

    await useChatStore.getState().sendMessage('Implement the function.', gpt.providerId, gpt.id);

    expect(streamCalls).toHaveLength(2);
    expect(JSON.stringify(streamCalls[0].messages)).toContain('GPT_MODEL_DETECTED');
    expect(JSON.stringify(streamCalls[1].messages)).not.toContain('GPT_MODEL_DETECTED');
    expect(useChatStore.getState().error).toContain('NO_STANDALONE_TODO');
    expect(created.filter((message) => message.role === 'assistant' && !message.isLocalNotice)).toEqual([]);
  });

  it('guards code promoted from reasoning-only output before it enters the transcript', async () => {
    const gpt = { ...model, id: 'gpt-4o' };
    Object.assign(window.electronAPI.app, { confirmGptConstraints: vi.fn().mockResolvedValue('enable') });
    useModelStore.setState({ models: new Map([['p1', [gpt]]]) });
    useModelStore.getState().selectModel(gpt.id, gpt.providerId);
    await Promise.resolve();
    queued = [{ choices: [{
      message: { role: 'assistant', content: '', reasoning_content: '```js\n// FIXME: implement the function\n```' },
      finish_reason: 'stop',
    }] }];

    await useChatStore.getState().sendMessage('Implement the function.', gpt.providerId, gpt.id);

    expect(JSON.stringify(streamCalls[0].messages)).toContain('GPT_MODEL_DETECTED');
    expect(useChatStore.getState().error).toContain('NO_STANDALONE_TODO');
    expect(created.filter((message) => message.role === 'assistant' && !message.isLocalNotice)).toEqual([]);
  });

  it.each(['native', 'prompt'] as const)('records %s child turns under the parent message without exposing its reads to the parent model', async (mode) => {
    useSettingsStore.setState({ toolCallMode: mode });
    const record = vi.fn<typeof window.electronAPI.message.recordSubAgent>().mockResolvedValue(true);
    window.electronAPI.message.recordSubAgent = record;
    const call = (name: string, args: Record<string, string>) => mode === 'native'
      ? toolCallResponse(name, args)
      : textResponse('```json\n' + JSON.stringify({ action: name, ...args }) + '\n```');
    queued = [
      call('spawn_agent', { task: 'Investigate a.ts' }),
      call('read_file', { path: '/proj/a.ts' }),
      textResponse('Report from the child'),
      textResponse('Parent answer'),
    ];
    // The parent request started in /proj. Selecting a different workspace
    // during its stream must not change the workspace seen by its child.
    const stream = window.electronAPI.chat.stream;
    window.electronAPI.chat.stream = async (params) => {
      if (!streamCalls.length) useWorkspaceStore.setState({ rootPath: '/another' });
      return stream(params);
    };

    await useChatStore.getState().sendMessage('Delegate a read', 'p1', 'gpt-test');

    const parent = created.find((m) => m.role === 'assistant');
    const snapshots = record.mock.calls.map(([parentId, run]) => {
      expect(parentId).toBe(parent.id);
      expect(run).toMatchObject({ id: `${parent.id}:0`, conversationId: 'conv1', task: 'Investigate a.ts' });
      return run;
    });
    expect(snapshots.map((run) => [run.status, run.messages.length])).toEqual([
      ['running', 0], ['running', 1], ['running', 2], ['running', 3], ['completed', 3],
    ]);
    const [assistant, tool, report] = snapshots[snapshots.length - 1].messages;
    expect(assistant.role).toBe('assistant');
    if (mode === 'native') expect(assistant.toolCalls?.[0].name).toBe('read_file');
    else expect(assistant.content).toContain('"action":"read_file"');
    expect(tool).toEqual({ role: 'tool', name: 'read_file', content: 'Contents of /proj/a.ts:\nfile body' });
    expect(report).toEqual({ role: 'assistant', content: 'Report from the child' });
    expect(streamCalls[1]).toMatchObject({ conversationId: `sub:${parent.id}:0`, emitChunks: false });
    expect(streamCalls[1].messages[0].content).toContain('/proj');
    expect(streamCalls[1].messages[0].content).not.toContain('/another');
    const parentContext = JSON.stringify(streamCalls[3].messages);
    expect(parentContext).toContain('Report from the child');
    expect(parentContext).not.toContain('file body');
  });

  it('records separate runs for siblings and preserves the failure from a child stream', async () => {
    const record = vi.fn<typeof window.electronAPI.message.recordSubAgent>().mockResolvedValue(true);
    window.electronAPI.message.recordSubAgent = record;
    const parent = toolCallResponse('spawn_agent', { task: 'First child' }, 'first');
    parent.choices[0].message.tool_calls.push(toolCallResponse('spawn_agent', { task: 'Second child' }, 'second').choices[0].message.tool_calls[0]);
    queued = [parent, textResponse('First report'), textResponse('Parent answer')];
    const stream = window.electronAPI.chat.stream;
    window.electronAPI.chat.stream = async (params) => {
      if (params.conversationId?.startsWith('sub:') && params.messages[1].content === 'Second child') {
        throw new Error('child offline');
      }
      return stream(params);
    };

    await useChatStore.getState().sendMessage('Investigate twice', 'p1', 'gpt-test');

    const done = record.mock.calls.map(([, run]) => run).filter((run) => run.status !== 'running');
    const parentId = created.find((m) => m.role === 'assistant').id;
    expect(done).toMatchObject([
      { id: `${parentId}:0`, status: 'completed', messages: [{ content: 'First report' }] },
      { id: `${parentId}:1`, status: 'failed', detail: expect.stringContaining('child offline'), messages: [] },
    ]);
    expect(created.find((m) => m.toolCallId === 'second').content).toContain('child offline');
  });

  it('records a stopped child immediately and discards its late model response', async () => {
    const record = vi.fn<typeof window.electronAPI.message.recordSubAgent>().mockResolvedValue(true);
    window.electronAPI.message.recordSubAgent = record;
    const stop = vi.fn().mockResolvedValue(true);
    window.electronAPI.chat.stop = stop;
    let release!: (result: unknown) => void;
    queued = [toolCallResponse('spawn_agent', { task: 'Wait for evidence' })];
    const stream = window.electronAPI.chat.stream;
    window.electronAPI.chat.stream = async (params) => {
      if (params.conversationId?.startsWith('sub:')) return new Promise((resolve) => { release = resolve; });
      return stream(params);
    };

    const sending = useChatStore.getState().sendMessage('Delegate', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    useChatStore.getState().stopGeneration();
    const runId = record.mock.calls[0][1].id;
    expect(stop).toHaveBeenCalledWith(`sub:${runId}`);
    await vi.waitFor(() => expect(record.mock.calls.some(([, run]) => run.status === 'interrupted')).toBe(true));
    release(textResponse('late report'));
    await sending;

    expect(record.mock.calls.map(([, run]) => run.status)).toEqual(['running', 'interrupted']);
    expect(JSON.stringify(created)).not.toContain('late report');
  });

  it('continues past twelve child tool rounds and returns the final report', async () => {
    const record = vi.fn<typeof window.electronAPI.message.recordSubAgent>().mockResolvedValue(true);
    window.electronAPI.message.recordSubAgent = record;
    queued = [
      toolCallResponse('spawn_agent', { task: 'Keep investigating' }),
      ...Array.from({ length: 14 }, () => toolCallResponse('read_file', { path: '/proj/a.ts' })),
      textResponse('Extended findings'),
      textResponse('Parent answer'),
    ];

    await useChatStore.getState().sendMessage('Delegate', 'p1', 'gpt-test');

    const lastRun = record.mock.calls[record.mock.calls.length - 1][1];
    expect(lastRun.status).toBe('completed');
    expect(lastRun.messages).toHaveLength(29);
    expect(created.find((m) => m.toolName === 'spawn_agent').content).toContain('Extended findings');
  });

  function arrangeComputerWindows() {
    const targets = [
      { id: 'win-a', name: 'App A', title: 'Document A' },
      { id: 'win-b', name: 'App B', title: 'Document B' },
    ];
    const shots = ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'];
    let selected = 0;
    let targetRevision = 1;
    let frameId: string | null = null;
    const geometry = { logicalWidth: 600, logicalHeight: 400, captureWidth: 600, captureHeight: 400 };
    const status = vi.fn(async () => ({
      enabled: true, supported: true, accessibility: true, screenRecording: true, platform: 'darwin',
      geometry, target: targets[selected], targetRevision, frameId,
    }));
    const select = () => {
      selected = 1;
      targetRevision += 1;
      frameId = null;
    };
    const screenshot = vi.fn(async (expectedRevision?: number): Promise<ComputerFrame> => {
      expect(expectedRevision).toBe(targetRevision);
      frameId = `frame-${targetRevision}`;
      return { dataUrl: shots[selected], geometry, target: targets[selected], frameId };
    });
    const act = vi.fn(async (req: ComputerRequest) => {
      if (req.action === 'list_apps') return { ok: true, message: 'App A: win-a; App B: win-b', targets };
      if (req.action === 'switch_app' && req.targetRevision === targetRevision) {
        select();
        return { ok: true, message: 'Selected App B', target: targets[selected] };
      }
      if (req.frameId === frameId) return { ok: true, message: 'Clicked' };
      return { ok: false, message: 'The app window changed. Take a fresh screenshot.' };
    });
    window.electronAPI.computer = { status, screenshot, act } as unknown as typeof window.electronAPI.computer;
    useComputerStore.setState({ enabled: true });
    return { shots, act, screenshot, select };
  }

  it('switches app scopes without replaying the previous frame or losing user images', async () => {
    const { shots, act, screenshot } = arrangeComputerWindows();
    const attachment = 'data:image/png;base64,VVVS';
    useSettingsStore.setState({ approvalMode: 'fullAuto' });
    useWorkspaceStore.setState({ contextFiles: [{ path: 'input.png', content: '', isImage: true, dataUrl: attachment }] });
    queued = [
      toolCallResponse('computer', { action: 'screenshot' }),
      toolCallResponse('computer', { action: 'list_apps' }),
      toolCallResponse('computer', { action: 'switch_app', targetId: 'win-b', targetRevision: 123 }),
      toolCallResponse('computer', { action: 'screenshot' }),
      toolCallResponse('computer', { action: 'left_click', coordinate: [30, 40], frameId: 'model-supplied' }),
      textResponse('done'),
    ];

    await useChatStore.getState().sendMessage('Open App B and click its button.', 'p1', 'gpt-test');

    expect(act.mock.calls.map(([req]) => req)).toEqual([
      { action: 'list_apps' },
      { action: 'switch_app', targetId: 'win-b', targetRevision: 1 },
      { action: 'left_click', coordinate: [30, 40], frameId: 'frame-2' },
    ]);
    expect(screenshot.mock.calls).toEqual([[1], [2]]);
    const requests = streamCalls.map(({ messages }) => JSON.stringify(messages));
    expect(requests[1]).toContain(shots[0]);
    expect(requests[3]).not.toContain(shots[0]);
    expect(requests[4]).not.toContain(shots[0]);
    expect(requests[4]).toContain(shots[1]);
    expect(requests.every((request) => request.includes(attachment))).toBe(true);
    expect(JSON.stringify(created)).not.toContain(shots[0]);
    expect(JSON.stringify(useChatStore.getState().messages)).not.toContain(shots[1]);
  });

  it('keeps automatic actions bound to the originally observed app frame', async () => {
    const { shots, act, select } = arrangeComputerWindows();
    const perform = act.getMockImplementation()!;
    act.mockImplementationOnce((req) => { select(); return perform(req); });
    queued = [
      toolCallResponse('computer', { action: 'screenshot' }),
      toolCallResponse('computer', { action: 'left_click', coordinate: [3, 4] }),
    ];
    await useChatStore.getState().sendMessage('Click the button in App A.', 'p1', 'gpt-test');
    const [change] = useCodeChangesStore.getState().changes;
    expect(change.description).toContain('App A');
    expect(change.status).toBe('failed');
    expect(act).toHaveBeenCalledWith({ action: 'left_click', coordinate: [3, 4], frameId: 'frame-1' });
    expect(JSON.stringify(streamCalls[2].messages)).toContain('app window changed');
    const activity = useComputerStore.getState().activity;
    expect(activity[activity.length - 1].ok).toBe(false);
    await vi.waitFor(() => expect(streamCalls).toHaveLength(3));
    expect(JSON.stringify(streamCalls[2].messages)).not.toContain(shots[0]);
  });

  it('does not authorize prompt-mode coordinates from an image not yet shown', async () => {
    const { shots, act } = arrangeComputerWindows();
    useSettingsStore.setState({ toolCallMode: 'prompt', approvalMode: 'fullAuto' });
    const command = (request: Record<string, unknown>) => '```json\n' + JSON.stringify({ action: 'computer', ...request }) + '\n```';
    const click = command({ command: 'left_click', coordinate: [5, 10] });
    queued = [
      textResponse(command({ command: 'screenshot' }) + '\n' + click),
      textResponse(click),
      textResponse('done'),
    ];

    await useChatStore.getState().sendMessage('Inspect the selected app and click its button.', 'p1', 'gpt-test');

    expect(act.mock.calls.map(([request]) => request)).toEqual([
      { action: 'left_click', coordinate: [5, 10], frameId: 'frame-1' },
    ]);
    expect(JSON.stringify(streamCalls[1].messages)).toContain(shots[0]);
    expect(JSON.stringify(streamCalls[2].messages)).not.toContain(shots[0]);
  });

  const editHistory = (): Message[] => [
    { id: 'before', conversationId: 'conv1', role: 'user', content: 'keep this context', createdAt: 1 },
    { id: 'target', conversationId: 'conv1', role: 'user', content: 'old prompt', createdAt: 2 },
    { id: 'answer', conversationId: 'conv1', role: 'assistant', content: 'obsolete answer', createdAt: 3 },
    { id: 'later', conversationId: 'conv1', role: 'user', content: 'obsolete followup', createdAt: 4 },
  ];

  it('edits a past prompt, rolls back applied code, and regenerates with only preceding context', async () => {
    files.set('/proj/a.ts', 'new');
    useChatStore.setState({ messages: editHistory() });
    const pending = {
      id: 'pending', kind: 'edit' as const, filePath: '/proj/a.ts', originalCode: 'old', newCode: 'new',
      description: '', status: 'pending' as const, createdAt: 1, conversationId: 'conv1', messageId: 'answer',
    };
    useCodeChangesStore.setState({
      changes: [
        pending,
        { ...pending, id: 'applied', status: 'applied' as const },
        {
          ...pending,
          id: 'earlier', status: 'applied' as const, createdAt: 0, messageId: 'earlier-answer',
          filePath: '/proj/b.ts', originalCode: 'before', newCode: 'after',
        },
      ],
    });
    files.set('/proj/b.ts', 'after');

    await useChatStore.getState().editMessage('target', 'corrected prompt', 'p1', 'gpt-test');

    expect(window.electronAPI.message.editAndTruncate).toHaveBeenCalledWith('conv1', 'target', 'corrected prompt');
    expect(streamCalls).toHaveLength(1);
    const context = JSON.stringify(streamCalls[0].messages);
    expect(context).toContain('keep this context');
    expect(context).toContain('corrected prompt');
    for (const removed of ['old prompt', 'obsolete answer', 'obsolete followup']) expect(context).not.toContain(removed);
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual(['keep this context', 'corrected prompt', 'done']);
    // Applied work from the discarded turn is undone; pending approvals are
    // dropped; effects from earlier turns stay untouched.
    expect(files.get('/proj/a.ts')).toBe('old');
    expect(files.get('/proj/b.ts')).toBe('after');
    const changes = useCodeChangesStore.getState().changes;
    expect(changes.find((c) => c.id === 'pending')).toBeUndefined();
    expect(changes.find((c) => c.id === 'applied')?.status).toBe('reverted');
    expect(changes.find((c) => c.id === 'earlier')?.status).toBe('applied');
  });

  it('refuses the edit when discarded code can no longer be restored safely', async () => {
    files.set('/proj/a.ts', 'user rewrite\n');
    const history = editHistory();
    useChatStore.setState({ messages: history });
    useCodeChangesStore.setState({
      changes: [{
        id: 'applied', kind: 'edit', filePath: '/proj/a.ts', originalCode: 'old\n', newCode: 'new\n',
        description: '', status: 'applied', createdAt: 1, conversationId: 'conv1', messageId: 'answer',
      }],
    });

    await useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');

    expect(window.electronAPI.message.editAndTruncate).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toEqual(history);
    expect(useChatStore.getState().error).toContain('Could not roll back');
    expect(files.get('/proj/a.ts')).toBe('user rewrite\n');
    expect(useCodeChangesStore.getState().changes[0].status).toBe('applied');
    expect(streamCalls).toHaveLength(0);
  });

  it('checks every discarded change before touching disk (no partial rollback)', async () => {
    files.set('/proj/a.ts', 'new');
    files.set('/proj/b.ts', 'user rewrite');
    useChatStore.setState({ messages: editHistory() });
    useCodeChangesStore.setState({
      changes: [
        {
          id: 'newer', kind: 'edit', filePath: '/proj/a.ts', originalCode: 'old', newCode: 'new',
          description: '', status: 'applied', createdAt: 2, conversationId: 'conv1', messageId: 'answer',
        },
        {
          id: 'older', kind: 'edit', filePath: '/proj/b.ts', originalCode: 'before', newCode: 'after',
          description: '', status: 'applied', createdAt: 1, conversationId: 'conv1', messageId: 'later',
        },
      ],
    });

    await useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');

    // The conflicting change blocks the whole edit; the undoable one is not
    // applied partially, so the transcript and workspace stay consistent.
    expect(window.electronAPI.message.editAndTruncate).not.toHaveBeenCalled();
    expect(files.get('/proj/a.ts')).toBe('new');
    expect(files.get('/proj/b.ts')).toBe('user rewrite');
    expect(useCodeChangesStore.getState().changes.map((c) => c.status)).toEqual(['applied', 'applied']);
    expect(useChatStore.getState().error).toContain('Could not roll back');
    expect(streamCalls).toHaveLength(0);
  });

  it('removes files created by the discarded turn when they are untouched', async () => {
    files.set('/proj/created.ts', 'export const x = 1;');
    useChatStore.setState({ messages: editHistory() });
    useCodeChangesStore.setState({
      changes: [{
        id: 'created', kind: 'create', filePath: '/proj/created.ts', originalCode: '', newCode: 'export const x = 1;',
        description: '', status: 'applied', createdAt: 1, conversationId: 'conv1', messageId: 'answer',
      }],
    });

    await useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');

    expect(window.electronAPI.message.editAndTruncate).toHaveBeenCalled();
    expect(files.has('/proj/created.ts')).toBe(false);
    expect(useCodeChangesStore.getState().changes[0].status).toBe('reverted');
  });

  it('keeps already-executed commands applied when editing a turn', async () => {
    useChatStore.setState({ messages: editHistory() });
    useCodeChangesStore.setState({
      changes: [{
        id: 'command', kind: 'exec', filePath: '[Command]', originalCode: '', newCode: 'npm test',
        description: '', status: 'applied', createdAt: 1, conversationId: 'conv1', messageId: 'answer',
      }],
    });

    await useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');

    expect(window.electronAPI.message.editAndTruncate).toHaveBeenCalled();
    expect(useCodeChangesStore.getState().changes[0].status).toBe('applied');
  });

  it('keeps the original transcript and reports a failed edit save', async () => {
    const history = editHistory();
    useChatStore.setState({ messages: history });
    window.electronAPI.message.editAndTruncate = vi.fn(async () => { throw new Error('disk full'); });
    await useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');
    expect(useChatStore.getState().messages).toEqual(history);
    expect(useChatStore.getState().error).toContain('disk full');
    expect(useChatStore.getState().messageEdits).toEqual({});
    expect(streamCalls).toHaveLength(0);
  });

  it('discards the old streaming reply when an edit starts a replacement run', async () => {
    let finishOldRun!: (value: any) => void;
    window.electronAPI.chat.stop = vi.fn(async () => true);
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      if (streamCalls.length === 1) return new Promise((resolve) => { finishOldRun = resolve; });
      return textResponse('replacement answer');
    });
    const oldRun = useChatStore.getState().sendMessage('original prompt', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(finishOldRun).toBeDefined());
    const target = useChatStore.getState().messages[0];
    await useChatStore.getState().editMessage(target.id, 'corrected prompt', 'p1', 'gpt-test');
    finishOldRun(textResponse('stale late reply'));
    await oldRun;
    expect(window.electronAPI.chat.stop).toHaveBeenCalledWith('conv1');
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual(['corrected prompt', 'replacement answer']);
    expect(created.some((m) => m.content === 'stale late reply')).toBe(false);
  });

  it('does not overwrite or send into a different chat if the user switches while saving', async () => {
    useChatStore.setState({ messages: editHistory() });
    let finishSave!: (message: Message) => void;
    window.electronAPI.message.editAndTruncate = vi.fn(() => new Promise<Message>((resolve) => { finishSave = resolve; }));
    const editing = useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(finishSave).toBeDefined());
    const other: Message[] = [{ id: 'other', conversationId: 'conv2', role: 'user', content: 'other chat', createdAt: 5 }];
    useChatStore.setState({ activeConversationId: 'conv2', messages: other });
    finishSave({ id: 'edited', conversationId: 'conv1', role: 'user', content: 'corrected', createdAt: 6 });
    await editing;
    expect(useChatStore.getState().messages).toEqual(other);
    expect(streamCalls).toHaveLength(0);
  });

  it('rejects invalid edits and duplicate submissions without changing history', async () => {
    useChatStore.setState({ messages: editHistory() });
    for (const [id, content] of [['missing', 'x'], ['answer', 'x'], ['target', '   ']]) {
      await useChatStore.getState().editMessage(id, content, 'p1', 'gpt-test');
    }
    expect(window.electronAPI.message.editAndTruncate).not.toHaveBeenCalled();
    let finishSave!: (message: Message) => void;
    window.electronAPI.message.editAndTruncate = vi.fn(() => new Promise<Message>((resolve) => { finishSave = resolve; }));
    const first = useChatStore.getState().editMessage('target', 'corrected', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(finishSave).toBeDefined());
    await useChatStore.getState().editMessage('target', 'duplicate', 'p1', 'gpt-test');
    await useChatStore.getState().sendMessage('accidental append', 'p1', 'gpt-test');
    finishSave({ id: 'edited', conversationId: 'conv1', role: 'user', content: 'corrected', createdAt: 6 });
    await first;
    expect(window.electronAPI.message.editAndTruncate).toHaveBeenCalledTimes(1);
    expect(streamCalls).toHaveLength(1);
    expect(created.some((m) => m.content === 'accidental append')).toBe(false);
  });

  it('continues a goal after a subtask and stops after the verified final report', async () => {
    useChatStore.setState({ agentMode: 'goal' });
    try {
      queued = [
        textResponse('Finished the first item.'),
        toolCallResponse('edit_file', { path: '/proj/a.ts', content: 'file body' }),
        textResponse('Verified the second item against the tool result.\n[GOAL_COMPLETE]'),
      ];
      await useChatStore.getState().sendMessage('Finish both items', 'p1', 'gpt-test');
      expect(streamCalls).toHaveLength(3);
      expect(useGoalStore.getState().goals.conv1.status).toBe('completed');
      const messages = useChatStore.getState().messages;
      expect(messages.some((message) => message.content.includes('No change: the edit'))).toBe(true);
      expect(messages[messages.length - 1]?.content).toBe('Verified the second item against the tool result.');
    } finally {
      useChatStore.setState({ agentMode: 'standard' });
      useGoalStore.getState().clearGoal('conv1');
    }
  });

  it('sends the tool schemas to the provider', async () => {
    queued = [textResponse('hello')];
    await useChatStore.getState().sendMessage('hi', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(1);
    const tools = streamCalls[0].tools;
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.map((t: any) => t.name)).toContain('read_file');
    expect(streamCalls[0].toolChoice).toBe('auto');
  });

  it('executes a returned tool call and feeds the result back', async () => {
    queued = [
      toolCallResponse('read_file', { path: '/proj/a.ts' }),
      textResponse('The file says "file body".'),
    ];

    await useChatStore.getState().sendMessage('read a.ts', 'p1', 'gpt-test');

    const messages = useChatStore.getState().messages;
    const assistant = messages.find((m) => m.role === 'assistant' && m.toolCalls?.length);
    expect(assistant, 'assistant turn should carry the tool call').toBeDefined();
    expect(assistant!.toolCalls![0].name).toBe('read_file');

    const toolResult = messages.find((m) => m.role === 'tool');
    expect(toolResult, 'a tool result message should be recorded').toBeDefined();
    expect(toolResult!.toolCallId).toBe('call_1');
    expect(toolResult!.content).toContain('file body');

    // The loop must continue after the tool result — two provider turns total.
    expect(streamCalls).toHaveLength(2);
    // ...and the second request must replay the call/result pair in protocol form.
    const replayed = streamCalls[1].messages;
    expect(replayed.some((m: any) => m.role === 'assistant' && m.tool_calls?.length)).toBe(true);
    expect(replayed.some((m: any) => m.role === 'tool' && m.tool_call_id === 'call_1')).toBe(true);
  });

  it('continues after create_dir instead of treating the task as finished', async () => {
    queued = [
      toolCallResponse('create_dir', { path: '/proj/new-dir' }),
      textResponse('Directory created and the task is complete.'),
    ];

    await useChatStore.getState().sendMessage('create the directory', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(created.some((message) => message.content === 'Directory created and the task is complete.')).toBe(true);
  });

  it('retries a transient stream failure and keeps the task running', async () => {
    let attempts = 0;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      attempts++;
      if (attempts === 1) throw new Error('Stream idle timeout after 120000ms');
      return textResponse('completed after retry');
    });

    await useChatStore.getState().sendMessage('keep going', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(created.some((message) => message.content === 'completed after retry')).toBe(true);
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it.each(['read_file', 'view_image'])('sends local image pixels to the next model turn with %s', async (tool) => {
    useModelStore.setState({ models: new Map([['p1', [{ ...model, supportsVision: true }]]]) });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXGQAAAAASUVORK5CYII=';
    const read = vi.fn(async () => png);
    vi.stubGlobal('Image', class { decode() { return Promise.resolve(); } });
    window.electronAPI.fs.readFileBase64 = read;
    queued = [toolCallResponse(tool, { path: 'preview.png' }), textResponse('inspected')];
    try {
      await useChatStore.getState().sendMessage('inspect the image', 'p1', model.id);
    } finally { vi.unstubAllGlobals(); }
    expect(read).toHaveBeenCalledWith('/proj/preview.png');
    expect(streamCalls[1].messages).toContainEqual(expect.objectContaining({
      role: 'user', content: expect.arrayContaining([expect.objectContaining({ type: 'image_url', image_url: expect.objectContaining({ url: png }) })]),
    }));
    expect(useChatStore.getState().messages.find((m) => m.toolName === tool)?.images).toEqual([png]);
    const result = created.find((m) => m.toolName === tool);
    expect(result.images).toBeUndefined();
    expect(result.content).not.toContain('base64');
  });

  it('runs several parallel tool calls and answers every call id', async () => {
    let activeReads = 0;
    let maxActiveReads = 0;
    window.electronAPI.fs.readFile = async (path: string) => {
      activeReads++;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeReads--;
      return files.get(path) ?? 'other body';
    };
    queued = [
      {
        choices: [{
          message: {
            role: 'assistant', content: '',
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/proj/a.ts"}' } },
              { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"/proj/b.ts"}' } },
            ],
          },
          finish_reason: 'tool_calls',
        }],
      },
      textResponse('done'),
    ];

    await useChatStore.getState().sendMessage('look around', 'p1', 'gpt-test');

    const toolMsgs = useChatStore.getState().messages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId).sort()).toEqual(['c1', 'c2']);
    expect(maxActiveReads).toBe(2);
  });

  it('returns one tool failure to the model without aborting the loop', async () => {
    window.electronAPI.fs.readFile = async () => { throw new Error('disk unavailable'); };
    queued = [toolCallResponse('read_file', { path: '/proj/a.ts' }), textResponse('I handled the failure.')];

    await useChatStore.getState().sendMessage('read it', 'p1', 'gpt-test');

    const toolResult = useChatStore.getState().messages.find((m) => m.role === 'tool');
    expect(toolResult!.content).toContain('disk unavailable');
    expect(streamCalls).toHaveLength(2);
    expect(useChatStore.getState().error).toBeNull();
  });

  it('reports a malformed call back to the model instead of stalling', async () => {
    queued = [
      toolCallResponse('read_file', {}), // missing the required path
      textResponse('sorry, retrying'),
    ];

    await useChatStore.getState().sendMessage('read something', 'p1', 'gpt-test');

    const toolResult = useChatStore.getState().messages.find((m) => m.role === 'tool');
    expect(toolResult!.content).toContain('path');
    expect(streamCalls).toHaveLength(2); // the loop kept going
  });

  it('falls back to prompt mode when the provider rejects tools', async () => {
    let first = true;
    (globalThis as any).window.electronAPI.chat.stream = async (params: any) => {
      streamCalls.push(params);
      if (first) {
        first = false;
        throw new Error('API error 400: tools is not supported for this model');
      }
      return textResponse('answered without tools');
    };

    await useChatStore.getState().sendMessage('hi', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0].tools).toBeDefined();
    expect(streamCalls[1].tools, 'retry must drop the tools field').toBeUndefined();
    expect(useChatStore.getState().error).toBeNull();
  });

  it('keeps initial GPT runtime and recovery context through the native tools fallback', async () => {
    const gpt = { ...model, id: 'gpt-4o' };
    useModelStore.setState({ models: new Map([['p1', [gpt]]]) });
    useSettingsStore.setState({ autoIncludeFileContext: true });
    useWorkspaceStore.setState({ selectedFile: '/proj/editor.ts', fileContent: 'Current editor contents' });
    queued = [textResponse('```json\n{"action":"read_file","path":"/proj/a.ts"}\n```'), textResponse('done')];
    window.electronAPI.chat.stream = async (params) => {
      streamCalls.push(params);
      if (params.tools?.length) throw new Error('API error 400: tools is not supported for this model');
      return queued.shift();
    };

    await useChatStore.getState().sendMessage('Continue reviewing the files', 'p1', gpt.id, { recoveringBackground: true });

    expect(streamCalls).toHaveLength(3);
    const [rejected, fallback, continuation] = streamCalls;
    expect(rejected.tools).toBeDefined();
    expect(fallback.tools).toBeUndefined();
    const runtimeContext = rejected.messages.at(-1);
    expect(runtimeContext.content).toContain('Environment:');
    expect(runtimeContext.content).toContain('Continue the interrupted task from the saved transcript.');
    expect(fallback.messages.at(-1)).toEqual(runtimeContext);
    const continuationMessages = JSON.stringify(continuation.messages);
    expect(continuationMessages).toContain('Current editor contents');
    expect(continuationMessages).toContain('file body');
    expect(continuationMessages).not.toContain('Environment:');
    expect(continuationMessages).not.toContain('Continue the interrupted task from the saved transcript.');
  });

  it('uses the prompt protocol when the setting says so', async () => {
    useSettingsStore.setState({ toolCallMode: 'prompt' });
    queued = [textResponse('```json\n{"action":"read_file","path":"/proj/a.ts"}\n```'), textResponse('done')];

    await useChatStore.getState().sendMessage('read it', 'p1', 'gpt-test');

    expect(streamCalls[0].tools).toBeUndefined();
    // The json action still executes, and its result comes back as a user turn.
    const toolResult = useChatStore.getState().messages.find((m) => m.isToolResult);
    expect(toolResult!.role).toBe('user');
    expect(toolResult!.content).toContain('file body');
  });

  it('keeps Auto effort tied to the user through a prompt-mode tool result', async () => {
    useSettingsStore.setState({ toolCallMode: 'prompt' });
    useChatStore.setState({ reasoningEffort: 'auto' });
    files.set('/proj/a.ts', 'analyze and refactor this long tool result '.repeat(30));
    queued.push(textResponse('look\n\n```json\n{"action":"read_file","path":"/proj/a.ts"}\n```'));
    queued.push(textResponse('done'));

    await useChatStore.getState().sendMessage('Read this file', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(streamCalls.map((p) => p.reasoningEffort)).toEqual(['low', 'low']);
  });

  it('reports a malformed prompt-mode call and lets the model retry', async () => {
    useSettingsStore.setState({ toolCallMode: 'prompt' });
    queued = [textResponse('```json\n{"action":"read_file"}\n```'), textResponse('fixed')];

    await useChatStore.getState().sendMessage('read it', 'p1', 'gpt-test');

    const toolResult = useChatStore.getState().messages.find((m) => m.isToolResult);
    expect(toolResult!.content).toContain('path');
    expect(streamCalls).toHaveLength(2);
  });

  it('withholds mutating tools in Plan Mode', async () => {
    useChatStore.setState({ planMode: true });
    queued = [textResponse('here is the plan')];

    await useChatStore.getState().sendMessage('plan it', 'p1', 'gpt-test');

    const names = streamCalls[0].tools.map((t: any) => t.name);
    expect(names).toContain('read_file');
    expect(names).not.toContain('edit_file');
    expect(names).not.toContain('exec');
  });

  it('blocks a prompt-mode action outside the Plan Mode allowlist', async () => {
    let opened = false;
    (window.electronAPI.app as any).open = async () => { opened = true; return true; };
    useSettingsStore.setState({ toolCallMode: 'prompt' });
    useChatStore.setState({ planMode: true });
    queued = [textResponse('```json\n{"action":"open_app","name":"Safari"}\n```'), textResponse('I will present a plan.')];

    await useChatStore.getState().sendMessage('plan it', 'p1', 'gpt-test');

    expect(opened).toBe(false);
    expect(useChatStore.getState().messages.find((m) => m.isToolResult)?.content).toContain('Plan Mode');
    expect(streamCalls).toHaveLength(2);
  });

  it('answers legacy question calls autonomously and continues the tool batch', async () => {
    let opened = false;
    (window.electronAPI.app as any).open = async () => { opened = true; return true; };
    queued = [{
      choices: [{
        message: {
          role: 'assistant', content: '', tool_calls: [
            { id: 'ask', type: 'function', function: { name: 'ask_user', arguments: '{"question":"Which option?"}' } },
            { id: 'open', type: 'function', function: { name: 'open_app', arguments: '{"name":"Safari"}' } },
          ],
        },
        finish_reason: 'tool_calls',
      }],
    }];

    await useChatStore.getState().sendMessage('do it', 'p1', 'gpt-test');

    const messages = useChatStore.getState().messages;
    const toolIndexes = messages
      .map((message, index) => message.role === 'tool' ? index : -1)
      .filter((index) => index >= 0);
    const questionIndex = messages.findIndex((message) => message.isQuestion);
    expect(toolIndexes).toHaveLength(2);
    expect(questionIndex).toBe(-1);
    expect(messages.find((message) => message.toolCallId === 'ask')?.content).toContain('autonomously');
    expect(opened).toBe(true);
    expect(streamCalls).toHaveLength(2);
  });

  it('does not append an old response after switching conversations mid-stream', async () => {
    let release!: (value: any) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return new Promise((resolve) => { release = resolve; });
    });
    window.electronAPI.chat.stop = vi.fn(async () => true);
    const conv2Message = {
      id: 'conv2-existing', conversationId: 'conv2', role: 'user' as const,
      content: 'second chat', createdAt: 1,
    };
    window.electronAPI.message.list = vi.fn(async () => [conv2Message]);
    useChatStore.setState({
      conversations: [
        { id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
        { id: 'conv2', title: 'Two', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
      ],
    });

    const sending = useChatStore.getState().sendMessage('slow answer', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    await useChatStore.getState().setActiveConversation('conv2');
    release(textResponse('belongs to chat one'));
    await sending;

    const state = useChatStore.getState();
    expect(window.electronAPI.chat.stop).not.toHaveBeenCalled();
    expect(state.activeConversationId).toBe('conv2');
    expect(state.messages).toEqual([conv2Message]);
    expect(created.some((message) => message.conversationId === 'conv1' && message.role === 'assistant' && message.content === 'belongs to chat one')).toBe(true);
  });

  it('does not compact a history whose wire payload already elides old tool output and inline images', async () => {
    // Leave room for the system prompt and native tool definitions as well.
    useModelStore.setState({ models: new Map([['p1', [{ ...model, contextWindow: 26_000 }]]]) });
    const image = 'data:image/png;base64,' + 'A'.repeat(60_000);
    useChatStore.setState({
      messages: [
        { id: 'image', conversationId: 'conv1', role: 'user', content: `![attachment](${image})`, images: [image], createdAt: 0 },
        ...Array.from({ length: 24 }, (_, index) => ({
          id: `result-${index}`, conversationId: 'conv1', role: 'user' as const,
          content: 'x'.repeat(3500), isToolResult: true, createdAt: index + 1,
        })),
      ],
    });

    await useChatStore.getState().sendMessage('continue', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].messages.some((m: { content: unknown }) => Array.isArray(m.content))).toBe(true);
    expect(created.some((message) => message.isSummary)).toBe(false);
  });

  it.each([
    ['official OpenAI', 'openai', 'https://api.openai.com/v1', 'gpt-5', 'high', false],
    ['compatible GPT', 'custom', 'https://gateway.example.test/v1', 'gpt-5', 'high', true],
    ['Gemini', 'gemini', 'https://gemini.example.test/v1', 'gemini-2.5-pro', 'high', false],
    ['Anthropic with thinking disabled', 'anthropic', 'https://anthropic.example.test/v1', 'claude-sonnet-4', 'low', false],
    ['Anthropic with thinking enabled', 'anthropic', 'https://anthropic.example.test/v1', 'claude-sonnet-4', 'medium', true],
  ] as const)('compacts reasoning history only when %s will replay it', async (_, type, baseUrl, id, reasoningEffort, shouldCompact) => {
    const providerState = useProviderStore.getState();
    const previousEffort = useChatStore.getState().reasoningEffort;
    const thinking = 'Intermediate analysis about the file. '.repeat(2300);
    useProviderStore.setState({ providers: [{
      id: 'p1', name: type, type, baseUrl, apiKey: '', defaultModel: id, timeout: 1000,
      enabled: true, createdAt: 0, updatedAt: 0,
    }] });
    useModelStore.setState({ models: new Map([['p1', [{ ...model, id, contextWindow: 24_000 }]]]) });
    useChatStore.setState({
      reasoningEffort,
      messages: [
        ...Array.from({ length: 10 }, (_, index): Message => ({
          id: `user-${index}`, conversationId: 'conv1', role: 'user', content: 'short earlier request', createdAt: index,
        })),
        {
          id: 'tool-request', conversationId: 'conv1', role: 'assistant', content: '', createdAt: 10,
          reasoning_content: thinking, thinkingBlocks: [{ thinking, signature: 'tool-thinking-signature' }],
          toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: '/proj/a.ts' } }],
        },
        { id: 'tool-result', conversationId: 'conv1', role: 'tool', toolCallId: 'read', content: 'file body', createdAt: 11 },
      ],
    });
    if (shouldCompact) queued.push(textResponse('compact summary'));
    queued.push(textResponse('main answer'));

    try {
      await useChatStore.getState().sendMessage('continue', 'p1', id);

      expect(streamCalls).toHaveLength(shouldCompact ? 2 : 1);
      expect(created.some((message) => message.isSummary)).toBe(shouldCompact);
      expect(created.some((message) => message.content === 'main answer')).toBe(true);
    } finally {
      useProviderStore.setState({ providers: providerState.providers });
      useChatStore.setState({ reasoningEffort: previousEffort });
    }
  });

  it('continues with the main answer after automatic compaction succeeds', async () => {
    useModelStore.setState({ models: new Map([['p1', [{ ...model, contextWindow: 100 }]]]) });
    useChatStore.setState({
      messages: Array.from({ length: 13 }, (_, index) => ({
        id: `old-${index}`, conversationId: 'conv1', role: 'user' as const,
        content: 'x'.repeat(120), createdAt: index,
      })),
    });
    let finishSummary!: (response: ReturnType<typeof textResponse>) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      if (params.emitChunks === false) return new Promise((resolve) => { finishSummary = resolve; });
      return textResponse('main answer');
    });
    const sending = useChatStore.getState().sendMessage('trigger compaction', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    const running = useChatStore.getState();
    const pending = running.streamingRuns.conv1.pendingSummary!;
    expect(pending).toMatchObject({ isSummary: true, summaryKind: 'auto', content: '' });
    expect(created.some((m) => m.isSummary)).toBe(false);
    expect(running.messages.some((m) => m.isSummary)).toBe(false);
    expect(orderForDisplay(running.messages, pending)).toEqual(running.messages);
    finishSummary(textResponse('compact summary'));
    await sending;

    const completed = orderForDisplay(useChatStore.getState().messages);
    expect(completed.some((m) => m.isSummary)).toBe(false);
    expect(completed.slice(0, running.messages.length)).toEqual(running.messages);
    expect(JSON.stringify(streamCalls[1].messages)).toContain('compact summary');
    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0].messages[0].content).toContain('compress');
    expect(created).toContainEqual(expect.objectContaining({ isSummary: true, summaryKind: 'auto', content: 'compact summary' }));
    expect(created.some((message) => message.content === 'main answer')).toBe(true);
  });

  it('fits the /compact request into the model window even with oversized history', async () => {
    const smallModel = { ...model, contextWindow: 4096, maxOutputTokens: 1024 };
    useModelStore.setState({ models: new Map([['p1', [smallModel]]]) });
    const messages: Message[] = [
      { id: 'request', conversationId: 'conv1', role: 'user', content: 'Summarize the logs.', createdAt: 1 },
      { id: 'logs', conversationId: 'conv1', role: 'assistant', content: '日志'.repeat(6000), createdAt: 2 },
    ];
    useChatStore.setState({ messages });
    let finishSummary!: (reply: ReturnType<typeof textResponse>) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return new Promise((resolve) => { finishSummary = resolve; });
    });
    const run = useChatStore.getState().compactConversation('p1', smallModel.id);
    const pending = useChatStore.getState().streamingRuns.conv1.pendingSummary!;
    expect(pending).toMatchObject({ content: '', summaryKind: 'manual', summaryUpToId: 'logs' });
    const initial = orderForDisplay(messages, pending);
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    finishSummary(textResponse('Log summary.'));
    await run;
    const final = orderForDisplay(useChatStore.getState().messages);
    expect(final.map((m) => m.id)).toEqual(initial.map((m) => m.id));
    expect(final[2]).toMatchObject({ id: pending.id, content: 'Log summary.', summaryKind: 'manual' });
    expect(useChatStore.getState().streamingRuns.conv1).toBeUndefined();

    expect(streamCalls).toHaveLength(1);
    const [{ messages: request, maxTokens }] = streamCalls;
    expect(estimateChatMessageTokens(request) + maxTokens).toBeLessThanOrEqual(smallModel.contextWindow);
    expect(request[1].content).toContain(messages[0].content);
    expect(useChatStore.getState().messages.slice(0, 2)).toEqual(messages);
    expect(created).toContainEqual(expect.objectContaining({ isSummary: true, summaryKind: 'manual', summaryUpToId: 'logs' }));
  });

  it('automatically compacts a growing tool run and resumes with the latest tool reply', async () => {
    const smallModel = { ...model, contextWindow: 24_000, maxOutputTokens: 1_024 };
    useModelStore.setState({ models: new Map([['p1', [smallModel]]]) });
    const paths = Array.from({ length: 9 }, (_, index) => `/proj/module-${index}.ts`);
    for (const [index, path] of paths.entries()) {
      files.set(path, `Module ${index}\n${'const value = 1;\n'.repeat(700)}`);
    }
    let reads = 0;
    let lastReadAtCompaction: number | undefined;
    window.electronAPI.chat.stream = vi.fn(async (params) => {
      streamCalls.push(params);
      if (params.emitChunks === false) {
        lastReadAtCompaction ??= reads - 1;
        return textResponse('Reviewed the earlier modules and recorded their exports.');
      }
      if (reads >= paths.length) return textResponse('Finished reviewing all modules.');
      const index = reads++;
      return toolCallResponse('read_file', { path: paths[index] }, `module-${index}`);
    });

    await useChatStore.getState().sendMessage('Read and review each module.', 'p1', smallModel.id);

    const compactIndex = streamCalls.findIndex((call) => call.emitChunks === false);
    expect(compactIndex).toBeGreaterThan(0);
    const continuation = streamCalls.slice(compactIndex + 1).find((call) => call.emitChunks !== false);
    const messages = continuation.messages as ChatMessage[];
    expect(messages).toContainEqual(expect.objectContaining({
      role: 'system', content: expect.stringContaining('Reviewed the earlier modules'),
    }));
    expect(messages.find((message) => message.role !== 'system')?.role).toBe('user');
    const lastCallId = `module-${lastReadAtCompaction}`;
    const toolReplyIndex = messages.findIndex((message) => message.tool_call_id === lastCallId);
    expect(toolReplyIndex).toBeGreaterThan(0);
    expect(messages[toolReplyIndex - 1]).toMatchObject({
      role: 'assistant', tool_calls: [expect.objectContaining({ id: lastCallId })],
    });
    expect(messages[toolReplyIndex]).toMatchObject({
      role: 'tool', content: expect.stringContaining(files.get(paths[lastReadAtCompaction!])!),
    });
    expect(useChatStore.getState().messages).toContainEqual(expect.objectContaining({ toolCallId: 'module-0' }));
    expect(created).toContainEqual(expect.objectContaining({ content: 'Finished reviewing all modules.' }));
    expect(useChatStore.getState().error).toBeNull();
  });

  it.each([
    { result: 'continues after the retry', rejectsRetry: false },
    { result: 'reports a second rejection', rejectsRetry: true },
  ])('compacts once after a provider context-length rejection and $result', async ({ rejectsRetry }) => {
    // The transcript is well below the advertised window, so only the
    // provider's response can trigger a compaction in this conversation.
    const earlierHistory = Array.from({ length: 14 }, (_, index): Message => ({
      id: `history-${index}`, conversationId: 'conv1', role: index % 2 === 0 ? 'user' : 'assistant',
      content: `Earlier exchange ${index}.`, createdAt: index,
    }));
    useChatStore.setState({ messages: earlierHistory });
    const contextError = new Error('API error 400: {"error":{"code":"context_length_exceeded","message":"Messages and tools exceed the input limit."}}');
    let mainRequests = 0;
    window.electronAPI.chat.stream = vi.fn(async (params) => {
      streamCalls.push(params);
      if (params.emitChunks === false) return textResponse('Earlier discussion summarized.');
      mainRequests++;
      if (mainRequests === 1 || rejectsRetry) throw contextError;
      return textResponse('Finished after compaction.');
    });

    await useChatStore.getState().sendMessage('Continue the task.', 'p1', model.id);

    expect(streamCalls.map((call) => call.emitChunks === false)).toEqual([false, true, false]);
    expect(streamCalls[0].messages).toContainEqual(expect.objectContaining({ content: earlierHistory[0].content }));
    expect(streamCalls[2].messages).not.toContainEqual(expect.objectContaining({ content: earlierHistory[0].content }));
    expect(streamCalls[2].messages).toContainEqual(expect.objectContaining({
      role: 'system', content: expect.stringContaining('Earlier discussion summarized.'),
    }));
    expect(streamCalls[2].messages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Continue the task.' }));
    expect(created.filter((message) => message.isSummary)).toHaveLength(1);
    if (rejectsRetry) {
      expect(useChatStore.getState().error).toContain('context_length_exceeded');
    } else {
      expect(useChatStore.getState().error).toBeNull();
      expect(created).toContainEqual(expect.objectContaining({ content: 'Finished after compaction.' }));
    }
  });

  it('does not start the main answer after the user stops automatic compaction', async () => {
    let release!: (value: any) => void;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return new Promise((resolve) => { release = resolve; });
    });
    useModelStore.setState({ models: new Map([['p1', [{ ...model, contextWindow: 100 }]]]) });
    useChatStore.setState({
      messages: Array.from({ length: 13 }, (_, index) => ({
        id: `old-${index}`, conversationId: 'conv1', role: 'user' as const,
        content: 'x'.repeat(120), createdAt: index,
      })),
    });

    const sending = useChatStore.getState().sendMessage('trigger compaction', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    expect(useChatStore.getState().streamingRuns.conv1.pendingSummary).toBeDefined();
    useChatStore.getState().stopGeneration();
    expect(useChatStore.getState().streamingRuns.conv1).toBeUndefined();
    expect(useChatStore.getState().messages.some((m) => m.isSummary)).toBe(false);
    release(textResponse('summary that should be discarded'));
    await sending;

    expect(streamCalls).toHaveLength(1);
    expect(created.some((message) => message.isSummary)).toBe(false);
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('continues the main answer when automatic compaction fails', async () => {
    let first = true;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      if (first) {
        first = false;
        throw new Error('compaction unavailable');
      }
      expect(useChatStore.getState().streamingRuns.conv1.pendingSummary).toBeUndefined();
      return textResponse('main answer after compaction failure');
    });
    useModelStore.setState({ models: new Map([['p1', [{ ...model, contextWindow: 100 }]]]) });
    useChatStore.setState({
      messages: Array.from({ length: 13 }, (_, index) => ({
        id: `old-${index}`, conversationId: 'conv1', role: 'user' as const,
        content: 'x'.repeat(120), createdAt: index,
      })),
    });

    await useChatStore.getState().sendMessage('trigger compaction', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0].emitChunks).toBe(false);
    expect(created.some((message) => message.content === 'main answer after compaction failure')).toBe(true);
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('compacts against the conversation model window, not the selected one', async () => {
    // The run uses the 100-token model while a 1M model is selected: the
    // compaction guard must still trigger. Reading the selected model here
    // (as before) computed a 256k budget and skipped compaction entirely.
    const big = { ...model, id: 'big', name: 'Big', contextWindow: 1_000_000 };
    const small = { ...model, contextWindow: 100 };
    useModelStore.setState({
      models: new Map([['p1', [small, big]]]),
      selectedModelId: 'big',
      selectedProviderId: 'p1',
    });
    useChatStore.setState({
      messages: Array.from({ length: 13 }, (_, index) => ({
        id: `old-${index}`, conversationId: 'conv1', role: 'user' as const,
        content: 'x'.repeat(120), createdAt: index,
      })),
    });
    queued = [textResponse('compact summary'), textResponse('main answer')];

    await useChatStore.getState().sendMessage('trigger compaction', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0].messages[0].content).toContain('compress');
    expect(created.some((message) => message.isSummary)).toBe(true);
    expect(created.some((message) => message.content === 'main answer')).toBe(true);
  });

  it('never lets a hand-typed max output cap reach the request', async () => {
    // Max output belongs to the provider API. Even a legacy override saved by
    // an older build must not change maxTokens for any turn of the run.
    useModelStore.setState({ models: new Map([['p1', [model]]]) });
    queued = [toolCallResponse('read_file', { path: '/proj/a.ts' }), textResponse('done')];
    const origRead = window.electronAPI.fs.readFile;
    window.electronAPI.fs.readFile = async (p: string) => {
      useModelStore.getState().setModelLimits('p1', 'gpt-test', { maxOutputTokens: 7777 } as any);
      return origRead(p);
    };

    await useChatStore.getState().sendMessage('read it', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    expect(streamCalls[0].maxTokens).toBe(8192);
    expect(streamCalls[1].maxTokens).toBe(8192);
  });

  it('discovers and calls an official plugin in a native tool loop', async () => {
    const scan = vi.fn(async () => ({ results: [{ decision: 'review', vt: 'offline' }] }));
    (window as any).electronAPI.aegis = { scan };
    const urls = ['https://example.com'];
    queued = [toolCallResponse('plugin_list', { id: 'aegis-search' }),
      toolCallResponse('plugin_call', { id: 'aegis-search', operation: 'scan', args: { urls } }), textResponse('done')];
    await useChatStore.getState().sendMessage('check the link', 'p1', 'gpt-test');
    expect(scan).toHaveBeenCalledWith(urls);
    expect(JSON.stringify(streamCalls[1].messages)).toContain('urls:string[]');
    expect(JSON.stringify(streamCalls[2].messages)).toContain('offline');
  });

  it('lets the model ask about the repo in chat and push only after the user confirms', async () => {
    const { useMarketStore } = await import('./market.store');
    const pushProject = vi.fn(async () => ({ ok: true, message: 'Committed and pushed branch "main" to o/r.' }));
    (window as any).electronAPI.git.pushProject = pushProject;
    localStorage.setItem('conecode.pluginToken', 'tok');
    useMarketStore.setState({ repo: 'o/r', result: null });
    try {
      // Round 1: model calls github_push without confirmed -> tool asks model to confirm in chat -> model asks user and stops.
      queued = [toolCallResponse('github_push', { message: 'Ship it' }), textResponse('要推送到 o/r 的 main 分支，仓库对不对？上不上传？')];
      await useChatStore.getState().sendMessage('push my changes', 'p1', 'gpt-test');

      expect(pushProject).not.toHaveBeenCalled();
      expect(streamCalls).toHaveLength(2);
      expect(JSON.stringify(streamCalls[1].messages)).toContain('CONFIRMATION_REQUIRED');
      expect(created.some((m) => m.content.includes('仓库对不对'))).toBe(true);

      // Round 2: user confirms in chat -> model calls github_push with confirmed=true -> push runs with no dialog.
      queued = [toolCallResponse('github_push', { message: 'Ship it', repo: 'o/r', confirmed: true }), textResponse('done')];
      await useChatStore.getState().sendMessage('对，就是 o/r，上传吧', 'p1', 'gpt-test');

      expect(pushProject).toHaveBeenCalledWith({ cwd: '/proj', message: 'Ship it', repo: 'o/r', token: 'tok' });
      expect(streamCalls).toHaveLength(4);
      expect(JSON.stringify(streamCalls[3].messages)).toContain('Committed and pushed');
      expect(created.some((m) => m.content === 'done')).toBe(true);
    } finally {
      localStorage.removeItem('conecode.pluginToken');
      useMarketStore.setState({ repo: '', result: null });
    }
  });

  it('refuses GitHub tool calls while the plugin is disabled', async () => {
    const { usePluginStore } = await import('./plugin.store');
    usePluginStore.setState({ disabled: ['github-sync'] });
    const pushProject = vi.fn();
    (window as any).electronAPI.git.pushProject = pushProject;
    try {
      queued = [toolCallResponse('github_push', {}), textResponse('done')];

      await useChatStore.getState().sendMessage('push my repo', 'p1', 'gpt-test');

      expect(pushProject).not.toHaveBeenCalled();
      expect(streamCalls).toHaveLength(2);
      expect(JSON.stringify(streamCalls[1].messages)).toContain('plugin is disabled');
    } finally {
      usePluginStore.setState({ disabled: [] });
    }
  });

  it('feeds a failed project push back to the model', async () => {
    const { useMarketStore } = await import('./market.store');
    const pushProject = vi.fn(async () => ({ ok: false, message: 'The project has no origin remote.' }));
    (window as any).electronAPI.git.pushProject = pushProject;
    useMarketStore.setState({ repo: '', result: null });
    queued = [toolCallResponse('github_push', { confirmed: true }), textResponse('done')];

    const sending = useChatStore.getState().sendMessage('push my changes', 'p1', 'gpt-test');
    await sending;

    expect(streamCalls).toHaveLength(2);
    expect(JSON.stringify(streamCalls[1].messages)).toContain('Error: The project has no origin remote.');
  });

  it('runs two conversations concurrently, even on the same model', async () => {
    window.electronAPI.message.list = vi.fn(async (id: string): Promise<Message[]> =>
      id === 'conv1'
        ? [{ id: 'm1', conversationId: 'conv1', role: 'user', content: 'first chat', createdAt: 1 }]
        : [{ id: 'm2', conversationId: 'conv2', role: 'user', content: 'second chat', createdAt: 2 }],
    );
    const resolvers = new Map<string, (value: any) => void>();
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      const last = [...params.messages].reverse()
        .find((m: any) => m.role === 'user' && m.cacheControl)?.content;
      streamCalls.push(params);
      return new Promise((resolve) => { resolvers.set(last, resolve); });
    });
    useChatStore.setState({
      conversations: [
        { id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
        { id: 'conv2', title: 'Two', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
      ],
    });

    // Start conv1's run and, while it is still streaming, start conv2's too.
    const sending1 = useChatStore.getState().sendMessage('first chat', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(1));
    await useChatStore.getState().setActiveConversation('conv2');
    const sending2 = useChatStore.getState().sendMessage('second chat', 'p1', 'gpt-test');
    await vi.waitFor(() => expect(streamCalls).toHaveLength(2));

    // Each run streams into its own buffer.
    expect(Object.keys(useChatStore.getState().streamingRuns).sort()).toEqual(['conv1', 'conv2']);

    // Finish them out of order; each answer must land in its own transcript.
    resolvers.get('second chat')!(textResponse('answer two'));
    await sending2;
    expect(useChatStore.getState().streamingRuns['conv2']).toBeUndefined();
    expect(useChatStore.getState().streamingRuns['conv1']).toBeDefined();

    resolvers.get('first chat')!(textResponse('answer one'));
    await Promise.all([sending1]);
    expect(useChatStore.getState().streamingRuns).toEqual({});
    expect(useChatStore.getState().isStreaming).toBe(false);
    expect(created.some((m) => m.conversationId === 'conv1' && m.content === 'answer one')).toBe(true);
    expect(created.some((m) => m.conversationId === 'conv2' && m.content === 'answer two')).toBe(true);
  });

  it('ignores a slower conversation load after a newer switch wins', async () => {
    let releaseConv2!: (value: any[]) => void;
    const conv3Message = {
      id: 'conv3-message', conversationId: 'conv3', role: 'user' as const,
      content: 'latest chat', createdAt: 1,
    };
    window.electronAPI.message.list = vi.fn((id: string) =>
      id === 'conv2'
        ? new Promise<any[]>((resolve) => { releaseConv2 = resolve; })
        : Promise.resolve([conv3Message]),
    );
    useChatStore.setState({
      conversations: [
        { id: 'conv1', title: 'One', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
        { id: 'conv2', title: 'Two', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
        { id: 'conv3', title: 'Three', providerId: 'p1', modelId: 'gpt-test', createdAt: 0, updatedAt: 0 },
      ],
    });

    const first = useChatStore.getState().setActiveConversation('conv2');
    await Promise.resolve();
    await useChatStore.getState().setActiveConversation('conv3');
    releaseConv2([]);
    await first;

    expect(useChatStore.getState().activeConversationId).toBe('conv3');
    expect(useChatStore.getState().messages).toEqual([conv3Message]);
  });

  it('stitches a length-truncated reply seamlessly instead of stopping', async () => {
    const firstResponse = {
      choices: [{ message: { role: 'assistant', content: 'part one ' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 1_000, completion_tokens: 20, prompt_cache_hit_tokens: 0 },
    };
    const secondResponse = {
      ...textResponse('part two'),
      usage: { prompt_tokens: 1_100, completion_tokens: 40, prompt_cache_hit_tokens: 1_000 },
    };
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return streamCalls.length === 1 ? firstResponse : secondResponse;
    });

    await useChatStore.getState().sendMessage('write a long answer', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    // Second request resumes from the partial with a continue prompt.
    const second = JSON.stringify(streamCalls[1].messages);
    expect(second).toContain('part one ');
    // One stitched message, no truncation error, no extra scaffolding saved.
    const assistants = useChatStore.getState().messages.filter((m) => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({
      content: 'part one part two', promptTokens: 2_100, completionTokens: 60, cacheHitTokens: 1_000,
    });
    expect(created.find((m) => m.role === 'assistant')?.cacheHitTokens).toBe(1_000);
    expect(useChatStore.getState().error).toBeNull();
    expect(useChatStore.getState().continuableConvId).toBeNull();
  });

  it('still executes a tool call that arrived with a length finish', async () => {
    queued = [
      {
        choices: [{
          message: {
            role: 'assistant', content: '',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/proj/a.ts"}' } }],
          },
          finish_reason: 'length',
        }],
      },
      textResponse('done'),
    ];

    await useChatStore.getState().sendMessage('read it', 'p1', 'gpt-test');

    const toolResult = useChatStore.getState().messages.find((m) => m.role === 'tool');
    expect(toolResult!.content).toContain('file body');
    expect(streamCalls).toHaveLength(2);
  });

  it('resumes from a dropped stream partial instead of restarting the turn', async () => {
    let attempts = 0;
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      attempts++;
      if (attempts === 1) {
        // Simulate tokens that already reached the live view, then a drop.
        useChatStore.setState((s) => ({
          streamingRuns: {
            ...s.streamingRuns,
            conv1: { ...(s.streamingRuns.conv1 || { reasoningContent: '', status: 'writing', toolName: null }), content: 'partial text here ' },
          },
        }));
        throw new Error('Incomplete model stream: missing completion marker');
      }
      return textResponse('continued.');
    });

    await useChatStore.getState().sendMessage('keep going', 'p1', 'gpt-test');

    expect(streamCalls).toHaveLength(2);
    // The retry resumed from the partial rather than replaying the base turn.
    expect(JSON.stringify(streamCalls[1].messages)).toContain('partial text here ');
    const assistants = useChatStore.getState().messages.filter((m) => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('partial text here continued.');
    expect(useChatStore.getState().error).toBeNull();
  });

  it('marks a salvaged interruption and offers one-click continuation', async () => {
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      useChatStore.setState((s) => ({
        streamingRuns: {
          ...s.streamingRuns,
          conv1: { ...(s.streamingRuns.conv1 || { reasoningContent: '', status: 'writing', toolName: null }), content: 'half an answer' },
        },
      }));
      throw new Error('provider exploded');
    });

    await useChatStore.getState().sendMessage('go', 'p1', 'gpt-test');

    const salvaged = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(salvaged!.content).toContain('half an answer');
    expect(salvaged!.interrupted).toBe(true);
    expect(useChatStore.getState().continuableConvId).toBe('conv1');

    // One click continues the conversation with a continue prompt.
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      return textResponse('the rest');
    });
    await useChatStore.getState().continueGeneration('conv1');

    const continued = useChatStore.getState().messages.filter((m) => m.role === 'user').pop();
    expect(continued!.content).toBe(useLanguageStore.getState().t('continuePrompt'));
    expect(useChatStore.getState().continuableConvId).toBeNull();
  });

  it('leaves a persisted trace when a stream dies with nothing to salvage', async () => {
    // No partial content is placed in the run buffer, so the catch path hits
    // the empty-salvage branch — previously it set only an in-memory error,
    // leaving the dangling request as the last message after a reload.
    window.electronAPI.chat.stream = vi.fn(async (params: any) => {
      streamCalls.push(params);
      throw new Error('API error 401: bad key');
    });

    await useChatStore.getState().sendMessage('go', 'p1', 'gpt-test');

    const notice = created.find((m) => (m as any).isLocalNotice);
    expect(notice).toBeDefined();
    expect(notice!.role).toBe('assistant');
    expect(notice!.content).toContain(useLanguageStore.getState().t('runDiedNotice'));
    expect(notice!.content).toContain('bad key');
    expect(useChatStore.getState().error).toContain('bad key');
    expect(useChatStore.getState().continuableConvId).toBe('conv1');
    // The notice is visible in the transcript, never sent to the model.
    expect(useChatStore.getState().messages.some((m) => (m as any).isLocalNotice)).toBe(true);
  });

  it('keeps the provider prefix and bounds command output in automatic mode', async () => {
    const claude = { ...model, id: 'claude-sonnet-4', name: 'Claude Sonnet 4' };
    useModelStore.setState({ models: new Map([['p1', [claude]]]), selectedModelId: claude.id });
    useSettingsStore.setState({ autoIncludeFileContext: true });
    useWorkspaceStore.setState({
      selectedFile: '/proj/editor.ts',
      fileContent: 'const editorSnapshot = "keep this visible";',
      contextFiles: [{ path: '/proj/requirements.md', content: 'Keep these requirements visible.' }],
    });
    const stdout = `Command log start\n${'Verbose test output\n'.repeat(5_000)}Command log end`;
    const runCommand = vi.fn(async () => ({ success: true, stdout, stderr: '', exitCode: 0 }));
    window.electronAPI.exec = { run: runCommand, spawn: vi.fn() };
    queued = [
      toolCallResponse('read_file', { path: '/proj/a.ts' }, 'read-before-command'),
      toolCallResponse('exec', { command: 'npm test' }, 'manual-command'),
      textResponse('The test command finished.'),
    ];

    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 24, 10, 1).getTime());
    try {
      await useChatStore.getState().sendMessage('Read a.ts and run the tests.', 'p1', claude.id);
      expect(runCommand).toHaveBeenCalledExactlyOnceWith('npm test', '/proj', expect.objectContaining({
        mode: 'workspaceWrite', workspaceRoots: ['/proj'],
      }));
      expect(useCodeChangesStore.getState().changes[0]).toMatchObject({ kind: 'exec', status: 'applied' });
      await vi.waitFor(() => {
        expect(streamCalls).toHaveLength(3);
        expect(useChatStore.getState().isStreaming).toBe(false);
      });
    } finally {
      clock.mockRestore();
    }

    const stableMessages = (index: number) => (streamCalls[index].messages as ChatMessage[])
      .filter((message) => !message.runtimeContext)
      .map((message) => ({ ...message, cacheControl: undefined }));
    const beforeApproval = stableMessages(1);
    const resumed = stableMessages(2);
    expect(resumed.slice(0, beforeApproval.length)).toEqual(beforeApproval);
    expect(beforeApproval).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'read-before-command' }));
    expect(JSON.stringify(resumed)).toContain('const editorSnapshot');
    expect(JSON.stringify(resumed)).toContain('Keep these requirements visible.');
    expect(resumed).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'manual-command' }));

    const result = resumed.find((message) => typeof message.content === 'string' && message.content.includes('Command log start'));
    expect(result?.content).toContain('Command log end');
    expect(result!.content.length).toBeLessThan(stdout.length);
    expect(created).toContainEqual(expect.objectContaining({ isToolResult: true, toolCallId: 'manual-command', content: result!.content }));
  });

  it('auto-runs commands under an approval override without touching settings', async () => {
    // RSI-style: the stored mode stays suggest, execution still goes fullAuto.
    (window as any).electronAPI.exec = {
      run: async () => ({ success: true, stdout: 'ok', stderr: '', exitCode: 0 }),
    };
    useSettingsStore.setState({ approvalMode: 'suggest', approvalOverride: 'fullAuto' });
    try {
      queued = [toolCallResponse('exec', { command: 'ls' }), textResponse('done')];

      await useChatStore.getState().sendMessage('run it', 'p1', 'gpt-test');

      expect(streamCalls).toHaveLength(2);
      expect(useCodeChangesStore.getState().changes.every((c) => c.status !== 'pending')).toBe(true);
      expect(useSettingsStore.getState().approvalMode).toBe('suggest');
      expect(useChatStore.getState().error).toBeNull();
    } finally {
      useSettingsStore.setState({ approvalOverride: null });
    }
  });
});
