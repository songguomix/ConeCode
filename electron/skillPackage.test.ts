import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { readSkillPackage } from './skillPackage';

const temporaryPaths: string[] = [];

function zipSingle(name: string, content: string, deflate = false): Buffer {
  const fileName = Buffer.from(name, 'utf8');
  const raw = Buffer.from(content, 'utf8');
  const data = deflate ? zlib.deflateRawSync(raw) : raw;
  const local = Buffer.alloc(30 + fileName.length + data.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(fileName.length, 26);
  fileName.copy(local, 30);
  data.copy(local, 30 + fileName.length);

  const central = Buffer.alloc(46 + fileName.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  fileName.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

function writeTemporary(name: string, content: Buffer | string): string {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-skill-')), name);
  fs.writeFileSync(filePath, content);
  temporaryPaths.push(path.dirname(filePath));
  return filePath;
}

afterEach(() => {
  for (const filePath of temporaryPaths.splice(0)) fs.rmSync(filePath, { recursive: true, force: true });
});

describe('readSkillPackage', () => {
  it('reads a deflated .skill ZIP with a top-level folder', () => {
    const filePath = writeTemporary('review.skill', zipSingle('review/SKILL.md', '---\nname: Review\ndescription: Use for review\n---\n\nCheck the diff carefully.', true));
    const result = readSkillPackage(filePath);
    expect(result.draft).toMatchObject({ name: 'Review', description: 'Use for review' });
    expect(result.draft.body).toContain('Check the diff');
    expect(result.files).toContain('review/SKILL.md');
  });

  it('accepts a plain SKILL.md renamed with .skill', () => {
    const filePath = writeTemporary('plain.skill', '# House Style\n\nUse this when writing code.');
    expect(readSkillPackage(filePath).draft.name).toBe('House Style');
  });

  it('rejects a package without SKILL.md', () => {
    const filePath = writeTemporary('bad.skill', zipSingle('review/README.md', 'hello'));
    expect(() => readSkillPackage(filePath)).toThrow(/SKILL\.md/);
  });
});
