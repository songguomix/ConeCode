// Bounded scrollback + pure buffer helpers for terminal sessions. Without a
// cap, `lines` grew forever and every PTY chunk re-parsed and re-rendered the
// entire history — O(n²) work multiplied across every open terminal tab.

export const MAX_SCROLLBACK_CHARS = 120_000;

/** Append output and trim the oldest text (on a line boundary when possible). */
export function appendScrollback(current: string, chunk: string, max = MAX_SCROLLBACK_CHARS): string {
  const next = current + chunk;
  if (next.length <= max) return next;
  const excess = next.length - max;
  const newline = next.indexOf('\n', excess);
  // Drop through the first full line past the cutoff, or hard-cut if the tail
  // itself is one giant line.
  const cut = newline !== -1 && newline < excess + 8192 ? newline + 1 : excess;
  return next.slice(cut);
}
