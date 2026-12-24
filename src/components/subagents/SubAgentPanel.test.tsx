import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import SubAgentPanel from './SubAgentPanel';

vi.mock('../../stores', () => ({
  useLanguageStore: () => ({ locale: 'en', t: (key: string) => key }),
  useUIStore: () => vi.fn(),
  useChatStore: () => [{ id: 'parent', title: 'Parent chat' }],
}));
vi.mock('../chat/MessageContent', () => ({ default: () => null }));
vi.mock('../../stores/subAgents.store', () => ({
  useSubAgentHistory: () => ({ runs: [
    { id: 'live', conversationId: 'loading', task: 'Live research', status: 'running', startedAt: 3 },
  ] }),
}));
vi.mock('../../stores/background.store', () => ({
  useBackgroundStore: (select: Function) => select({ tasks: {
    child: { conversationId: 'child', parentConversationId: 'parent', title: 'Delegated work', status: 'waiting', reason: 'approval', startedAt: 2 },
    manual: { conversationId: 'manual', title: 'Manual job', status: 'running', startedAt: 1 },
  } }),
}));

it('lists delegated background work with its parent and current status, excluding manual jobs', () => {
  const html = renderToStaticMarkup(<SubAgentPanel />);
  expect(html).toContain('Parent chat');
  expect(html).toContain('Delegated work');
  expect(html).toContain('pendingApproval');
  expect(html).not.toContain('Manual job');
});

it('shows live research even before its parent title is available', () => {
  expect(renderToStaticMarkup(<SubAgentPanel />)).toContain('Live research');
});
