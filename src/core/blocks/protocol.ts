/** ConeCode UI v1. Only data crosses this boundary. Never accept a renderer or handler. */
export type Control =
  | { type: 'text' | 'check' | 'counter' | 'status'; label: string }
  | { type: 'select'; label: string; options: string[] };
export type Zone = 'top' | 'bottom' | 'menu' | 'workspace';
export interface BlockManifest {
  protocol: 1;
  id: string;
  version: string;
  name: string;
  description: string;
  zone: 'top' | 'bottom';
  permissions: 'theme.read'[];
  controls: Control[];
}
export interface BlockContext {
  theme?: 'light' | 'dark';
  values: number[];
  emit(event: { type: 'control.change'; index: number; value: number }): void;
}
export const panels = {
  terminal: 'terminal',
  background: 'backgroundTasks',
  subAgents: 'subAgents',
  changed: 'changedFiles',
  review: 'codeReview',
  preview: 'preview',
  worktrees: 'worktrees',
  remote: 'remoteControl',
  computer: 'computerControl',
};
export const sizes = {
  sidebar: [200, 480, 260],
  editor: [20, 80, 50],
  preview: [280, 720, 480],
  terminal: [120, 640, 280],
} as const;
export const isPanel = (id: string) => Object.prototype.hasOwnProperty.call(panels, id);
export const range = (id: string) =>
  Object.prototype.hasOwnProperty.call(sizes, id) ? sizes[id as keyof typeof sizes] : undefined;
export const extension = (id: string) =>
  /^[a-z][a-z0-9-]{0,22}\.[a-z][a-z0-9-]{0,30}$/.test(id) && !id.startsWith('core.');
export function check(value: unknown, message = '区块配置无效 / Invalid block'): asserts value {
  if (!value) throw new Error(message);
}
export function fields(value: unknown, keys: string): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === 'object' &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).every((k) => keys.split(' ').includes(k)),
  );
}
export const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
export const text = (v: unknown, n: number): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= n && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(v);
export function parseManifest(x: unknown): BlockManifest {
  fields(x, 'protocol id version name description zone permissions controls');
  check(x.protocol === 1, '需要区块协议 v1 / Requires protocol v1');
  check(text(x.id, 54) && extension(x.id) && text(x.version, 20) && /^\d+\.\d+\.\d+$/.test(x.version));
  check(text(x.name, 32) && text(x.description, 140) && (x.zone === 'top' || x.zone === 'bottom'));
  check(
    Array.isArray(x.permissions) && x.permissions.length <= 1 && x.permissions.every((p) => p === 'theme.read'),
    '权限不受支持 / Permission denied',
  );
  check(Array.isArray(x.controls) && int(x.controls.length, 1, 8));
  for (const c of x.controls) {
    fields(c, c?.type === 'select' ? 'type label options' : 'type label');
    check(
      text(c.label, 100) &&
        typeof c.type === 'string' &&
        ['check', 'text', 'select', 'counter', 'status'].includes(c.type),
    );
    if (c.type === 'select')
      check(
        Array.isArray(c.options) &&
          int(c.options.length, 2, 8) &&
          new Set(c.options).size === c.options.length &&
          c.options.every((o) => text(o, 24)),
      );
    if (c.type === 'status')
      check(x.permissions.includes('theme.read'), '主题状态需要 theme.read / Missing permission');
  }
  check(JSON.stringify(x).length <= 4096);
  return structuredClone(x) as unknown as BlockManifest;
}
export const limit = (c: Control) =>
  c.type === 'select' ? c.options.length - 1 : c.type === 'counter' ? 9999 : c.type === 'check' ? 1 : 0;
export interface BlockDefinition {
  id: string;
  kind: 'system' | 'panel' | 'extension';
  zones: Zone[];
  manifest?: BlockManifest;
}
export class BlockRegistry {
  private all = new Map<string, BlockDefinition>();
  constructor() {
    for (const id of ['sidebar', 'editor', 'chat', 'settings'])
      this.all.set(id, { id, kind: 'system', zones: ['workspace'] });
    for (const id of Object.keys(panels))
      this.all.set(id, { id, kind: 'panel', zones: ['menu', 'top', 'bottom'] });
  }
  register(raw: unknown) {
    const manifest = parseManifest(raw);
    const { id } = manifest;
    check(!this.all.has(id) && this.all.size < 29, '重复标识或区块已满 / Duplicate ID or limit reached');
    this.all.set(id, { id, kind: 'extension', zones: ['top', 'bottom'], manifest });
    return manifest;
  }
  unregister(id: string) {
    check(this.all.get(id)?.kind === 'extension');
    this.all.delete(id);
  }
  get(id: string) {
    return this.all.get(id);
  }
  list() {
    return Array.from(this.all.values());
  }
}
export const catalog = {
  protocol: 1,
  panels,
  sizes,
  operations: [
    '{id,size} integer [min,max,default], editor %, others px',
    '{id,zone?,visible?,index?} panels: menu/top/bottom, index zero-based in zone',
    '{manifest} add a sidebar component, ai.slug (reuse an existing AI id to replace its controls after approval, unchanged controls retain their values), zone top/bottom. Up to 8 controls. Types: text,check,counter,select (2-8 options). permissions must be empty.',
    '{id:"ai.slug",zone?,visible?,index?} move or hide your previous component. No access to user configuration.',
  ],
  example: [
    { id: 'preview', zone: 'top', index: 0 },
    {
      manifest: {
        protocol: 1,
        id: 'ai.focus',
        version: '1.0.0',
        name: 'Focus',
        description: 'Local checklist',
        zone: 'top',
        permissions: [],
        controls: [
          { type: 'check', label: 'Test' },
          { type: 'counter', label: 'Runs' },
          { type: 'select', label: 'Stage', options: ['Design', 'Review'] },
        ],
      },
    },
  ],
};
