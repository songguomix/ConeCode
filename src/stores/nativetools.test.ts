import { describe, it, expect } from 'vitest';
import { extractToolCalls, toolCallToAction, buildApiMessages, contextMessagesForUsage, isToolUnsupportedError, truncateToolResult, toolResultLimitForBatch, orderForDisplay, conversationContinuable, MAX_TOOL_RESULT_CHARS, TOOL_RESULTS_KEPT_LIVE } from './chat.store';
import type { Message } from '../types';

const msg = (m: Partial<Message>): Message => ({
  id: m.id || Math.random().toString(36).slice(2),
  conversationId: 'c1',
  role: 'user',
  content: '',
  createdAt: 0,
  ...m,
} as Message);

describe('extractToolCalls', () => {
  it('reads OpenAI tool_calls and parses their argument JSON', () => {
    const calls = extractToolCalls({
      choices: [{ message: { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/a"}' } }] } }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ id: 'call_1', name: 'read_file', arguments: { path: '/a' } });
    // The raw JSON is kept so it can be echoed back to the provider verbatim.
    expect(calls[0].rawArguments).toBe('{"path":"/a"}');
  });

  it('survives truncated argument JSON instead of throwing', () => {
    const calls = extractToolCalls({
      choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'read_file', arguments: '{"path":"/a' } }] } }],
    });
    expect(calls[0].arguments).toEqual({});
  });

  it('reads Anthropic tool_use blocks', () => {
    const calls = extractToolCalls({
      content: [
        { type: 'text', text: 'let me look' },
        { type: 'tool_use', id: 'toolu_1', name: 'list_dir', input: { path: '/x' } },
      ],
    });
    expect(calls).toEqual([{ id: 'toolu_1', name: 'list_dir', arguments: { path: '/x' } }]);
  });

  it('accepts providers that JSON-encode already structured arguments', () => {
    const calls = extractToolCalls({
      content: [{ type: 'tool_use', id: 'x', name: 'read_file', input: '{"path":"/x"}' }],
    });
    expect(calls[0].arguments).toEqual({ path: '/x' });
  });

  it('repairs duplicate ids in a parallel batch', () => {
    const calls = extractToolCalls({
      choices: [{ message: { tool_calls: [
        { id: 'same', function: { name: 'read_file', arguments: '{"path":"/a"}' } },
        { id: 'same', function: { name: 'read_file', arguments: '{"path":"/b"}' } },
      ] } }],
    });
    expect(new Set(calls.map((call) => call.id)).size).toBe(2);
    expect(calls[0].id).toBe('same');
  });

  it('reads Gemini functionCall parts', () => {
    const calls = extractToolCalls({
      candidates: [{ content: { parts: [{ text: 'ok' }, { functionCall: { name: 'search', args: { query: 'q' } } }] } }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: 'search', arguments: { query: 'q' } });
  });

  it('returns nothing for a plain text turn', () => {
    expect(extractToolCalls({ choices: [{ message: { content: 'hi' } }] })).toEqual([]);
    expect(extractToolCalls(null)).toEqual([]);
  });
});

describe('toolCallToAction', () => {
  it('maps a builtin call onto the executor action', () => {
    const r = toolCallToAction({ name: 'read_file', arguments: { path: '/a' } });
    expect(r).toEqual({ action: { action: 'read_file', path: '/a' } });
  });

  it('rejects an unknown tool', () => {
    const r = toolCallToAction({ name: 'rm_rf_everything', arguments: {} });
    expect('error' in r && r.error).toContain('unknown tool');
  });

  it('rejects a call with missing required arguments', () => {
    const r = toolCallToAction({ name: 'read_file', arguments: {} });
    expect('error' in r && r.error).toContain('path');
  });

  it('routes MCP calls back to their server and tool', () => {
    const r = toolCallToAction(
      { name: 'mcp__files__read_text', arguments: { p: 1 } },
      [{ server: 'files', name: 'read_text' }],
    );
    expect(r).toEqual({ action: { action: 'mcp_call', server: 'files', tool: 'read_text', args: { p: 1 } } });
  });

  it('never lets arguments override the action name', () => {
    const r = toolCallToAction({ name: 'read_file', arguments: { path: '/a', action: 'exec' } });
    expect('action' in r && r.action.action).toBe('read_file');
  });
});

