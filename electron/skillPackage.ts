import fs from 'node:fs';
import zlib from 'node:zlib';
import { draftFromMarkdown, type SkillDraft } from '../src/core/skills/skills';

/** A .skill file is a ZIP archive containing a SKILL.md file. */
export interface SkillPackageDraft {
  draft: SkillDraft;
  /** Relative paths found in the package. This is informational only. */
  files: string[];
}

const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;
const MAX_SKILL_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 2_000;

function readUInt32(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 4 > buffer.length) throw new Error('Invalid .skill package.');
  return buffer.readUInt32LE(offset);
}

function readUInt16(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 2 > buffer.length) throw new Error('Invalid .skill package.');
  return buffer.readUInt16LE(offset);
}

function safeEntryName(name: string): boolean {
  const normalized = name.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return false;
  return normalized.split('/').every((part: string) => part && part !== '.' && part !== '..');
}

function decodeName(bytes: Buffer): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function parseCentralDirectory(buffer: Buffer): ZipEntry[] {
  // EOCD is followed by at most a 64 KiB comment. ZIP64 is intentionally not
  // accepted because a skill package should be small and inspectable.
  const min = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) {
    if (i >= 0 && readUInt32(buffer, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('The .skill file is not a valid ZIP package.');

  const entries = readUInt16(buffer, eocd + 10);
  const centralSize = readUInt32(buffer, eocd + 12);
  const centralOffset = readUInt32(buffer, eocd + 16);
  if (entries > MAX_ENTRIES || centralOffset + centralSize > buffer.length) {
    throw new Error('The .skill package is too large or malformed.');
  }

  const out: ZipEntry[] = [];
  let cursor = centralOffset;
  for (let i = 0; i < entries; i++) {
    if (readUInt32(buffer, cursor) !== 0x02014b50) throw new Error('The .skill package has an invalid directory.');
    const flags = readUInt16(buffer, cursor + 8);
    const method = readUInt16(buffer, cursor + 10);
    const compressedSize = readUInt32(buffer, cursor + 20);
    const uncompressedSize = readUInt32(buffer, cursor + 24);
    const nameLength = readUInt16(buffer, cursor + 28);
    const extraLength = readUInt16(buffer, cursor + 30);
    const commentLength = readUInt16(buffer, cursor + 32);
    const localOffset = readUInt32(buffer, cursor + 42);
    const nameStart = cursor + 46;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > centralOffset + centralSize || next > buffer.length) throw new Error('The .skill package has an invalid directory.');
    const name = decodeName(buffer.subarray(nameStart, nameStart + nameLength)).replace(/\\/g, '/');
    if (safeEntryName(name)) out.push({ name, flags, method, compressedSize, uncompressedSize, localOffset });
    cursor = next;
  }
  return out;
}

function readEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  if (entry.flags & 0x1) throw new Error('Encrypted .skill packages are not supported.');
  if (entry.uncompressedSize > MAX_SKILL_BYTES || entry.compressedSize > MAX_PACKAGE_BYTES) {
    throw new Error('The SKILL.md entry is too large.');
  }
  if (readUInt32(buffer, entry.localOffset) !== 0x04034b50) throw new Error('The .skill package has an invalid file entry.');
  const nameLength = readUInt16(buffer, entry.localOffset + 26);
  const extraLength = readUInt16(buffer, entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (start < 0 || end > buffer.length) throw new Error('The .skill package has an invalid file entry.');
  const compressed = buffer.subarray(start, end);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) return zlib.inflateRawSync(compressed);
  throw new Error(`The .skill package uses unsupported compression (${entry.method}).`);
}

function draftFromZip(buffer: Buffer): SkillPackageDraft {
  const entries = parseCentralDirectory(buffer);
  const files = entries.map((entry) => entry.name);
  const candidates = entries.filter((entry) => {
    const parts = entry.name.split('/');
    return parts.length > 0 && parts[parts.length - 1]?.toLowerCase() === 'skill.md' && !entry.name.endsWith('/');
  });
  if (candidates.length === 0) throw new Error('The .skill package does not contain SKILL.md.');
  if (candidates.length > 1) throw new Error('The .skill package contains more than one SKILL.md.');
  const raw = readEntry(buffer, candidates[0]).toString('utf8');
  const draft = draftFromMarkdown(raw);
  if (!draft) throw new Error('SKILL.md does not contain a skill name.');
  return { draft, files };
}

/** Read either a ZIP .skill package or a plain-text SKILL.md file. */
export function readSkillPackage(filePath: string): SkillPackageDraft {
  if (!filePath || !fs.statSync(filePath).isFile()) throw new Error('Choose a .skill package or SKILL.md file.');
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_PACKAGE_BYTES) throw new Error('The .skill package is too large.');
  const buffer = fs.readFileSync(filePath);
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50) return draftFromZip(buffer);
  const draft = draftFromMarkdown(buffer.toString('utf8'));
  if (!draft) throw new Error('That file is not a usable SKILL.md.');
  return { draft, files: [filePath.split(/[\\/]/).pop() || 'SKILL.md'] };
}
