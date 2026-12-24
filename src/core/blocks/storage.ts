import { validateProfiles, type Profile } from './profiles';
import { check, fields, int, parseManifest } from './protocol';
import { defaults, find, validate, type LayoutDocument } from './layout';
import { fresh, prune, validateLearning, type Learning } from './adaptation';
export const KEY = 'conecode.blocks.v1';
export const SAFE = 'conecode.blocks.classic';
export type Reason = 'restore' | 'ai' | 'accept' | 'auto' | 'manual';
export type Snapshot = { layout: LayoutDocument; reason: Reason; id: string };
export type DocumentState = {
  profiles?: Profile[];
  schema: 1;
  revision: number;
  updated: number;
  layout: LayoutDocument;
  learning: Learning;
  undo: Snapshot | null;
  restore: LayoutDocument | null;
};
export const empty = (): DocumentState => ({
  schema: 1,
  revision: 0,
  updated: 0,
  layout: defaults(),
  learning: fresh(),
  undo: null,
  restore: null,
});
export function migrate(legacy: Record<'sidebar' | 'terminal' | 'preview' | 'editor', number>) {
  const s = empty();
  for (const [id, size] of Object.entries(legacy)) {
    const b = find(s.layout, id);
    if (b.size !== size) {
      b.size = size;
      b.manual = true;
    }
  }
  return validateState(s);
}
export function validateState(s: DocumentState) {
  fields(s, 'schema revision updated layout learning undo restore profiles');
  if (s.profiles !== undefined) validateProfiles(s.profiles);
  check(s.schema === 1 && int(s.revision) && int(s.updated));
  validate(s.layout);
  validateLearning(s.learning);
  if (s.undo !== null) {
    fields(s.undo, 'layout reason id');
    check(
      ['restore', 'ai', 'accept', 'auto', 'manual'].includes(s.undo.reason) &&
        typeof s.undo.id === 'string' &&
        s.undo.id.length <= 54,
    );
    validate(s.undo.layout);
  }
  if (s.restore !== null) validate(s.restore);
  check(JSON.stringify(s).length <= 320000);
  return s;
}
export function snapshot(s: DocumentState, reason: Reason, id = '') {
  s.undo = { reason, id, layout: structuredClone(s.layout) };
}
export function defaultPlacement(s: LayoutDocument) {
  const d = defaults(s.manifests);
  for (const b of s.blocks) {
    const item = d.blocks.find((o) => o.id === b.id);
    if (item) item.values = b.values;
    else d.blocks.push({ ...b, visible: false, pinned: false, manual: false, collapsed: false });
  }
  return d;
}
export function restore(s: DocumentState) {
  snapshot(s, 'restore');
  s.restore = structuredClone(s.layout);
  s.layout = defaultPlacement(s.layout);
  s.learning.settings.paused = true;
}
export function clearLearning(s: DocumentState) {
  s.learning = { ...fresh(), settings: s.learning.settings };
  if (s.undo?.reason === 'auto' || s.undo?.reason === 'accept') s.undo = null;
}
// Keep the backup layout-only. A clear must also remove learning from all fallback paths.
export type Disk = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
// One broken or newer manifest should not invalidate the user's other blocks.
function recoverManifest(raw: string) {
  const s = JSON.parse(raw) as DocumentState;
  const active = s.layout.manifests.filter((m) => {
    try {
      parseManifest(m);
      return true;
    } catch {
      return false;
    }
  });
  if (active.length === s.layout.manifests.length) return validateState(s);
  s.layout.manifests = active;
  s.learning.settings.paused = true;
  s.undo = null;
  s.restore = null;
  return validateState(s);
}
export function load(disk: Disk, legacy: () => DocumentState, now = Date.now()) {
  let raw: string | null = null;
  try {
    raw = disk.getItem(KEY);
    if (raw) check(raw.length <= 320000);
    const data = raw === null ? legacy() : recoverManifest(raw);
    prune(data.learning, now);
    return { data, raw, error: '' };
  } catch {
    const data = empty();
    data.learning.settings.paused = true;
    try {
      const saved = disk.getItem(KEY + '.backup');
      check(saved);
      data.layout = validate(JSON.parse(saved));
      return { data, raw, error: '配置损坏，已使用上次有效布局 / Recovered last layout' };
    } catch {
      return { data, raw, error: '布局读取失败，已载入默认界面 / Defaults loaded' };
    }
  }
}
export function commit(
  disk: Disk,
  prior: ReturnType<typeof load>,
  update: (s: DocumentState) => void,
  now = Date.now(),
) {
  check(disk.getItem(KEY) === prior.raw, '其他窗口已更新，请重新读取 / Reload latest layout');
  const data = structuredClone(prior.data);
  update(data);
  data.revision++;
  data.updated = now;
  prune(data.learning, now);
  validateState(data);
  const raw = JSON.stringify(data);
  const changed = JSON.stringify(data.layout) !== JSON.stringify(prior.data.layout);
  // Never reactivate an uninstalled manifest or recover cleared widget values.
  if (changed) {
    const previous = prior.data.layout;
    const revoked = previous.manifests.some((m) => !data.layout.manifests.some((x) => x.id === m.id));
    const backup =
      revoked || (!data.undo && !data.restore && data.profiles?.length === 0) ? data.layout : previous;
    disk.setItem(KEY + '.backup', JSON.stringify(backup));
  }
  disk.setItem(KEY, raw);
  return { data, raw, error: '' };
}
