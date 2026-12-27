import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../stores/theme.store', () => ({ useThemeStore: vi.fn() }));
vi.mock('../../stores', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores')>();
  return {
    ...stores,
    useChatStore: Object.assign((select: (s: ReturnType<typeof stores.useChatStore.getState>) => unknown) =>
      select(stores.useChatStore.getState()), stores.useChatStore),
    useUIStore: Object.assign((select: (s: ReturnType<typeof stores.useUIStore.getState>) => unknown) =>
      select(stores.useUIStore.getState()), stores.useUIStore),
  };
});

import Sidebar from './Sidebar';
import { defaultRsiState } from '../../core/agents/rsiConversation';
import { useChatStore, useUIStore, useWorkspaceStore } from '../../stores';
import type { BackgroundTaskRecord, Conversation } from '../../types';

const chat: Conversation = {
  id: 'chat', title: 'Regular Chat conversation', providerId: 'provider', modelId: 'model',
  rootPath: null, isChatMode: true, createdAt: 1, updatedAt: 1,
};
const work: Conversation = {
  ...chat, id: 'work', title: 'Regular Work conversation', rootPath: '/project', isChatMode: false,
};
const backgroundTask: BackgroundTaskRecord = {
  status: 'running', source: 'chat', startedAt: 1, promptId: 'prompt', finishedAt: null, unseen: false,
};

describe('sidebar folder history', () => {
  const run = { content: '', reasoningContent: '', status: null, toolName: null, retry: null, streamedTokens: 0 };
  beforeEach(() => {
    useUIStore.setState({ viewMode: 'work' });
    useChatStore.setState({ agentMode: 'standard', activeConversationId: work.id, streamingRuns: {} });
  });

  it('keeps every running row above the selection and folds finished rows per project', () => {
    useChatStore.setState({
      conversations: [work, { ...work, id: 'old', title: 'Old row' },
        { ...work, id: 'a', title: 'Task A' }, { ...work, id: 'b', title: 'Task B' },
        { ...work, rootPath: '/other', id: 'past', title: 'Past row' },
        { ...work, rootPath: '/other', id: 'new', title: 'Newest row', updatedAt: 5 }],
      streamingRuns: { a: run, b: run },
    });
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/Task A.*Task B.*Regular Work conversation/s);
    expect(html).toContain('Newest row');
    expect(html).not.toMatch(/Old row|Past row/);
    useChatStore.setState({ streamingRuns: {} });
    const finished = renderToStaticMarkup(<Sidebar />);
    expect(finished).not.toMatch(/Task A|Task B/);
    expect(finished).toContain(work.title);
  });

  it('renders the same project header in Work and RSI, even from Chat', () => {
    const header = () => renderToStaticMarkup(<Sidebar />).match(/<button title="\/project"[^>]*>.*?<\/button>/s)?.[0];
    useChatStore.setState({ conversations: [work] });
    const workHeader = header();
    expect(workHeader).toContain('aria-expanded="true"');
    useUIStore.setState({ viewMode: 'chat' });
    useChatStore.setState({ agentMode: 'rsi', conversations: [{ ...work, agentMode: 'rsi', rsi: defaultRsiState() }] });
    expect(header()).toBe(workHeader);
  });

  it('keeps RSI runs visible between streams', () => {
    const rsi = { ...work, agentMode: 'rsi' as const, rsi: defaultRsiState() };
    useChatStore.setState({ agentMode: 'rsi', conversations: [rsi,
      { ...rsi, id: 'old', title: 'Earlier run' },
      { ...rsi, id: 'live', title: 'Live run', rsi: { ...rsi.rsi, status: 'running' } },
    ] });
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/Live run.*Regular Work conversation/s);
    expect(html).not.toContain('Earlier run');
  });

  it('keeps extra workspace folders under the primary project instead of separate groups', () => {
    const prevWorkspace = useWorkspaceStore.getState();
    const prevUi = useUIStore.getState();
    try {
      useWorkspaceStore.setState({ rootPath: '/project', extraRoots: [{ path: '/project-web', files: [] }] });
      useUIStore.setState({ workProjectPaths: ['/project'], projectNames: { '/project': '联合工作区' }, viewMode: 'work' });
      useChatStore.setState({
        agentMode: 'standard',
        conversations: [{ ...work, title: 'Multi root chat', extraRoots: ['/project-web'] }],
      });
      const html = renderToStaticMarkup(<Sidebar />);
      expect(html).toContain('title="/project"');
      expect(html).toContain('联合工作区');
      expect(html).not.toContain('title="/project-web"');
    } finally {
      useWorkspaceStore.setState({ rootPath: prevWorkspace.rootPath, extraRoots: prevWorkspace.extraRoots });
      useUIStore.setState({ workProjectPaths: prevUi.workProjectPaths, projectNames: prevUi.projectNames });
      useChatStore.setState({ conversations: [] });
    }
  });
});

describe('sidebar background tasks', () => {
  beforeEach(() => {
    useChatStore.setState({
      agentMode: 'standard',
      conversations: [
        chat, work,
        { ...chat, id: 'bg-chat', title: 'Detached Chat task', backgroundTask },
        { ...work, id: 'bg-work', title: 'Detached Work task', backgroundTask },
        { ...chat, id: 'bg-archive', title: 'Archived background task', archivedAt: 2, backgroundTask },
        { ...chat, id: 'bg-dismissed', title: 'Dismissed task', backgroundTask: { ...backgroundTask, dismissed: true } },
      ],
    });
  });

  it.each([
    ['chat', chat.title],
    ['work', work.title],
  ] as const)('keeps detached tasks out of the %s history and archive', (viewMode, title) => {
    useUIStore.setState({ viewMode });

    const html = renderToStaticMarkup(<Sidebar />);

    expect(html).toContain(title);
    expect(html).not.toContain('Detached Chat task');
    expect(html).not.toContain('Detached Work task');
    expect(html).not.toContain('Dismissed task');
    expect(html).not.toContain('sidebar-conversation-archive');
  });
});
