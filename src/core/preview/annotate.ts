// Shared UI store pieces for annotate-to-chat (pure helpers + types).
// Coordinates are normalized 0–1 over the preview frame so they survive resizes.

export interface AnnotatePin {
  id: string;
  /** 0–1 across the frame width. */
  x: number;
  /** 0–1 down the frame height. */
  y: number;
  label: string;
}

export function formatPinPrompt(pin: AnnotatePin, extra?: string): string {
  const xPct = Math.round(pin.x * 1000) / 10;
  const yPct = Math.round(pin.y * 1000) / 10;
  const base = `[预览标注 ${pin.label} · 约 ${xPct}% × ${yPct}%，相对预览画布]`;
  return extra?.trim() ? `${base} ${extra.trim()}` : `${base} 请针对这一点做精准修改。`;
}

/** Place a pin from a pointer event over the frame element. */
export function pinFromPointer(
  e: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
  label = '点',
): Omit<AnnotatePin, 'id'> | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y, label };
}

export function nextPinLabel(existing: number): string {
  return `点${existing + 1}`;
}

/** Compact coordinate summary for badges/popovers, e.g. "25.5% × 50%". */
export function formatPinCoords(pin: AnnotatePin): string {
  const xPct = Math.round(pin.x * 1000) / 10;
  const yPct = Math.round(pin.y * 1000) / 10;
  return `${xPct}% × ${yPct}%`;
}

export interface PreviewElementDraft {
  id: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
}

/**
 * Structured reference block carrying selected preview pins and picked elements
 * to the model as reference data for the turn (not written into textarea text).
 */
export function formatPreviewReference(
  pins: readonly AnnotatePin[],
  elements: readonly PreviewElementDraft[],
  pickedLead: string,
): string {
  const parts: string[] = ['[预览选中的坐标与元素 · 相对当前预览页面]'];
  if (pins.length > 0) {
    parts.push('坐标钉选（相对预览画布宽高百分比）：');
    for (const pin of pins) {
      parts.push(`- ${pin.label}：${formatPinCoords(pin)}`);
    }
  }
  if (elements.length > 0) {
    parts.push('选中的页面元素：');
    elements.forEach((el, index) => {
      const lines = [`${index + 1}. ${pickedLead} \`${el.selector || el.tag}\`${el.tag ? `（标签 ${el.tag}）` : ''}`];
      if (el.text) lines.push(`   文本："${el.text.replace(/\s+/g, ' ').slice(0, 200)}"`);
      if (el.html) lines.push('   ```html', `   ${el.html}`, '   ```');
      parts.push(lines.join('\n'));
    });
  }
  return parts.join('\n');
}
