/** Public v1 data contract. Runtime registration is via a reviewed JSON file. */
export { BlockRegistry, parseManifest, catalog, panels, sizes } from './protocol';
export type { BlockManifest, BlockDefinition, BlockContext, Control, Zone } from './protocol';
export type { LayoutDocument, BlockInstance } from './layout';
export { portable, preflight } from './profiles';
