/** Detect common image MIME types from file magic bytes, independent of filename suffix. */
export function sniffImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.length >= 2 && buffer.subarray(0, 2).toString('ascii') === 'BM') return 'image/bmp';
  if (buffer.length >= 4 && (
    (buffer[0] === 0 && buffer[1] === 0 && buffer[2] === 1 && buffer[3] === 0)
    || (buffer[0] === 0 && buffer[1] === 0 && buffer[2] === 2 && buffer[3] === 0)
  )) return 'image/x-icon';
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp' && /^avi[fs]$/.test(buffer.subarray(8, 12).toString('ascii'))) return 'image/avif';
  const head = buffer.subarray(0, 1024).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}
