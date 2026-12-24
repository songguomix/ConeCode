import { parsePromptToolCalls } from '../../core/tools/definitions';
import type { Message } from '../../types';

export type ActivityKind = 'Read' | 'Edit' | 'Command' | 'Web' | 'Image' | 'Tool';

export interface WorkProcessStep {
  id: string;
  kind: ActivityKind;
  verbKey: string;
  detail: string;
  title: string;
  status: 'running' | 'done' | 'failed';
  output?: string;
}

export interface WorkProcess {
  startId: string;
  finalId: string;
  kinds?: ActivityKind[];
  running?: boolean;
  incomplete?: boolean;
  messageIds: Set<string>;
  /** Tool calls represented by this folded block, in execution order. */
  steps?: WorkProcessStep[];
}

const ERROR_RESULT = /(?:^|\n)(?:Error:|Permission denied:|Skipped because|Command failed \(exit code|User rejected )/;

/** UI-only grouping: never removes tool history from the model's context. */
export function completedWorkProcesses(messages: Message[], streaming: boolean, pendingIds: Set<string>): WorkProcess[] {
  const groups: WorkProcess[] = [];
  let start = 0;
  const finish = (end: number) => {
    const final = messages[end - 1];
    if (!final || final.role !== 'assistant' || final.isToolResult || final.isQuestion
      || final.isLocalNotice || final.isSummary || final.interrupted || final.toolCalls?.length
      || !final.content.trim() || /```json\s*\n|\[SUGGEST_WORK_MODE\]/.test(final.content)) return;
    const process = messages.slice(start, end - 1);
    if (!process.length || process.some((m) => m.isSummary || m.isLocalNotice || pendingIds.has(m.id))
      || pendingIds.has(final.id)) return;
    groups.push({ startId: process[0].id, finalId: final.id, messageIds: new Set(process.map((m) => m.id)) });
  };
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === 'user' && !message.isToolResult) {
      finish(i);
      start = i + 1;
    }
  }
  if (!streaming) finish(messages.length);
  return groups;
}

function isToolResult(message: Message): boolean {
  return message.role === 'tool' || !!message.isToolResult;
}

function shortName(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  return value.split(/[/\\]/).filter(Boolean).pop() || value;
}

function truncate(value: string, max = 140): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function stepMeta(name: string, args: Record<string, any> = {}): { verbKey: string; detail: string; title: string } {
  const path = typeof args.path === 'string' ? args.path : '';
  switch (name) {
    case 'read_file': return { verbKey: 'read', detail: shortName(path), title: path };
    case 'view_image': return { verbKey: 'viewImage', detail: shortName(path), title: path };
    case 'list_dir': return { verbKey: 'list', detail: shortName(path) || path || '.', title: path };
    case 'search': return { verbKey: 'search', detail: truncate(String(args.query ?? '')), title: String(args.query ?? '') };
    case 'glob': return { verbKey: 'find', detail: truncate(String(args.pattern ?? '')), title: String(args.pattern ?? '') };
    case 'edit_file': return { verbKey: 'edit', detail: shortName(path), title: path };
    case 'create_file': return { verbKey: 'create', detail: shortName(path), title: path };
    case 'create_dir': return { verbKey: 'newFolder', detail: shortName(path) || path, title: path };
    case 'delete': return { verbKey: 'delete', detail: shortName(path), title: path };
    case 'rename': {
      const from = shortName(args.oldPath || path);
      const to = shortName(args.newPath);
      return { verbKey: 'rename', detail: to ? `${from} → ${to}` : from, title: `${args.oldPath || path} → ${args.newPath || ''}` };
    }
    case 'copy': {
      const from = shortName(args.srcPath || path);
      const to = shortName(args.destPath);
      return { verbKey: 'copy', detail: to ? `${from} → ${to}` : from, title: `${args.srcPath || path} → ${args.destPath || ''}` };
    }
    case 'exec':
    case 'run_background': {
      const command = String(args.command ?? '');
      return { verbKey: 'run', detail: truncate(command), title: command };
    }
    case 'web_fetch': {
      const url = String(args.url ?? '');
      return { verbKey: 'fetchWeb', detail: truncate(url), title: url };
    }
    case 'web_search': {
      const query = String(args.query ?? '');
      return { verbKey: 'searchWeb', detail: truncate(query), title: query };
    }
    case 'update_todos': {
      const todos = Array.isArray(args.todos) ? args.todos : [];
      const done = todos.filter((item) => item?.status === 'completed').length;
      return { verbKey: 'todos', detail: todos.length ? `${done}/${todos.length}` : '', title: 'update_todos' };
    }
    default: return { verbKey: name, detail: shortName(args.path), title: String(args.path ?? name) };
  }
}

/** One merged block per contiguous run of known tool batches. */
export function transcriptProcesses(messages: Message[], streaming: boolean, pending: Set<string>, workMode: boolean, runningCommands: Set<string>) {
  const batches: WorkProcess[] = [];
  const batchStartIndices: number[] = [];
  const batchEndIndices: number[] = [];

  for (let i = 0; i < messages.length; i++) {
    const start = messages[i];
    if (start.role !== 'assistant' || start.interrupted || start.isQuestion || start.isLocalNotice || start.isSummary || pending.has(start.id)) continue;
    const calls: { name: string; arguments: Record<string, any>; id?: string }[] = start.toolCalls?.length ? start.toolCalls : parsePromptToolCalls(start.content);
    if (!calls.length) continue;
    // Non-file tools (update_todos, perf_snapshot, etc.) fold into the same
    // process block instead of breaking the batch into loose cards and result rows.
    const kinds = new Set<ActivityKind>();
    for (const call of calls) {
      kinds.add(activityKind(call.name, call.arguments?.path) ?? 'Tool');
    }

    const messageIds = new Set([start.id]);
    let endIndex = i;
    while (endIndex + 1 < messages.length && isToolResult(messages[endIndex + 1])) {
      endIndex++;
      messageIds.add(messages[endIndex].id);
    }
    const resultMessages = messages.slice(i + 1, endIndex + 1);
    const claimedResults = new Set<string>();
    const steps: WorkProcessStep[] = calls.map((call, index) => {
      const kind = activityKind(call.name, call.arguments?.path) ?? 'Tool';
      const result = (call.id && resultMessages.find((r) => r.toolCallId === call.id && !claimedResults.has(r.id)))
        || resultMessages.find((r) => r.toolName && r.toolName === call.name && !claimedResults.has(r.id))
        || resultMessages.find((r) => !claimedResults.has(r.id));
      if (result) claimedResults.add(result.id);
      const failed = result ? ERROR_RESULT.test(result.content) : true;
      return {
        id: call.id || `${start.id}:${index}`,
        kind,
        ...stepMeta(call.name, call.arguments),
        status: result ? (failed ? 'failed' : 'done') : (streaming ? 'running' : 'failed'),
        output: result?.content,
      };
    });

    const incomplete = steps.some((step) => step.status === 'failed') || (!streaming && messageIds.size === 1);
    const running = runningCommands.has(start.id) || (streaming && endIndex === messages.length - 1 && steps.some((step) => step.status === 'running'));
    batches.push({
      startId: start.id,
      finalId: start.id,
      messageIds,
      kinds: [...kinds],
      incomplete,
      running,
      steps,
    });
    batchStartIndices.push(i);
    batchEndIndices.push(endIndex);
    i = endIndex;
  }

  // Consecutive tool batches (separated only by their tool results) read as one
  // block instead of stacking five separate disclosures.
  const groups: WorkProcess[] = [];
  const allGroupedIds = new Set<string>();
  let lastMergedEnd = -2;
  for (let b = 0; b < batches.length; b++) {
    const current = batches[b];
    const previous = groups[groups.length - 1];
    if (previous && previous.kinds && batchStartIndices[b] === lastMergedEnd + 1) {
      current.messageIds.forEach((id) => previous.messageIds.add(id));
      for (const kind of current.kinds!) if (!previous.kinds.includes(kind)) previous.kinds.push(kind);
      previous.steps = [...(previous.steps ?? []), ...(current.steps ?? [])];
      previous.incomplete = !!previous.incomplete || !!current.incomplete;
      previous.running = !!previous.running || !!current.running;
      previous.finalId = current.finalId;
    } else {
      groups.push(current);
    }
    lastMergedEnd = batchEndIndices[b];
    current.messageIds.forEach((id) => allGroupedIds.add(id));
  }

  if (workMode) {
    for (const group of completedWorkProcesses(messages, streaming, pending)) {
      if (![...group.messageIds].some((id) => allGroupedIds.has(id))) groups.push(group);
    }
  }
  return groups;
}

export function activityKind(name: string, path?: unknown): ActivityKind | undefined {
  if (name === 'view_image' || (name === 'read_file' && typeof path === 'string' && /\.(png|jpe?g|webp|gif)$/i.test(path))) return 'Image';
  if (['read_file', 'list_dir', 'search', 'glob', 'git_status', 'git_diff'].includes(name)) return 'Read';
  if (['edit_file', 'create_file', 'create_dir', 'delete', 'rename', 'copy'].includes(name)) return 'Edit';
  if (name === 'exec' || name === 'run_background') return 'Command';
  if (name === 'web_search' || name === 'web_fetch') return 'Web';
}
