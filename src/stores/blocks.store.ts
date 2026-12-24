import { applyProfile, portable } from '../core/blocks/profiles';
import { create } from 'zustand';
import { useUIStore } from './ui.store';
import { collect, decide, enabled, fresh, respond, type Decision, type Settings } from '../core/blocks/adaptation';
import { defaults, find, propose, validate, type LayoutDocument } from '../core/blocks/layout';
import { check, isPanel } from '../core/blocks/protocol';
import {
  KEY,
  SAFE,
  clearLearning,
  commit,
  empty,
  load,
  migrate,
  restore,
  snapshot,
  type DocumentState,
} from '../core/blocks/storage';
const legacy = () => {
  const u = useUIStore.getState();
  return migrate({
    sidebar: u.sidebarWidthPx,
    editor: u.editorWidthPct,
    preview: u.previewWidthPx,
    terminal: u.terminalHeightPx,
  });
};
function read() {
  try {
    return load(localStorage, legacy);
  } catch {
    return { data: empty(), raw: null, error: '无法读取本地存储 / Storage unavailable' };
  }
}
function classic() {
  try {
    return localStorage.getItem(SAFE) === '1';
  } catch {
    return true;
  }
}
type Proposal = {
  layout: LayoutDocument;
  before: LayoutDocument;
  active: () => boolean;
  finish: (result: string) => void;
};
export const useBlocks = create<
  ReturnType<typeof load> & { editing: boolean; classic: boolean; proposal: Proposal | null; notice: boolean }
