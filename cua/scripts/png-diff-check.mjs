// Decode two 8-bit RGBA PNG screenshots and report the bounding box of pixels
// that differ. Used to verify the white pointer overlay is actually rendered.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

function decode(path) {
  const buf = readFileSync(path);
  let offset = 8;
  let width, height, colorType;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8) throw new Error('Only 8-bit PNGs are supported');
    } else if (type === 'IDAT') idat.push(data);
    offset += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const line = Buffer.alloc(stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    raw.copy(line, 0, src, src + stride);
    src += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v;
      if (filter === 0) v = line[x];
      else if (filter === 1) v = line[x] + a;
      else if (filter === 2) v = line[x] + b;
      else if (filter === 3) v = line[x] + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = line[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`Bad filter ${filter}`);
      line[x] = v & 0xff;
    }
    line.copy(prev);
    for (let x = 0; x < width; x++) {
      const s = x * channels, d = (y * width + x) * 4;
      if (colorType === 6) line.copy(out, d, s, s + 4);
      else if (colorType === 2) { line.copy(out, d, s, s + 3); out[d + 3] = 255; }
      else { const g = line[s]; out[d] = out[d + 1] = out[d + 2] = g; out[d + 3] = colorType === 4 ? line[s + 1] : 255; }
    }
  }
  return { width, height, rgba: out };
}

const a = decode(process.argv[2]);
const b = decode(process.argv[3]);
if (a.width !== b.width || a.height !== b.height) throw new Error('Size mismatch');
const region = process.argv.length > 6
  ? { cx: Number(process.argv[4]), cy: Number(process.argv[5]), r: Number(process.argv[6]) }
  : null;
let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, changed = 0, white = 0;
for (let i = 0; i < a.rgba.length; i += 4) {
  if (region) {
    const p0 = i / 4, x0 = p0 % a.width, y0 = (p0 / a.width) | 0;
    if (Math.abs(x0 - region.cx) > region.r || Math.abs(y0 - region.cy) > region.r) continue;
  }
  if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) {
    const p = i / 4, x = p % a.width, y = (p / a.width) | 0;
    changed++;
    if (b.rgba[i] > 240 && b.rgba[i + 1] > 240 && b.rgba[i + 2] > 240) white++;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
}
console.log(JSON.stringify({ changed, white, bounds: changed ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 } : null }));
