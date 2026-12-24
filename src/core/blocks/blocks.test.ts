import { expect, it } from 'vitest';
import { buildToolset } from '../tools/definitions';
import { defaults, propose } from './layout';
import { BlockRegistry } from './protocol';
import sample from '../../../examples/blocks/checklist.json';
it('exposes the AI component library only for interactive work', () => {
  const names = (o = {}) => buildToolset(o).map((t) => t.name);
  expect(names()).toContain('ui_catalog');
  expect(names()).toContain('ui_propose');
  for (const opts of [{ planMode: true }, { isChatMode: true }, { delegatedWorker: true }])
    expect(names(opts)).not.toContain('ui_propose');
});
it('rejects duplicate, incompatible and privileged panels', () => {
  const r = new BlockRegistry();
  r.register(sample);
  expect(() => r.register(sample)).toThrow();
  for (const patch of [{ protocol: 2 }, { permissions: ['exec'] }, { children: [sample] }, { id: 'core.chat' }])
    expect(() => new BlockRegistry().register({ ...sample, ...patch })).toThrow();
});
it('validates the entire proposal and respects pins', () => {
  const s = defaults();
  const before = JSON.stringify(s);
  s.blocks[0].pinned = true;
  expect(() => propose(s, [{ id: s.blocks[0].id, size: 310 }])).toThrow();
  s.blocks[0].pinned = false;
  expect(() =>
    propose(s, [
      { id: 'sidebar', size: 320 },
      { id: 'terminal', size: 2000 },
    ]),
  ).toThrow();
  expect(JSON.stringify(s)).toEqual(before);
});
import { collect, decide, fresh, preference, prune, respond } from './adaptation';
import { clearLearning, commit, empty, KEY, load, migrate, restore, validateState } from './storage';
import { find, group, install, move, validate } from './layout';
const DAY = 86400000,
  now = 20000 * DAY;
