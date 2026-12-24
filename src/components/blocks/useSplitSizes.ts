import { useEffect, useRef, useState } from 'react';
import { find } from '../../core/blocks/layout';
import { range } from '../../core/blocks/protocol';
import { resize, useBlocks } from '../../stores/blocks.store';
import { useUIStore } from '../../stores/ui.store';

export function useSplit(
  id: 'sidebar' | 'preview' | 'editor' | 'terminal',
  key: 'sidebarWidthPx' | 'previewWidthPx' | 'editorWidthPct' | 'terminalHeightPx',
  setter: 'setEditorWidthPct' | 'setSidebarWidthPx' | 'setPreviewWidthPx' | 'setTerminalHeightPx',
) {
  const classic = useBlocks((s) => s.classic);
  const b = useBlocks((s) => find(s.data.layout, id));
  const old = useUIStore((s) => s[key]);
  const [preview, setPreview] = useState<number>();
  const pending = useRef<number>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  function flush() {
    const size = pending.current;
    if (size === undefined) return;
    pending.current = undefined;
    clearTimeout(timer.current);
    void resize(id, size).then(() => {
      if (pending.current === undefined) setPreview(undefined);
    });
  }
  useEffect(() => {
    window.addEventListener('pointerup', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener('pointerup', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [id]);
  return [
    classic ? old : (preview ?? b.size),
    (value: number) => {
      if (classic) return useUIStore.getState()[setter](value);
      if (!b.pinned) {
        const [min, max] = range(id)!;
        pending.current = Math.min(max, Math.max(min, value));
        setPreview(pending.current);
        clearTimeout(timer.current);
        timer.current = setTimeout(flush, 120);
      }
    },
    !classic && b.pinned,
  ] as const;
}