>(() => ({ ...read(), editing: false, classic: classic(), proposal: null, notice: false }));
const current = useBlocks.getState;
const set = useBlocks.setState;
export const fail = (error: string) => set({ error });
// Count only the visible, focused interval following a trusted panel open.
const sessions = new Map<string, number>();
function finishSession(id: string) {
  const start = sessions.get(id);
  sessions.delete(id);
  if (start !== undefined) {
    const seconds = (Date.now() - start) / 1000;
    if (seconds >= 1) record(id, 'seconds', seconds);
  }
}
const pending = new Map<string, { opens: number; seconds: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;
function flushInto(s: DocumentState) {
  const now = Date.now();
  for (const [id, p] of pending) {
    for (let i = 0; i < p.opens; i++) collect(s.learning, id, 'user', 'opens', now);
    if (p.seconds) collect(s.learning, id, 'user', 'seconds', now, p.seconds);
  }
}
async function locked<T>(fn: () => T) {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(KEY, fn) : fn();
}
export async function write(change: (s: DocumentState) => void, guard = () => true) {
  try {
    return await locked(() => {
      if (!guard()) return false;
      const state = current();
      const next = commit(localStorage, state, (s) => {
        flushInto(s);
        change(s);
      });
      pending.clear();
      clearTimeout(timer);
      set(next);
      return true;
    });
  } catch (e) {
    fail(
      e instanceof Error && e.message.startsWith('其他窗口')
        ? e.message
        : '未保存，请检查存储空间或重新读取 / Save failed',
    );
    return false;
  }
}
export function reload() {
  pending.clear();
  clearTimeout(timer);
  set({ ...read(), editing: false, notice: false });
}
export function classicMode(on: boolean) {
  if (on) current().proposal?.finish('cancelled');
  try {
    localStorage.setItem(SAFE, on ? '1' : '0');
    pending.clear();
    set({ classic: on, editing: false });
  } catch {
    fail('无法切换 / Storage unavailable');
  }
}
export function edit() {
  if (!current().proposal) set({ editing: true });
}
export function cancel() {
  set({ editing: false });
}
export async function save(before: LayoutDocument, next: LayoutDocument, ai?: Proposal, restored = false) {
  const ok = await write(
    (s) => {
      if (restored) restore(s);
      else snapshot(s, ai ? 'ai' : 'manual');
      if (!ai && !restored)
        for (const b of next.blocks) {
          const old = before.blocks.find((o) => o.id === b.id);
          if (isPanel(b.id) && old && JSON.stringify(old) !== JSON.stringify(b))
            collect(s.learning, b.id, 'user', 'manual', Date.now());
        }
      s.layout = validate(structuredClone(next));
    },
    () => {
      if (
        current().classic ||
        JSON.stringify(current().data.layout) !== JSON.stringify(before) ||
        (ai && (!ai.active() || current().proposal !== ai))
      ) {
        fail('布局已更改，请取消后重新打开 / Layout changed');
        return false;
      }
      return true;
    },
  );
  if (ok) set({ editing: false, notice: true });
  return ok;
}
export function resize(id: string, size: number) {
  return write(
    (s) => {
      const b = find(s.layout, id);
      check(!b.pinned);
      snapshot(s, 'manual');
      b.size = size;
      b.manual = true;
      if (isPanel(id)) collect(s.learning, id, 'user', 'manual', Date.now());
    },
    () => !current().editing && !current().proposal && !current().classic,
  );
}
export function reset() {
  return write(restore).then((ok) => {
    if (ok) set({ notice: true, editing: false });
    return ok;
  });
}
export function resetAll() {
  return write((s) => {
    s.layout = defaults(s.layout.manifests);
    s.learning = fresh();
    s.profiles = [];
    s.restore = null;
    s.undo = null;
  });
}
export function clear() {
  sessions.clear();
  return write(clearLearning);
}
export function undo(restoreOnly = false) {
  return write((s) => {
    const u = s.undo;
    if (restoreOnly) {
      check(s.restore);
      s.layout = applyProfile(s.layout, portable(s.restore));
      s.restore = null;
    } else {
      check(u);
      for (const b of u.layout.blocks) {
        const live = s.layout.blocks.find((x) => x.id === b.id);
        if (
          live &&
          JSON.stringify(s.layout.manifests.find((x) => x.id === b.id)) ===
            JSON.stringify(u.layout.manifests.find((x) => x.id === b.id))
        )
          b.values = live.values;
      }
      s.layout = u.layout;
      if (u.reason === 'restore') s.restore = null;
      if ((u.reason === 'auto' || u.reason === 'accept') && enabled(s.learning.settings, u.id)) {
        const d = s.learning.history.find((h) => h.id === u.id);
        if (d) s.learning.history.unshift({ ...d, status: 'undo', at: Date.now() });
        collect(s.learning, u.id, 'user', 'undo', Date.now());
      }
    }
    s.undo = null;
  }).then((ok) => {
    if (ok) set({ notice: false });
    return ok;
  });
}
export function configure(patch: Partial<Settings>) {
  return write((s) => {
    Object.assign(s.learning.settings, patch);
  });
}
export function record(id: string, event: 'opens' | 'seconds', seconds = 0) {
  const s = current();
  if (s.error || s.classic || s.editing || s.proposal || !enabled(s.data.learning.settings, id)) return;
  const p = pending.get(id) ?? { opens: 0, seconds: 0 };
  if (event === 'opens') {
    p.opens++;
    sessions.set(id, Date.now());
  } else p.seconds += seconds;
  pending.set(id, p);
  clearTimeout(timer);
  timer = setTimeout(() => void write(() => {}), 400);
}
export function answer(d: Decision, status: Decision['status'], guard = () => true) {
  const before = current().data;
  return write(
    (s) => {
      if (status === 'auto' || status === 'accept') snapshot(s, status, d.id);
      respond(s.layout, s.learning, d, status, Date.now());
    },
    () => current().data === before && !current().editing && !current().proposal && !current().classic && guard(),
  ).then((ok) => {
    if (ok) set({ notice: status === 'auto' || status === 'accept' });
    return ok;
  });
}
// Only cold start can reorder automatically, before the menu is first opened.
let started = false;
export async function startup(safe: () => boolean) {
  if (started) return;
  started = true;
  const { data, raw, error, classic } = current();
  if (error || classic) return;
  const d = decide(data.layout, data.learning, Date.now());
  if (d?.status === 'auto' && safe()) await answer(d, 'auto', safe);
  else if (raw && JSON.stringify(data) !== raw) await write(() => {});
}
export function requestUI(input: unknown, signal: AbortSignal, active: () => boolean): Promise<string> {
  const { editing, classic, proposal, data } = current();
  if (classic || editing || proposal || signal.aborted || !active()) return Promise.resolve('unavailable');
  let layout: LayoutDocument;
  try {
    check(typeof input === 'string' && input.length <= 12000);
    layout = propose(data.layout, JSON.parse(input));
  } catch {
    return Promise.resolve('invalid or restricted proposal');
  }
  return new Promise((resolve) => {
    const abort = () => finish('cancelled');
    const finish = (result: string) => {
      signal.removeEventListener('abort', abort);
      if (current().proposal?.finish === finish) set({ proposal: null });
      resolve(result);
    };
    signal.addEventListener('abort', abort, { once: true });
    set({ proposal: { layout, before: data.layout, active, finish } });
  });
}
export async function approve(p: Proposal) {
  if (!p.active()) {
    p.finish('cancelled');
    return;
  }
  if (await save(p.before, p.layout, p)) p.finish('applied');
}
export function dismiss() {
  set({ notice: false });
}
export function listen() {
  const blur = () => Array.from(sessions.keys()).forEach(finishSession);
  const unsubscribe = useUIStore.subscribe((u) => {
    for (const id of sessions.keys()) {
      const key = id === 'changed' ? 'changedFilesOpen' : `${id}Open`;
      if (!u[key as keyof typeof u] || u.settingsOpen) finishSession(id);
    }
  });
  const unlearn = useBlocks.subscribe((s, old) => {
    if (
      s.classic ||
      s.editing ||
      s.proposal ||
      s.data.learning.settings.paused ||
      s.data.learning.settings.mode === 'off' ||
      s.data.learning.usage.length < old.data.learning.usage.length
    )
      sessions.clear();
  });
  window.addEventListener('blur', blur);
  const onStorage = (event: StorageEvent) => {
    if ((event.key === null || event.key === KEY) && event.newValue !== current().raw) {
      pending.clear();
      sessions.clear();
      clearTimeout(timer);
      fail('其他窗口已更新，请重新读取 / Reload latest layout');
    }
    if (event.key === SAFE) {
      if (classic()) current().proposal?.finish('cancelled');
      set({ classic: classic(), editing: false });
    }
  };
  const flush = () => {
    if (pending.size) void write(() => {});
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pagehide', flush);
  return () => {
    unsubscribe();
    unlearn();
    sessions.clear();
    window.removeEventListener('blur', blur);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pagehide', flush);
  };
}
