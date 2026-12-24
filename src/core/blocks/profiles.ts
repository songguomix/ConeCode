import { check, fields, text } from './protocol';
import { validate, type LayoutDocument } from './layout';

// Profiles carry placement only. Neither importing nor switching one can install
// a manifest, acquire permission, or replace the state of an existing control.
export interface Profile {
  name: string;
  workspace: string;
  layout: LayoutDocument;
}
export function portable(s: LayoutDocument): LayoutDocument {
  return { ...s, manifests: [], blocks: s.blocks.map((b) => ({ ...b, values: [] })) };
}
export function preflight(raw: unknown) {
  fields(raw, 'version scope manifests blocks');
  const s = validate(raw as unknown as LayoutDocument);
  check(!s.manifests.length && s.blocks.every((b) => !b.values.length));
  return s;
}
export function applyProfile(layout: LayoutDocument, saved: LayoutDocument) {
  const next = structuredClone(preflight(saved));
  next.manifests = layout.manifests;
  for (const b of layout.blocks) {
    const item = next.blocks.find((x) => x.id === b.id);
    if (item) item.values = b.values;
    else next.blocks.push(b);
  }
  return validate(next);
}
export function validateProfiles(profiles: Profile[]) {
  check(Array.isArray(profiles) && profiles.length <= 8);
  for (const p of profiles) {
    fields(p, 'name workspace layout');
    check(text(p.name, 32) && typeof p.workspace === 'string' && /^(?:[0-9a-f]{64})?$/.test(p.workspace));
    preflight(p.layout);
  }
}
export async function workspaceKey(root: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(root));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
}
