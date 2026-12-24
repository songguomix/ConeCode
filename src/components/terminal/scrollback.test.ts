import { describe, expect, it } from 'vitest';
import { appendScrollback, MAX_SCROLLBACK_CHARS } from './scrollback';

describe('appendScrollback', () => {
  it('keeps short output untouched', () => {
    expect(appendScrollback('hello', ' world')).toBe('hello world');
  });

  it('caps a runaway stream and drops whole oldest lines', () => {
    let buf = '';
    const line = '0123456789\n';
    for (let i = 0; i < 20_000; i++) buf = appendScrollback(buf, line, 10_000);
    expect(buf.length).toBeLessThanOrEqual(10_000);
    expect(buf.endsWith('\n')).toBe(true);
  });

  it('still bounds a single giant line without newlines', () => {
    const buf = appendScrollback('', 'x'.repeat(MAX_SCROLLBACK_CHARS * 2));
    expect(buf.length).toBe(MAX_SCROLLBACK_CHARS);
  });
});
