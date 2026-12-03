import { describe, expect, it } from 'vitest';
import { rsiCanStart } from './rsiStart';

describe('RSI start', () => {
  it('requires an idle conversation with a selected model', () => {
    expect(rsiCanStart(true, false)).toBe(true);
    expect(rsiCanStart(true, true)).toBe(false);
    expect(rsiCanStart(false, false)).toBe(false);
  });
});