describe('buildApiMessages', () => {
  it('keeps a matched tool_call / tool_result pair intact', () => {
    const out = buildApiMessages([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: '/a' } }] }),
      msg({ role: 'tool', content: 'contents', toolCallId: 'c1', toolName: 'read_file', isToolResult: true }),
    ]);
    expect(out[1].tool_calls).toHaveLength(1);
    expect(out[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
  });

  it('demotes an unanswered assistant tool call to plain text', () => {
    // Happens when the user stops generation between the call and its result —
    // sending it as-is would make the provider reject the whole request.
    const out = buildApiMessages([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'reading', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: '/a' } }] }),
    ]);
    expect(out[1].tool_calls).toBeUndefined();
    expect(out[1].content).toContain('Interrupted');
    expect(out[1].content).toContain('read_file');
  });

  it('demotes an orphaned tool result to a user message', () => {
    // Happens when compaction drops the assistant turn that made the call.
    const out = buildApiMessages([
      msg({ role: 'tool', content: 'stale result', toolCallId: 'gone', isToolResult: true }),
    ]);
    expect(out[0]).toEqual({ role: 'user', content: 'stale result' });
  });

  it('drops local UI notices', () => {
    const out = buildApiMessages([
      msg({ role: 'assistant', content: '/help output', isLocalNotice: true }),
      msg({ role: 'user', content: 'hello' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].content).toBe('hello');
  });

  it('answers every call of a multi-call turn', () => {
    const out = buildApiMessages([
      msg({
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'a', name: 'read_file', arguments: { path: '/a' } },
          { id: 'b', name: 'read_file', arguments: { path: '/b' } },
        ],
      }),
      msg({ role: 'tool', content: 'A', toolCallId: 'a', isToolResult: true }),
      msg({ role: 'tool', content: 'B', toolCallId: 'b', isToolResult: true }),
    ]);
    expect(out[0].tool_calls).toHaveLength(2);
    expect(out.filter((m) => m.role === 'tool')).toHaveLength(2);
  });

  it('delivers native screenshot attachments after all tool replies from their batch', () => {
    const first = 'data:image/png;base64,Zmlyc3Q=';
    const second = 'data:image/png;base64,c2Vjb25k';
    const out = buildApiMessages([
      msg({ role: 'assistant', toolCalls: [
        { id: 'window', name: 'auto_screenshot', arguments: {} },
        { id: 'state', name: 'git_status', arguments: {} },
        { id: 'preview', name: 'auto_screenshot', arguments: {} },
      ] }),
      msg({ role: 'tool', content: 'Window', toolCallId: 'window', images: [first] }),
      msg({ role: 'tool', content: 'State', toolCallId: 'state' }),
      msg({ role: 'tool', content: 'Preview', toolCallId: 'preview', images: [second] }),
      msg({ role: 'assistant', content: 'I checked both images.' }),
    ]);
    expect(out.map((m) => m.role)).toEqual(['assistant', 'tool', 'tool', 'tool', 'user', 'assistant']);
    expect(out.slice(1, 4).map((m) => m.tool_call_id)).toEqual(['window', 'state', 'preview']);
    expect(out[4].content).toEqual([first, second].map((url) => ({ type: 'image_url', image_url: { url, detail: 'auto' } })));
  });

  it('demotes the whole turn when only some calls were answered', () => {
    const out = buildApiMessages([
      msg({
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'a', name: 'read_file', arguments: { path: '/a' } },
          { id: 'b', name: 'read_file', arguments: { path: '/b' } },
        ],
      }),
      msg({ role: 'tool', content: 'A', toolCallId: 'a', isToolResult: true }),
    ]);
    expect(out[0].tool_calls).toBeUndefined();
    expect(out[1].role).toBe('user'); // the orphaned result, demoted
  });

  it('keeps the wire prefix unchanged between batched evictions', () => {
    const big = 'R'.repeat(5000);
    const live = Array.from({ length: TOOL_RESULTS_KEPT_LIVE + 4 }, (_, i) =>
      msg({ role: 'tool', content: `result ${i} ${big}`, toolCallId: `old${i}`, isToolResult: true }));
    const out = buildApiMessages(live);
    // At the end of a batch the full budget is in use.
    for (const m of out.slice(-TOOL_RESULTS_KEPT_LIVE)) {
      expect(m.content).toContain(big);
    }
    for (let i = 0; i < 4; i++) {
      expect(out[i].content.length).toBeLessThan(1000);
      expect(out[i].content).toContain('elided');
      expect(out[i].content).toContain(`result ${i}`); // head is kept
    }
    const prior = buildApiMessages(live.slice(0, -1));
    expect(out.slice(0, prior.length)).toEqual(prior);
  });

  it('shares the tool-result budget with prompt-mode user tool results', () => {
    const big = 'P'.repeat(5000);
    // The oldest prompt-mode result collapses along with the oldest native
    // results once the user starts the next turn.
    const out = buildApiMessages([
      msg({ role: 'user', content: `old prompt result ${big}`, isToolResult: true }),
      ...Array.from({ length: TOOL_RESULTS_KEPT_LIVE }, (_, i) =>
        msg({ role: 'tool', content: `result ${i} ${big}`, toolCallId: `t${i}`, isToolResult: true })),
      msg({ role: 'user', content: 'Continue with the next task.' }),
    ]);
    expect(out[0].content.length).toBeLessThan(1000);
    expect(out[0].content).toContain('elided');
    expect(out[0].content).toContain('old prompt result'); // head is kept
  });

  it('frees room in batches when a single user turn fills the tool output budget', () => {
    const results = Array.from({ length: TOOL_RESULTS_KEPT_LIVE + 2 }, (_, index) => msg({
      role: 'user', isToolResult: true, content: String(index).padEnd(MAX_TOOL_RESULT_CHARS, 'x'),
    }));
    const user = msg({ content: 'Run the tests.' });
    const before = buildApiMessages([user, ...results.slice(0, -2)]);
    const after = buildApiMessages([user, ...results.slice(0, -1)]);
    const next = buildApiMessages([user, ...results]);

    expect(before[1].content).toBe(results[0].content);
    expect(after[1].content).toContain('older tool result elided');
    expect(after[after.length - 1].content).toBe(results[results.length - 2].content);
    expect(next.slice(0, after.length)).toEqual(after);
    expect(next[next.length - 1].content).toBe(results[results.length - 1].content);
  });

  it('replaces inline base64 images in text with a stub', () => {
    const dataUrl = 'data:image/png;base64,' + 'A'.repeat(2000);
    const out = buildApiMessages([
      msg({ role: 'user', content: `look ![art](${dataUrl}) and ${dataUrl.slice(0, 50)}…` }),
    ]);
    expect(out[0].content).not.toContain('A'.repeat(100));
    expect(out[0].content).toContain('elided');
    expect(out[0].content).toContain('![art]');
  });

  it('keeps the prompt edit prefix intact after another tool step', () => {
    const history = [
      msg({ role: 'user', content: 'edit' }),
      msg({ role: 'assistant', content: '```json\n{"action":"edit_file","path":"/a","old":"a","new":"b"}\n```',
        reasoning_content: 'edit step', thinkingBlocks: [{ thinking: 'edit step', signature: 'signed' }] }),
      msg({ role: 'user', isToolResult: true, content: 'edited' }),
    ];
    const first = buildApiMessages(history);
    const next = buildApiMessages([...history, msg({ role: 'assistant', content: 'done' })]);
    expect(next.slice(0, first.length)).toEqual(first);
    expect(next[1].reasoning_content).toBe('edit step');
    expect(next[1].thinking_blocks).toEqual(history[1].thinkingBlocks);
  });

  it('keeps reasoning on the newest assistant turn and tool-call turns, drops it on older plain turns', () => {
    const out = buildApiMessages([
      msg({ role: 'user', content: 'q1' }),
      msg({ role: 'assistant', content: 'old answer', reasoning_content: 'old chain of thought' }),
      msg({ role: 'user', content: 'q2' }),
      msg({ role: 'assistant', content: 'tool turn', reasoning_content: 'tool chain', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: '/a' } }] }),
      msg({ role: 'tool', content: 'x', toolCallId: 'c1', isToolResult: true }),
      msg({ role: 'assistant', content: 'final answer', reasoning_content: 'final chain' }),
    ]);
    expect(out[1].reasoning_content).toBeUndefined(); // old plain turn
    expect(out[3].reasoning_content).toBe('tool chain'); // tool-call turn (MiMo protocol)
    expect(out[5].reasoning_content).toBe('final chain'); // newest assistant turn
  });
});

