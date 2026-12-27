import { describe, expect, it } from 'vitest';
import { sniffImageMime } from './imageMime';

describe('sniffImageMime', () => {
  it('recognizes common image formats without any filename suffix', () => {
    expect(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe('image/png');
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageMime(Buffer.from('GIF89a....', 'ascii'))).toBe('image/gif');
    expect(sniffImageMime(Buffer.from('RIFF1234WEBPvp8 ', 'ascii'))).toBe('image/webp');
    expect(sniffImageMime(Buffer.from('BMxxxx', 'ascii'))).toBe('image/bmp');
    expect(sniffImageMime(Buffer.from('000000006674797061766966', 'hex'))).toBe('image/avif');
    expect(sniffImageMime(Buffer.from('  <?xml version="1.0"?>\n<svg viewBox="0 0 10 10">', 'utf8'))).toBe('image/svg+xml');
  });

  it('returns null for text and non-image binaries', () => {
    expect(sniffImageMime(Buffer.from('plain text notes', 'utf8'))).toBeNull();
    expect(sniffImageMime(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))).toBeNull();
  });
});
