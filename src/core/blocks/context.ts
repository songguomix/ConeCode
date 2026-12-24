import { check, fields, int, limit, type BlockContext, type BlockManifest } from './protocol';

// Only host components can bind a sink. No callback crosses the manifest boundary.
export type ControlEvent = Parameters<BlockContext['emit']>[0];
export function bindControls(
  m: BlockManifest,
  values: number[],
  theme: BlockContext['theme'],
  sink: (event: ControlEvent) => void,
) {
  let state: 'paused' | 'active' | 'disposed' = 'paused';
  const context: BlockContext = {
    values: [...values],
    theme: m.permissions.includes('theme.read') ? theme : undefined,
    emit(event) {
      if (state !== 'active') return;
      fields(event, 'type index value');
      check(event.type === 'control.change' && int(event.index, 0, m.controls.length - 1));
      const c = m.controls[event.index];
      check(limit(c) > 0 && int(event.value, 0, limit(c)));
      sink({ ...event });
    },
  };
  return {
    context,
    resume() {
      if (state !== 'disposed') state = 'active';
    },
    pause() {
      if (state !== 'disposed') state = 'paused';
    },
    dispose() {
      state = 'disposed';
    },
  };
}