describe('conversationContinuable', () => {
  it('sees an interrupted partial as continuable', () => {
    expect(conversationContinuable([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'partial…', interrupted: true }),
    ])).toBe(true);
  });

  it('skips trailing local notices (the died-notice case)', () => {
    expect(conversationContinuable([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'partial…', interrupted: true }),
      msg({ role: 'assistant', content: '⚠️ died notice', isLocalNotice: true }),
    ])).toBe(true);
  });

  it('is not continuable after a normal reply or a user tail', () => {
    expect(conversationContinuable([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'done' }),
    ])).toBe(false);
    expect(conversationContinuable([
      msg({ role: 'user', content: 'partial…' }),
    ])).toBe(false);
    expect(conversationContinuable([])).toBe(false);
  });
});

describe('isToolUnsupportedError', () => {
  it('recognises providers rejecting the tools field', () => {
    expect(isToolUnsupportedError(new Error('API error 400: {"error":{"message":"tools is not supported for this model"}}'))).toBe(true);
    expect(isToolUnsupportedError(new Error('Unrecognized request argument supplied: tools'))).toBe(true);
    expect(isToolUnsupportedError(new Error('function_call: extra input not permitted'))).toBe(true);
  });

  it('does NOT swallow unrelated failures', () => {
    // These must keep surfacing as real errors instead of silently downgrading.
    expect(isToolUnsupportedError(new Error('API error 401: invalid api key'))).toBe(false);
    expect(isToolUnsupportedError(new Error('Request timed out after 30000ms'))).toBe(false);
    expect(isToolUnsupportedError(new Error('API error 400: model not found'))).toBe(false);
    expect(isToolUnsupportedError(null)).toBe(false);
  });
});

