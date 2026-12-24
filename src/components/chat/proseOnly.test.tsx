import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../../types';
import MessageBubble from './MessageBubble';

vi.mock('../../stores/theme.store', () => ({
  useThemeStore: (select?: (s: { theme: string }) => unknown) => select ? select({ theme: 'light' }) : { theme: 'light' },
}));

const toolPath = '/repo/only-in-toolcall.ts';
const message: Message = {
  id: 'm1',
  conversationId: 'c',
  role: 'assistant',
  content: '我先读一下这个文件，然后告诉你结果。',
  modelId: 'test-model',
  createdAt: 0,
  toolCalls: [{ id: 't1', name: 'read_file', arguments: { path: toolPath } }],
};

describe('MessageBubble proseOnly', () => {
  it('renders assistant speech without tool-call cards when proseOnly is set', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} proseOnly />);
    expect(html).toContain('我先读一下这个文件');
    expect(html).not.toContain('only-in-toolcall.ts');
  });

  it('keeps normal tool-call card rendering when proseOnly is not set', () => {
    const html = renderToStaticMarkup(<MessageBubble message={message} />);
    expect(html).toContain('我先读一下这个文件');
    expect(html).toContain('only-in-toolcall.ts');
  });
});
