import { check, fields, int, isPanel } from './protocol';
import { group, move, type LayoutDocument } from './layout';
export const policy = {
  days: 30,
  recent: 7,
  active: 3,
  uses: 10,
  threshold: 0.6,
  advantage: 0.22,
  perDay: 1,
  repeat: 7,
  cool: 30,
  maxHistory: 20,
};
export const day = (now: number) => Math.floor(now / 86400000);
export type Settings = { mode: 'off' | 'suggest' | 'auto'; paused: boolean; sort: boolean; excluded: string[] };
export type Bucket = {
  id: string;
  day: number;
  opens: number;
  manual: number;
  seconds: number;
  accept: number;
  reject: number;
  undo: number;
  last: number;
};
export type Decision = {
  id: string;
  before: string;
  index: number;
  at: number;
  uses: number;
  days: number;
  score: number;
  status: 'auto' | 'accept' | 'reject' | 'undo' | 'later';
};
export interface Learning {
  settings: Settings;
  usage: Bucket[];
  history: Decision[];
}
export function fresh(): Learning {
  return { settings: { mode: 'suggest', paused: false, sort: true, excluded: [] }, usage: [], history: [] };
}
export function validateLearning(l: Learning) {
  fields(l, 'settings usage history');
  const s = l.settings;
  fields(s, 'mode paused sort excluded');
  check(
    ['off', 'suggest', 'auto'].includes(s.mode) &&
      typeof s.paused === 'boolean' &&
      typeof s.sort === 'boolean' &&
      Array.isArray(s.excluded) &&
      s.excluded.length <= 9 &&
      s.excluded.every((id) => typeof id === 'string' && isPanel(id)),
  );
  check(Array.isArray(l.usage) && l.usage.length <= 270 && Array.isArray(l.history) && l.history.length <= 270);
  for (const u of l.usage) {
    fields(u, 'id day opens manual seconds accept reject undo last');
    check(
      typeof u.id === 'string' &&
        isPanel(u.id) &&
        [u.day, u.opens, u.manual, u.seconds, u.accept, u.reject, u.undo, u.last].every((n) => int(n)),
    );
  }
  for (const d of l.history) {
    fields(d, 'id before index at uses days score status');
    check(
      typeof d.id === 'string' &&
        isPanel(d.id) &&
        typeof d.before === 'string' &&
        isPanel(d.before) &&
        ['auto', 'accept', 'reject', 'undo', 'later'].includes(d.status) &&
        [d.index, d.at, d.uses, d.days, d.score].every((v) => int(v)),
    );
  }
}
export function prune(l: Learning, now: number) {
  const keep = (n: number) => Math.abs(day(now) - n) < policy.days;
  l.usage = l.usage.filter((u) => keep(u.day));
  l.history = l.history.filter((d) => keep(day(d.at))).slice(0, 270);
}
export const enabled = (s: Settings, id: string) =>
  isPanel(id) && s.mode !== 'off' && !s.paused && !s.excluded.includes(id);
export function collect(
  l: Learning,
  id: string,
  source: 'user' | 'system' | 'plugin' | 'algorithm',
  event: 'opens' | 'manual' | 'seconds' | 'accept' | 'reject' | 'undo',
  now: number,
  seconds = 0,
) {
  if (source !== 'user' || !enabled(l.settings, id)) return;
  prune(l, now);
  let u = l.usage.find((u) => u.id === id && u.day === day(now));
  if (!u) {
    u = { id, day: day(now), opens: 0, manual: 0, seconds: 0, accept: 0, reject: 0, undo: 0, last: now };
    l.usage.push(u);
  }
  u.last = now;
  u[event] += event === 'seconds' ? Math.max(0, Math.min(60, Math.floor(seconds))) : 1;
}
export function preference(l: Learning, id: string, now: number) {
  const rows = l.usage.filter((u) => u.id === id && u.day <= day(now) && day(now) - u.day < policy.days);
  const sum = (fn: (u: Bucket) => number) => rows.reduce((n, u) => n + fn(u), 0);
  const uses = sum((u) => u.opens),
    days = new Set(rows.filter((u) => u.opens).map((u) => u.day)).size;
  const weighted = sum((u) => u.opens * (day(now) - u.day < policy.recent ? 1 : 0.55));
  const feedback = sum((u) => u.accept - u.reject - 2 * u.undo) / (1 + sum((u) => u.accept + u.reject + u.undo));
  const score =
    0.65 * Math.min(1, weighted / policy.uses) +
    0.17 * Math.min(1, days / 5) +
    0.08 * Math.min(1, sum((u) => u.manual) / 4) +
    0.05 * Math.min(1, sum((u) => Math.min(60, u.seconds)) / 180) +
    0.1 * feedback;
  return { uses, days, score: Math.round(100 * Math.min(1, score)) };
}
export function decide(s: LayoutDocument, l: Learning, now: number): Decision | undefined {
  const cfg = l.settings;
  if (!cfg.sort || cfg.paused || cfg.mode === 'off') return;
  if (
    cfg.mode === 'auto' &&
    l.history.filter((d) => d.status === 'auto' && day(d.at) === day(now)).length >= policy.perDay
  )
    return;
  const menu = group(s, 'menu');
  let best: Decision | undefined;
  for (let i = 1; i < menu.length; i++) {
    const b = menu[i],
      prev = menu[i - 1];
    if (
      [b, prev].some(
        (x) =>
          !x.visible ||
          x.pinned ||
          x.manual ||
          !enabled(cfg, x.id) ||
          l.history.some(
            (d) =>
              (d.id === x.id || d.before === x.id) &&
              now - d.at <
                86400000 *
                  (d.status === 'later'
                    ? 1
                    : d.status === 'reject' || d.status === 'undo'
                      ? policy.cool
                      : policy.repeat),
          ),
      )
    )
      continue;
    const p = preference(l, b.id, now);
    if (
      p.days < policy.active ||
      p.uses < policy.uses ||
      p.score < 100 * policy.threshold ||
      p.score - preference(l, prev.id, now).score < 100 * policy.advantage
    )
      continue;
    if (!best || p.score > best.score)
      best = {
        ...p,
        id: b.id,
        before: prev.id,
        index: i,
        at: now,
        status: cfg.mode === 'auto' ? 'auto' : 'accept',
      };
  }
  return best;
}
export function respond(s: LayoutDocument, l: Learning, d: Decision, status: Decision['status'], now: number) {
  const live = decide(s, l, now);
  check(
    live &&
      live.id === d.id &&
      live.before === d.before &&
      live.index === d.index &&
      status !== 'undo' &&
      (status !== 'auto' || l.settings.mode === 'auto'),
  );
  if (status === 'auto' || status === 'accept') move(s, d.id, 'menu', d.index - 1, status === 'accept');
  if (status === 'accept' || status === 'reject') collect(l, d.id, 'user', status, now);
  l.history.unshift({ ...live, status });
  prune(l, now);
}
