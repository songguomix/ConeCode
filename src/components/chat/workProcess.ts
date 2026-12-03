import { parsePromptToolCalls } from '../../core/tools/definitions';
import type { Message } from '../../types';

export interface WorkProcess {
  startId: string;
  finalId: string;
  kinds?: ActivityKind[];
  running?: boolean;
  incomplete?: boolean;
  messageIds: Set<string>;
}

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

/** One disclosure per tool-call batch, including the interval before any output arrives. */
export function transcriptProcesses(messages: Message[], streaming: boolean, pending: Set<string>, workMode: boolean, runningCommands: Set<string>) {
  const groups: WorkProcess[] = [];
  const groupedIds = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const start = messages[i];
    if (start.role !== 'assistant' || start.interrupted || start.isQuestion || start.isLocalNotice || start.isSummary || pending.has(start.id)) continue;
    const calls = start.toolCalls?.length ? start.toolCalls : parsePromptToolCalls(start.content);
    if (!calls.length) continue;
    const kinds = new Set<ActivityKind>();
    for (const call of calls) {
      const kind = activityKind(call.name, call.arguments?.path);
      if (!kind) { kinds.clear(); break; }
      kinds.add(kind);
    }
    if (!kinds.size) continue;
    const messageIds = new Set([start.id]);
    let incomplete = false;
    while (i + 1 < messages.length && (messages[i + 1].role === 'tool' || messages[i + 1].isToolResult)) {
      const result = messages[++i];
      messageIds.add(result.id);
      if (/(?:^|\n)(?:Error:|Permission denied:|Skipped because|Command failed \(exit code|User rejected )/.test(result.content)) incomplete = true;
    }
    messageIds.forEach((id) => groupedIds.add(id));
    groups.push({
      startId: start.id, finalId: start.id, messageIds,
      kinds: [...kinds],
      incomplete: incomplete || (!streaming && messageIds.size === 1),
      running: runningCommands.has(start.id) || (streaming && i === messages.length - 1 && messageIds.size === 1),
    });
  }
  if (workMode) {
    for (const group of completedWorkProcesses(messages, streaming, pending)) {
      if (![...group.messageIds].some((id) => groupedIds.has(id))) groups.push(group);
    }
  }
  return groups;
}

export type ActivityKind = 'Read' | 'Command' | 'Web' | 'Image';

export function activityKind(name: string, path?: unknown): ActivityKind | undefined {
  if (name === 'view_image' || (name === 'read_file' && typeof path === 'string' && /\.(png|jpe?g|webp|gif)$/i.test(path))) return 'Image';
  if (['read_file', 'list_dir', 'search', 'glob', 'git_status', 'git_diff'].includes(name)) return 'Read';
  if (name === 'exec' || name === 'run_background') return 'Command';
  if (name === 'web_search' || name === 'web_fetch') return 'Web';
}
