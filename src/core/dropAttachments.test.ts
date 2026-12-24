import { describe, expect, it, vi } from 'vitest';
import { attachDroppedFiles, type DropAttachmentDeps } from './dropAttachments';
import type { ContextFile } from '../stores/workspace.store';

const asFile = (name: string, type = 'text/plain', size = 10) => ({ name, type, size } as File);

function makeDeps(overrides: Partial<DropAttachmentDeps> = {}) {
  const entries: ContextFile[] = [];
  const deps: DropAttachmentDeps = {
    getPathForFile: (f) => `/tmp/${f.name}`,
    stat: async () => ({ size: 120, isDirectory: false, isFile: true }),
    readDir: async () => [{ name: 'src', isDirectory: true }, { name: 'a.ts', isDirectory: false }],
    readText: async () => 'hello text',
    readBase64: async () => 'data:image/png;base64,AAAA',
    addContextFileEntry: (file) => { entries.push(file); },
    addPastedImage: vi.fn(),
    readFileDataUrl: async () => 'data:image/png;base64,BBBB',
    readFileText: async () => 'inline text',
    ...overrides,
  };
  return { deps, entries };
}

describe('attachDroppedFiles (never skip)', () => {
  it('attaches text and image files from disk', async () => {
    const { deps, entries } = makeDeps();
    const result = await attachDroppedFiles([asFile('notes.ts'), asFile('shot.png', 'image/png')], deps);
    expect(result).toEqual({ added: 2 });
    expect(entries).toEqual([
      { path: '/tmp/notes.ts', content: 'hello text', size: 120 },
      { path: '/tmp/shot.png', content: '', isImage: true, dataUrl: 'data:image/png;base64,AAAA', size: 120 },
    ]);
  });

  it('attaches folders with a directory summary instead of skipping them', async () => {
    const { deps, entries } = makeDeps({ stat: async () => ({ size: 0, isDirectory: true, isFile: false }) });
    const result = await attachDroppedFiles([asFile('my-folder')], deps);
    expect(result).toEqual({ added: 1 });
    expect(entries[0].isDirectory).toBe(true);
    expect(entries[0].path).toBe('/tmp/my-folder');
    expect(entries[0].content).toContain('src/');
    expect(entries[0].content).toContain('a.ts');
  });

  it('attaches binary and oversized files as safe context entries without skipping', async () => {
    const { deps, entries } = makeDeps({
      stat: async (p: string) => ({ size: p.endsWith('huge.log') ? 50 * 1024 * 1024 : 500, isDirectory: false, isFile: true }),
    });
    const result = await attachDroppedFiles([
      asFile('app.zip', 'application/zip'),
      asFile('doc.pdf', 'application/pdf'),
      asFile('huge.log'),
    ], deps);
    expect(result).toEqual({ added: 3 });
    expect(entries).toHaveLength(3);
    expect(entries[0].isBinary).toBe(true);
    expect(entries[0].content).toContain('Binary attachment');
    expect(entries[1].isBinary).toBe(true);
    // Large text is not skipped — full text attached.
    expect(entries[2]).toEqual({ path: '/tmp/huge.log', content: 'hello text', size: 50 * 1024 * 1024 });
    expect(entries[0].size).toBe(500);
  });

  it('routes NUL-containing unknown files to binary notes instead of mojibake', async () => {
    const { deps, entries } = makeDeps({ readText: async () => 'abc\u0000def' });
    await attachDroppedFiles([asFile('payload.weird')], deps);
    expect(entries[0].isBinary).toBe(true);
    expect(entries[0].content).not.toContain('\u0000');
  });

  it('attaches pathless images via addPastedImage and pathless text/binary without skipping', async () => {
    const { deps, entries } = makeDeps({ getPathForFile: () => '' });
    const result = await attachDroppedFiles([
      asFile('img.png', 'image/png'),
      asFile('inline.md', 'text/markdown'),
      asFile('blob.bin', 'application/octet-stream'),
    ], deps);
    expect(result).toEqual({ added: 3 });
    expect(deps.addPastedImage).toHaveBeenCalledWith('data:image/png;base64,BBBB', 'img.png');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ path: 'inline.md', content: 'inline text' });
    expect(entries[1].isBinary).toBe(true);
  });

  it('still attaches a path reference when stat and read both fail', async () => {
    const { deps, entries } = makeDeps({ stat: async () => null, readText: async () => null });
    const result = await attachDroppedFiles([asFile('ghost.ts')], deps);
    expect(result).toEqual({ added: 1 });
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe('/tmp/ghost.ts');
  });
});
