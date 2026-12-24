import { describe, expect, it } from 'vitest';
import { MAX_LIVE_GUESTS, selectLiveGuestIds, updateRecentIds } from './liveGuests';

const tab = (id: string, mounted = true) => ({ id, mountUrl: mounted ? `https://${id}.test/` : null });

describe('selectLiveGuestIds', () => {
  it('always keeps the active tab live', () => {
    const tabs = [tab('a'), tab('b'), tab('c'), tab('d')];
    const live = selectLiveGuestIds(tabs, 'd', ['a', 'b', 'c']);
    expect(live.has('d')).toBe(true);
    expect(live.size).toBeLessThanOrEqual(MAX_LIVE_GUESTS);
  });

  it('caps resident webviews at the LRU limit as tabs accumulate', () => {
    const tabs = Array.from({ length: 20 }, (_, i) => tab(`t${i}`));
    let recent: string[] = [];
    for (const t of tabs) {
      recent = updateRecentIds(recent, t.id);
      const live = selectLiveGuestIds(tabs, t.id, recent);
      expect(live.size).toBeLessThanOrEqual(MAX_LIVE_GUESTS);
    }
    // After visiting t0..t19 in order, the three most recent stay warm.
    expect([...selectLiveGuestIds(tabs, 't19', recent)].sort()).toEqual(['t17', 't18', 't19']);
  });

  it('evicts the least recently used background guest when switching back', () => {
    const tabs = [tab('a'), tab('b'), tab('c'), tab('d')];
    let recent = updateRecentIds([], 'a');
    recent = updateRecentIds(recent, 'b');
    recent = updateRecentIds(recent, 'c');
    // Selecting 'a' again keeps a, c, b — evicting nothing beyond the cap when d opens.
    recent = updateRecentIds(recent, 'd');
    const live = selectLiveGuestIds(tabs, 'd', recent);
    expect(live.has('d')).toBe(true);
    expect(live.has('a')).toBe(false);
  });

  it('does not let unloaded new-tab pages consume warm guest slots', () => {
    const tabs = [tab('blank', false), tab('a'), tab('b')];
    const live = selectLiveGuestIds(tabs, 'a', ['blank', 'b'], 2);
    expect([...live].sort()).toEqual(['a', 'b']);
  });

  it('ignores closed tabs still referenced by stale recent ids', () => {
    const tabs = [tab('open')];
    expect([...selectLiveGuestIds(tabs, 'open', ['closed'])]).toEqual(['open']);
  });
});