describe('truncateToolResult', () => {
  it('leaves a normal result untouched', () => {
    expect(truncateToolResult('short output')).toBe('short output');
  });

  it('keeps the head AND the tail of an oversized result', () => {
    const text = 'HEAD' + 'x'.repeat(50000) + 'TAIL';
    const out = truncateToolResult(text, 1000);
    expect(out.startsWith('HEAD')).toBe(true);
    expect(out.endsWith('TAIL')).toBe(true);
    expect(out).toContain('characters omitted');
    expect(out.length).toBeLessThan(1200);
  });

  it('shares a fixed budget across batches', () => {
    expect(toolResultLimitForBatch(1)).toBe(30000);
    expect(toolResultLimitForBatch(2)).toBe(30000);
    expect(toolResultLimitForBatch(3)).toBe(20000);
    expect(toolResultLimitForBatch(6)).toBe(10000);
  });
});

describe('compaction continuity', () => {
  const summary = (upTo: string) => msg({
    id: 'sum', role: 'assistant', content: 'SUMMARY OF EARLIER WORK',
    isSummary: true, summaryUpToId: upTo,
  });

  it('places the summary at the boundary it describes, not at the end', () => {
    // Storage appends the summary last; it belongs where the fold happened.
    const ordered = orderForDisplay([
      msg({ id: 'm1', role: 'user', content: 'one' }),
      msg({ id: 'm2', role: 'assistant', content: 'two' }),
      msg({ id: 'm3', role: 'user', content: 'three' }),
      summary('m2'),
    ]);
    expect(ordered.map((m) => m.id)).toEqual(['m1', 'm2', 'sum', 'm3']);
  });

  it('sends the summary instead of the messages it covers', () => {
    const out = buildApiMessages([
      msg({ id: 'm1', role: 'user', content: 'old one' }),
      msg({ id: 'm2', role: 'assistant', content: 'old two' }),
      msg({ id: 'm3', role: 'user', content: 'recent' }),
      summary('m2'),
    ]);
    const text = out.map((m) => m.content).join('|');
    expect(text).toContain('SUMMARY OF EARLIER WORK');
    expect(text).toContain('recent');
    // The covered originals are no longer part of the request...
    expect(text).not.toContain('old one');
    expect(text).not.toContain('old two');
  });

  it('keeps every message in the transcript', () => {
    // ...but nothing was deleted: the store still holds them all.
    const all = [
      msg({ id: 'm1', role: 'user', content: 'old one' }),
      msg({ id: 'm2', role: 'assistant', content: 'old two' }),
      summary('m2'),
    ];
    expect(orderForDisplay(all)).toHaveLength(3);
    expect(orderForDisplay(all).map((m) => m.content)).toContain('old one');
  });

  it('resets usage to the live post-compaction context', () => {
    const live = contextMessagesForUsage([
      msg({ id: 'm1', role: 'user', content: 'old one' }),
      msg({ id: 'm2', role: 'assistant', content: 'old two' }),
      summary('m2'),
      msg({ id: 'm3', role: 'user', content: 'new turn' }),
    ]);
    expect(live.map((m) => m.id)).toEqual(['sum', 'm3']);
  });

  it('uses only the newest summary after repeated compaction', () => {
    const live = contextMessagesForUsage([
      msg({ id: 'm1', role: 'user', content: 'oldest' }),
      msg({ id: 'sum1', role: 'assistant', content: 'FIRST SUMMARY', isSummary: true, summaryUpToId: 'm1' }),
      msg({ id: 'm2', role: 'user', content: 'middle' }),
      msg({ id: 'sum2', role: 'assistant', content: 'SECOND SUMMARY', isSummary: true, summaryUpToId: 'm2' }),
      msg({ id: 'm3', role: 'user', content: 'newest' }),
    ]);
    expect(live.map((m) => m.id)).toEqual(['sum2', 'm3']);
  });

  it('honours only the most recent summary when compacted twice', () => {
    const out = buildApiMessages([
      msg({ id: 'm1', role: 'user', content: 'oldest' }),
      msg({ id: 'sum1', role: 'assistant', content: 'FIRST SUMMARY', isSummary: true, summaryUpToId: 'm1' }),
      msg({ id: 'm2', role: 'user', content: 'middle' }),
      msg({ id: 'sum2', role: 'assistant', content: 'SECOND SUMMARY', isSummary: true, summaryUpToId: 'm2' }),
      msg({ id: 'm3', role: 'user', content: 'newest' }),
    ]);
    const text = out.map((m) => m.content).join('|');
    expect(text).toContain('SECOND SUMMARY');
    expect(text).toContain('newest');
    expect(text).not.toContain('FIRST SUMMARY');
    expect(text).not.toContain('middle');
  });

  it('keeps a summary whose boundary message was rolled back', () => {
    const ordered = orderForDisplay([
      msg({ id: 'm9', role: 'user', content: 'still here' }),
      summary('deleted-message'),
    ]);
    expect(ordered.map((m) => m.id)).toEqual(['sum', 'm9']);
  });

  it('is a no-op for a conversation that was never compacted', () => {
    const plain = [msg({ id: 'a', role: 'user', content: 'x' }), msg({ id: 'b', role: 'assistant', content: 'y' })];
    expect(orderForDisplay(plain)).toBe(plain);
  });
});
