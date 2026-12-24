import { describe, expect, it } from 'vitest';
import type { Message } from '../../types';
import { isVisibleAssistantProse, transcriptProcesses } from './workProcess';
const msg = (id: string, patch: Partial<Message> = {}): Message => ({ id, conversationId: 'c', role: 'assistant', content: 'text', createdAt: 0, ...patch });

describe('isVisibleAssistantProse', () => {
  it('distinguishes AI speech from pure tool payloads and tool results', () => {
    expect(isVisibleAssistantProse(msg('a', { content: '我先看一下这个文件。' }))).toBe(true);
    expect(isVisibleAssistantProse(msg('b', { content: '```json\n{"action":"read_file","path":"a.ts"}\n```' }))).toBe(false);
    expect(isVisibleAssistantProse(msg('c', {
      content: '先读文件\n```json\n{"action":"read_file","path":"a.ts"}\n```',
    }))).toBe(true);
    expect(isVisibleAssistantProse(msg('d', { role: 'tool', isToolResult: true, content: 'file body' }))).toBe(false);
    expect(isVisibleAssistantProse(msg('e', { isSummary: true, content: 'summary' }))).toBe(false);
    expect(isVisibleAssistantProse(msg('f', { content: '[SUGGEST_WORK_MODE]' }))).toBe(false);
  });
});

it('never folds AI prose into non-tool work-process groups, even in Work mode', () => {
  const messages = [
    msg('u', { role: 'user', content: '改一下' }),
    msg('step', { content: '我先分析现有实现。' }),
    msg('tool', { role: 'user', isToolResult: true, content: 'legacy tool output' }),
    msg('final', { content: '已经改好了。' }),
  ];
  expect(transcriptProcesses(messages, false, new Set(), true, new Set())).toEqual([]);
});

it('folds a live batch immediately and retains the same disclosure when results arrive', () => {
  const batch = msg('batch', { content: '', toolCalls: [
    { id: 'a', name: 'read_file', arguments: { path: '/src/a.ts' } },
    { id: 'b', name: 'exec', arguments: { command: 'npm test' } },
  ] });
  const live = [msg('u', { role: 'user' }), batch];
  const group = (messages: Message[], pending = new Set<string>()) =>
    transcriptProcesses(messages, true, pending, true, new Set())[0];
  expect(group(live)).toMatchObject({ startId: 'batch', kinds: ['Read', 'Command'], running: true });
  expect(group(live, new Set(['batch']))).toBeUndefined();
  const done = group([...live, msg('result', { role: 'tool', toolName: 'exec', isToolResult: true }), msg('answer')]);
  expect(done.startId).toBe('batch');
  expect([...done.messageIds]).toEqual(['batch', 'result']);
  expect(done.running).toBe(false);
});

it('folds file modifications and merges consecutive tool batches into one block with steps', () => {
  const messages = [
    msg('u', { role: 'user', content: '改一下' }),
    msg('b1', { content: '', toolCalls: [{ id: 'e1', name: 'edit_file', arguments: { path: '/repo/src/a.ts' } }] }),
    msg('r1', { role: 'tool', toolCallId: 'e1', content: 'Updated a.ts' }),
    msg('b2', { content: '', toolCalls: [
      { id: 'e2', name: 'create_file', arguments: { path: '/repo/src/b.ts' } },
      { id: 'c1', name: 'exec', arguments: { command: 'npm test' } },
    ] }),
    msg('r2', { role: 'tool', toolCallId: 'e2', content: 'Created b.ts' }),
    msg('r3', { role: 'tool', toolCallId: 'c1', content: 'Error: 1 test failed' }),
    msg('final', { content: '修改完成，有一处测试失败。' }),
  ];
  const groups = transcriptProcesses(messages, false, new Set(), true, new Set());
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ startId: 'b1', kinds: ['Edit', 'Command'], incomplete: true, running: false });
  expect([...groups[0].messageIds]).toEqual(['b1', 'r1', 'b2', 'r2', 'r3']);
  expect(groups[0].steps?.map((step) => [step.verbKey, step.detail, step.status])).toEqual([
    ['edit', 'a.ts', 'done'],
    ['create', 'b.ts', 'done'],
    ['run', 'npm test', 'failed'],
  ]);
});

it('keeps prose from every member of merged tool batches in messageIds so it can render outside', () => {
  const messages = [
    msg('b1', { content: '先读 A 文件', toolCalls: [{ id: 'r1', name: 'read_file', arguments: { path: '/a.ts' } }] }),
    msg('tr1', { role: 'tool', toolCallId: 'r1', isToolResult: true, content: 'ok' }),
    msg('b2', { content: '再读 B 文件', toolCalls: [{ id: 'r2', name: 'read_file', arguments: { path: '/b.ts' } }] }),
    msg('tr2', { role: 'tool', toolCallId: 'r2', isToolResult: true, content: 'ok' }),
  ];
  const groups = transcriptProcesses(messages, false, new Set(), true, new Set());
  expect(groups).toHaveLength(1);
  const proseIds = [...groups[0].messageIds].filter((id) => isVisibleAssistantProse(messages.find((m) => m.id === id)!));
  expect(proseIds).toEqual(['b1', 'b2']);
});

it('does not merge tool batches separated by user-facing assistant prose', () => {
  const messages = [
    msg('b1', { toolCalls: [{ id: 'r', name: 'read_file', arguments: { path: '/a.ts' } }] }),
    msg('tr', { role: 'tool', isToolResult: true, content: 'ok' }),
    msg('note', { content: '再看第二个文件。' }),
    msg('b2', { toolCalls: [{ id: 'r2', name: 'read_file', arguments: { path: '/b.ts' } }] }),
  ];
  const groups = transcriptProcesses(messages, true, new Set(), false, new Set());
  expect(groups.map((group) => group.startId)).toEqual(['b1', 'b2']);
});

it('folds mixed utility tool batches (update_todos, perf_snapshot) together with commands and results', () => {
  const messages = [
    msg('u', { role: 'user', content: '跑一下测试' }),
    msg('b1', { content: '', toolCalls: [
      { id: 't1', name: 'update_todos', arguments: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }] } },
      { id: 'e1', name: 'exec', arguments: { command: 'npm test' } },
    ] }),
    msg('r1', { role: 'tool', toolCallId: 't1', isToolResult: true, content: 'ConeCode update_todos: ok' }),
    msg('r2', { role: 'tool', toolCallId: 'e1', isToolResult: true, content: 'passed' }),
    msg('b2', { content: '', thinkingBlocks: [{ thinking: 'check perf' }], toolCalls: [{ id: 'p1', name: 'perf_snapshot', arguments: {} }] }),
    msg('r3', { role: 'tool', toolCallId: 'p1', isToolResult: true, content: 'heap ok' }),
    msg('final', { content: '测试通过，性能正常。' }),
  ];
  const groups = transcriptProcesses(messages, false, new Set(), true, new Set());
  expect(groups).toHaveLength(1);
  expect(groups[0].startId).toBe('b1');
  expect(groups[0].kinds).toEqual(['Tool', 'Command']);
  expect([...groups[0].messageIds]).toEqual(['b1', 'r1', 'r2', 'b2', 'r3']);
  expect(groups[0].steps?.map((s) => [s.verbKey, s.detail])).toEqual([
    ['todos', '1/2'],
    ['run', 'npm test'],
    ['perf_snapshot', ''],
  ]);
});