function trained(n = 10) {
  const l = fresh();
  for (let i = 0; i < n; i++) collect(l, 'preview', 'user', 'opens', now - DAY * (i % 3));
  return l;
}
it('learns only confirmed opens and decays at day 7 then expires at 30', () => {
  const s = defaults(),
    l = trained(9);
  expect(decide(s, l, now)).toBeUndefined();
  for (const source of ['system', 'plugin', 'algorithm'] as const) collect(l, 'preview', source, 'opens', now);
  expect(decide(s, l, now)).toBeUndefined();
  collect(l, 'preview', 'user', 'opens', now);
  expect(decide(s, l, now)).toMatchObject({ id: 'preview', days: 3, uses: 10 });
  expect(s).toEqual(defaults());
  expect(preference(l, 'preview', now + 7 * DAY).score).toBeLessThan(preference(l, 'preview', now).score);
  expect(decide(s, l, now + 7 * DAY)).toBeUndefined();
  prune(l, now + 30 * DAY);
  expect(l.usage).toHaveLength(0);
  const single = fresh();
  for (let i = 0; i < 30; i++) collect(single, 'preview', 'user', 'opens', now);
  expect(decide(s, single, now)).toBeUndefined();
});
it('blocks feedback loops, repeated moves, disabled learning and stale changes', () => {
  const s = defaults(),
    l = trained(18);
  l.settings.mode = 'auto';
  const d = decide(s, l, now)!;
  for (const flag of ['pinned', 'manual'] as const) {
    find(s, 'review')[flag] = true;
    expect(decide(s, l, now)).toBeUndefined();
    expect(() => respond(s, l, d, 'auto', now)).toThrow();
    find(s, 'review')[flag] = false;
  }
  respond(s, l, d, 'auto', now);
  expect(group(s, 'menu')[4].id).toBe('preview');
  expect(decide(s, l, now + DAY)).toBeUndefined();
  expect(decide(s, l, now + 7 * DAY)?.id).toBe('preview');
  for (const u of trained(18).usage) l.usage.push({ ...u, id: 'background' });
  expect(decide(s, l, now)).toBeUndefined();
  expect(decide(s, l, now + DAY)?.id).toBe('background');
  l.settings.mode = 'off';
  const before = structuredClone(l);
  collect(l, 'preview', 'user', 'opens', now);
  expect(l).toEqual(before);
  expect(decide(s, l, now)).toBeUndefined();
});
it('keeps a 30-day rejection and undo cooldown even with new samples', () => {
  for (const status of ['reject', 'undo'] as const) {
    const l = trained(18);
    const s = defaults();
    const d = decide(s, l, now)!;
    if (status === 'reject') respond(s, l, d, status, now);
    else l.history.push({ ...d, status });
    for (let i = 0; i < 20; i++) collect(l, d.id, 'user', 'opens', now + (29 - (i % 3)) * DAY);
    expect(decide(s, l, now + 29 * DAY)).toBeUndefined();
    expect(decide(s, l, now + 30 * DAY)?.id).toBe('preview');
  }
});
it('round trips extension values, missing instances, atomic errors and stale writers', () => {
  localStorage.clear();
  const old = load(localStorage, empty);
  const doc = commit(localStorage, old, (d) => {
    install(d.layout, sample);
    move(d.layout, sample.id, 'top', 0);
    find(d.layout, sample.id).values[1] = 42;
  });
  expect(load(localStorage, empty).data).toEqual(doc.data);
  expect(() => commit(localStorage, old, restore)).toThrow();
  const broken = {
    getItem: (k: string) => localStorage.getItem(k),
    setItem: () => {
      throw Error('quota');
    },
    removeItem: () => {},
  };
  expect(() => commit(broken, doc, restore)).toThrow('quota');
  expect(load(localStorage, empty).data).toEqual(doc.data);
  const missing = commit(localStorage, doc, (d) => {
    d.layout.manifests = [];
  });
  expect(find(missing.data.layout, sample.id).zone).toBe('top');
  const restored = commit(localStorage, missing, (d) => {
    install(d.layout, sample);
  });
  expect(restored.data.layout).toEqual(doc.data.layout);
  localStorage.setItem(KEY, 'invalid');
  const recovered = load(localStorage, empty);
  expect(recovered.error).toBeTruthy();
  expect(recovered.data.layout).toEqual(missing.data.layout);
  localStorage.setItem(KEY + '.backup', 'null');
  expect(load(localStorage, empty).data.layout).toEqual(defaults());
});
it('rejects malformed documents, instances, nesting and oversized controls', () => {
  const s = defaults();
  for (const patch of [
    { size: 481 },
    { id: 'chat' },
    { zone: 'top' as const },
    { children: [s] },
    { visible: false },
    { values: [42] },
  ])
    expect(() => validate({ ...s, blocks: [{ ...s.blocks[0], ...patch }, ...s.blocks.slice(1)] })).toThrow();
  expect(() => validateState({ ...empty(), schema: 42 } as any)).toThrow();
  expect(() => install(s, { ...sample, controls: Array(9).fill(sample.controls[0]) })).toThrow();
});
it('imports legacy sizes without overwriting old keys. Separates restore from clear', () => {
  const old = { sidebar: 347, terminal: 220, editor: 44, preview: 501 };
  const d = migrate(old);
  expect(migrate(old)).toEqual(d);
  d.learning = trained();
  restore(d);
  expect(d.restore).toEqual(migrate(old).layout);
  expect(d.layout).toEqual(defaults());
  expect(d.learning.settings.paused).toBe(true);
  expect(d.learning.usage).toHaveLength(3);
  clearLearning(d);
  expect(d.learning.usage).toHaveLength(0);
  expect(d.restore).toEqual(migrate(old).layout);
});
import { applyProfile, portable, preflight, workspaceKey } from './profiles';
import { catalog } from './protocol';
it('switches portable profiles without importing values or permissions', async () => {
  const s = install(defaults(), sample);
  find(s, sample.id).values[1] = 84;
  const exported = portable(s);
  expect(exported.manifests).toEqual([]);
  expect(find(exported, sample.id).values).toEqual([]);
  expect(() => preflight(s)).toThrow();
  move(s, sample.id, 'top', 0);
  expect(find(applyProfile(s, exported), sample.id)).toMatchObject({ zone: 'bottom', values: [0, 84, 0, 0] });
  expect(await workspaceKey('/a')).not.toEqual(await workspaceKey('/b'));
});
it('updates AI controls after review only, keeping identical inputs and rejecting extra capabilities', () => {
  const s = propose(defaults(), catalog.example);
  find(s, 'ai.focus').values = [1, 4, 1];
  const m = structuredClone(s.manifests[0]);
  m.controls[1].label = 'New';
  const next = propose(s, [{ manifest: m }]);
  expect(find(next, 'ai.focus').values).toEqual([1, 0, 1]);
  expect(find(s, 'ai.focus').values).toEqual([1, 4, 1]);
  for (const change of [
    { manifest: { ...m, permissions: ['theme.read'] } },
    { id: 'ai.focus', pinned: false },
    { manifest: { ...m, onMount: 'exec' } },
    { id: 'chat', visible: false },
    { id: 'preview', index: 999 },
  ])
    expect(() => propose(s, [change])).toThrow();
});
it('does not learn arbitrary data or from a paused or excluded panel', () => {
  const l = fresh();
  collect(l, '/private/project.txt', 'user', 'opens', now);
  l.settings.paused = true;
  collect(l, 'preview', 'user', 'opens', now);
  l.settings.paused = false;
  l.settings.excluded = ['preview'];
  collect(l, 'preview', 'user', 'opens', now);
  expect(l.usage).toEqual([]);
  expect(JSON.stringify(l)).not.toContain('private');
});
import { bindControls, type ControlEvent } from './context';
import { parseManifest } from './index';
it('binds only granted theme, validates event payloads and releases the event sink', () => {
  const m = parseManifest(sample);
  const calls: ControlEvent[] = [];
  const life = bindControls(m, [0, 0, 0, 0], 'dark', (e) => calls.push(e));
  const event = { type: 'control.change', index: 0, value: 1 } as const;
  expect(life.context.theme).toBe('dark');
  life.context.emit(event);
  life.resume();
  life.context.emit(event);
  expect(() => life.context.emit({ ...event, value: 42 })).toThrow();
  expect(() => life.context.emit({ ...event, index: 3 })).toThrow();
  life.pause();
  life.context.emit(event);
  life.resume();
  life.context.emit(event);
  life.dispose();
  life.resume();
  life.context.emit(event);
  expect(calls).toEqual([event, event]);
  expect(bindControls({ ...m, permissions: [] }, [], 'dark', () => {}).context.theme).toBeUndefined();
});
it('keeps other panels on a future extension protocol and supports reinstallation', () => {
  const d = empty();
  install(d.layout, sample);
  find(d.layout, 'sidebar').size = 341;
  Object.assign(d.layout.manifests[0], { protocol: 2 });
  localStorage.setItem(KEY, JSON.stringify(d));
  const { data } = load(localStorage, empty);
  expect(data.layout.manifests).toHaveLength(0);
  expect(find(data.layout, 'sidebar').size).toBe(341);
  expect(find(data.layout, sample.id).visible).toBe(true);
  install(data.layout, sample);
  expect(data.layout.manifests).toHaveLength(1);
});
