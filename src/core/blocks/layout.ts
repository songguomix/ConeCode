import {
  parseManifest,
  BlockRegistry,
  check,
  extension,
  fields,
  int,
  isPanel,
  limit,
  range,
  type BlockManifest,
  type Zone,
} from './protocol';
export interface BlockInstance {
  id: string;
  zone: Zone;
  visible: boolean;
  pinned: boolean;
  manual: boolean;
  size: number;
  values: number[];
  collapsed: boolean;
}
export interface LayoutDocument {
  version: 1;
  scope: 'local';
  blocks: BlockInstance[];
  manifests: BlockManifest[];
}
export function initial(id: string, m?: BlockManifest): BlockInstance {
  return {
    id,
    zone: m?.zone ?? (isPanel(id) ? 'menu' : 'workspace'),
    visible: !m,
    pinned: false,
    manual: false,
    size: range(id)?.[2] ?? 0,
    values: m?.controls.map(() => 0) ?? [],
    collapsed: false,
  };
}
export function defaults(manifests: BlockManifest[] = []): LayoutDocument {
  return {
    version: 1,
    scope: 'local',
    blocks: [...new BlockRegistry().list().map((d) => initial(d.id)), ...manifests.map((m) => initial(m.id, m))],
    manifests,
  };
}
export const find = (s: LayoutDocument, id: string) => {
  const b = s.blocks.find((b) => b.id === id);
  check(b);
  return b;
};
export const group = (s: LayoutDocument, z: Zone) => s.blocks.filter((b) => b.zone === z);
export function validate(s: LayoutDocument) {
  fields(s, 'version scope blocks manifests');
  check(
    s.version === 1 &&
      s.scope === 'local' &&
      Array.isArray(s.blocks) &&
      s.blocks.length <= 29 &&
      Array.isArray(s.manifests),
  );
  const registry = new BlockRegistry();
  for (const m of s.manifests) registry.register(m);
  const seen = new Set<string>();
  for (const b of s.blocks) {
    fields(b, 'id zone visible pinned manual size values collapsed');
    check(typeof b.id === 'string' && !seen.has(b.id));
    seen.add(b.id);
    const def = registry.get(b.id);
    const bounds = range(b.id);
    check(def ? def.zones.includes(b.zone) : extension(b.id) && (b.zone === 'top' || b.zone === 'bottom'));
    check(
      [b.pinned, b.manual, b.visible, b.collapsed].every((v) => typeof v === 'boolean') &&
        (def?.kind !== 'system' || b.visible),
    );
    check(!b.collapsed || extension(b.id));
    check(
      bounds
        ? typeof b.size === 'number' && Number.isFinite(b.size) && b.size >= bounds[0] && b.size <= bounds[1]
        : b.size === 0,
    );
    check(Array.isArray(b.values) && b.values.length <= 8 && b.values.every((v) => int(v, 0, 9999)));
    if (def) {
      const cs = def.manifest?.controls ?? [];
      check(b.values.length === cs.length && cs.every((c, i) => b.values[i] <= limit(c)));
    }
  }
  check(registry.list().every((d) => seen.has(d.id)));
  return s;
}
export function install(s: LayoutDocument, input: unknown) {
  const r = new BlockRegistry();
  s.manifests.forEach((m) => r.register(m));
  const m = r.register(input);
  const prior = s.blocks.find((b) => b.id === m.id);
  s.manifests.push(m);
  if (prior && !prior.values.length) prior.values = m.controls.map(() => 0);
  if (!prior) s.blocks.push({ ...initial(m.id, m), visible: true });
  return validate(s);
}
export function move(s: LayoutDocument, id: string, to: Zone, index: number, manual = true) {
  const b = find(s, id);
  check(!b.pinned && b.zone !== 'workspace' && to !== 'workspace');
  const rest = s.blocks.filter((x) => x !== b && x.zone === to);
  check(int(index, 0, rest.length));
  s.blocks.splice(s.blocks.indexOf(b), 1);
  b.zone = to;
  b.manual = manual;
  s.blocks.splice(rest[index] ? s.blocks.indexOf(rest[index]) : s.blocks.length, 0, b);
  return validate(s);
}
export function propose(current: LayoutDocument, ops: unknown) {
  check(Array.isArray(ops) && int(ops.length, 1, 12));
  const s = structuredClone(current);
  for (const op of ops) {
    fields(op, 'id size zone visible index manifest');
    if (op.manifest) {
      check(Object.keys(op).length === 1);
      const m = parseManifest(op.manifest);
      check(m.id.startsWith('ai.') && !m.permissions.length);
      const old = s.manifests.find((x) => x.id === m.id);
      if (old) {
        const b = find(s, m.id);
        check(!b.pinned && !old.permissions.length);
        // A replacement is fully previewed. Preserve values only for identical controls.
        b.values = m.controls.map((c, i) =>
          JSON.stringify(c) === JSON.stringify(old.controls[i]) ? b.values[i] : 0,
        );
        Object.assign(old, m);
        b.manual = true;
        validate(s);
      } else {
        check(!s.blocks.some((b) => b.id === m.id));
        install(s, m);
      }
      continue;
    }
    check(typeof op.id === 'string' && (range(op.id) || isPanel(op.id) || op.id.startsWith('ai.')));
    const b = find(s, op.id);
    check(!b.pinned && Object.keys(op).length > 1);
    if (op.id.startsWith('ai.')) check(s.manifests.some((m) => m.id === op.id && !m.permissions.length));
    if (op.size !== undefined) {
      check(range(b.id) && int(op.size));
      b.size = op.size;
    }
    if (op.visible !== undefined) {
      check(typeof op.visible === 'boolean' && b.zone !== 'workspace');
      b.visible = op.visible;
    }
    if (op.zone !== undefined || op.index !== undefined) {
      const zone = op.zone === undefined ? b.zone : op.zone;
      check(zone === 'menu' || zone === 'top' || zone === 'bottom');
      const i = op.index === undefined ? group(s, zone).filter((o) => o.id !== b.id).length : op.index;
      check(int(i));
      move(s, b.id, zone, i);
    }
    b.manual = true;
  }
  for (const b of current.blocks.filter((b) => b.pinned))
    check(group(current, b.zone).indexOf(b) === group(s, b.zone).findIndex((x) => x.id === b.id));
  const appearance = (doc: LayoutDocument) =>
    JSON.stringify([
      doc.manifests,
      ...(['workspace', 'top', 'menu', 'bottom'] as const).map((z) => group(doc, z).map(({ manual, ...b }) => b)),
    ]);
  check(appearance(s) !== appearance(current));
  return validate(s);
}
