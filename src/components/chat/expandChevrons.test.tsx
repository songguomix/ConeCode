import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ActivityDisclosure from './ActivityDisclosure';
import ResponseAlert from './ResponseAlert';
import TodoList from './TodoList';
import { useLanguageStore } from '../../stores/language.store';
import type { WorkProcess } from './workProcess';

vi.mock('../../stores/theme.store', () => ({
  useThemeStore: (select?: (s: { theme: string }) => unknown) => select ? select({ theme: 'light' }) : { theme: 'light' },
}));

vi.mock('../../stores/todos.store', () => ({
  useTodosStore: (select: (s: unknown) => unknown) => select({
    todos: [{ content: '写测试', status: 'pending' }], removeTodo: () => {}, clearTodos: () => {},
  }),
}));

const process: WorkProcess = {
  startId: 'm1',
  finalId: 'm2',
  kinds: ['Read'],
  messageIds: new Set(['m1']),
  steps: [{
    id: 's1', kind: 'Read', verbKey: 'activityReadDone', detail: 'a.ts', title: 'a.ts',
    status: 'done', output: 'file body',
  }],
};

beforeEach(() => {
  useLanguageStore.getState().setLocale('zh');
});

describe('expand chevron semantics', () => {
  it('points a work-process disclosure right when collapsed and down when expanded without shrinking', () => {
    const closed = renderToStaticMarkup(
      <ActivityDisclosure process={process} open={false} onToggle={() => {}} content="" />,
    );
    const open = renderToStaticMarkup(
      <ActivityDisclosure process={process} open onToggle={() => {}} content="" />,
    );
    // FiChevronRight polyline; right → rotate-90 (down), never right → upside-down chevron.
    expect(closed).toContain('points="9 18 15 12 9 6"');
    expect(closed).toContain('shrink-0');
    expect(closed).not.toContain('rotate-90');
    expect(open).toContain('rotate-90');
    expect(open).not.toContain('rotate-180');
  });

  it('uses the same right-to-down rule for response alerts and todos', () => {
    const alertHtml = renderToStaticMarkup(
      <ResponseAlert health={{ latest: null, previous: null, samples: 0, fingerprintChanged: false, reasoning: 0, interruptions: 0 } as never} model="test" onDismiss={() => {}} />,
    );
    expect(alertHtml).toContain('points="9 18 15 12 9 6"');
    expect(alertHtml).toContain('group-open:rotate-90');
    expect(alertHtml).toContain('shrink-0');

    const todoClosed = renderToStaticMarkup(<TodoList />);
    expect(todoClosed).toContain('points="9 18 15 12 9 6"');
    expect(todoClosed).toContain('shrink-0');
    // Match the composer column (ChatInput columnClass) width and gutter.
    expect(todoClosed).toContain('max-w-[770px] mx-auto w-full px-4');
    expect(todoClosed).not.toContain('max-w-[900px]');
  });
});
