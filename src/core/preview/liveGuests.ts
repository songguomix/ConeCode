// Keeping every visited <webview> mounted means one full Chromium guest process
// per tab — and CSS visibility:hidden does NOT pause the page's animations,
// rAF loops or timers (document.visibilityState stays 'visible'). With enough
// tabs open the preview burns CPU and GBs of RAM in pages nobody is looking at.
// Keep only the active tab plus a small LRU warm set alive; colder tabs reload
// from their last known `url` when selected again.

export const MAX_LIVE_GUESTS = 3;

/** Most-recent-first list of selected tab ids (deduped, bounded). */
export function updateRecentIds(recentIds: readonly string[], activeTabId: string, max = MAX_LIVE_GUESTS): string[] {
  return [activeTabId, ...recentIds.filter((id) => id !== activeTabId)].slice(0, Math.max(1, max));
}

/** Ids of tabs whose <webview> element should currently exist. */
export function selectLiveGuestIds(
  tabs: readonly { id: string; mountUrl: string | null }[],
  activeTabId: string,
  recentIds: readonly string[],
  max = MAX_LIVE_GUESTS,
): Set<string> {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const live = new Set<string>();
  for (const id of [activeTabId, ...recentIds]) {
    if (live.size >= max) break;
    const tab = byId.get(id);
    // A tab with mountUrl === null has no <webview> yet; it must not consume a
    // warm slot that a loaded page could use.
    if (tab?.mountUrl && !live.has(id)) live.add(id);
  }
  return live;
}
