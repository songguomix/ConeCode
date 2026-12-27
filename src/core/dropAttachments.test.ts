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
    readBase64: async () => 'data:application/octet-stream;base64,AAAA',
    addContextFileEntry: (file) => { entries.push(file); },
    addPastedImage: vi.fn(),
    readFileDataUrl: async (f: File) => `data:${f.type || 'application/octet-stream'};base64,BBBB`,
    readFileText: async () => 'inline text',
    ...overrides,
  };
  return { deps, entries };
}

describe('attachDroppedFiles (never skip, never filter by suffix)', () => {
  it('attaches text and image files from disk', async () => {
    const { deps, entries } = makeDeps({
      readBase64: async () => 'data:image/png;base64,AAAA',
    });
    const result = await attachDroppedFiles([asFile('notes.ts'), asFile('shot.png', 'image/png')], deps);
    expect(result).toEqual({ added: 2 });
    expect(entries).toEqual([
      { path: '/tmp/notes.ts', content: 'hello text', size: 120, turnScoped: true },
      { path: '/tmp/shot.png', content: '', isImage: true, dataUrl: 'data:image/png;base64,AAAA', size: 120 },
    ]);
  });

  it('attaches folders with a directory summary instead of skipping them', async () => {
    const { deps, entries } = makeDeps({ stat: async () => ({ size: 0, isDirectory: true, isFile: false }) });
    const result = await attachDroppedFiles([asFile('my-folder')], deps);
    expect(result).toEqual({ added: 1 });
    expect(entries[0].isDirectory).toBe(true);
    expect(entries[0].turnScoped).toBe(true);
    expect(entries[0].path).toBe('/tmp/my-folder');
    expect(entries[0].content).toContain('src/');
  });

  it('ignores suffixes: .zip/.pdf with text content inline text; .log/.txt with binary content attach as binary', async () => {
    const { deps, entries } = makeDeps({
      stat: async (p: string) => ({ size: p.endsWith('huge.log') ? 50 * 1024 * 1024 : 500, isDirectory: false, isFile: true }),
      readText: async (p: string) => (p.endsWith('huge.log') ? 'raw\0bytes' : 'plain text payload'),
    });
    const result = await attachDroppedFiles([
      asFile('app.zip', 'application/zip'),
      asFile('doc.pdf', 'application/pdf'),
      asFile('huge.log'),
      asFile('noextension'),
    ], deps);
    expect(result).toEqual({ added: 4 });
    expect(entries[0]).toEqual({ path: '/tmp/app.zip', content: 'plain text payload', size: 500, turnScoped: true });
    expect(entries[1]).toEqual({ path: '/tmp/doc.pdf', content: 'plain text payload', size: 500, turnScoped: true });
    expect(entries[2].isBinary).toBe(true);
    expect(entries[2].content).toContain('Binary attachment');
    expect(entries[2].content).not.toContain('raw\0bytes');
    expect(entries[3]).toEqual({ path: '/tmp/noextension', content: 'plain text payload', size: 500, turnScoped: true });
  });

  it('routes NUL-containing files to binary notes instead of mojibake and attaches their path', async () => {
    const { deps, entries } = makeDeps({ readText: async () => 'abc\u0000def' });
    await attachDroppedFiles([asFile('payload.weird')], deps);
    expect(entries[0].isBinary).toBe(true);
    expect(entries[0].turnScoped).toBe(true);
    expect(entries[0].content).not.toContain('\u0000');
  });

  it('attaches images by MIME or magic-sniffed data URL, never by extension', async () => {
    const { deps, entries } = makeDeps({
      readBase64: async (p: string) => p.includes('blobimg') ? 'data:image/webp;base64,CCCC' : 'data:application/octet-stream;base64,AAAA',
      readText: async (p: string) => p.includes('blobimg') ? 'RIFF\u0000binary' : 'hello',
    });
    await attachDroppedFiles([
      asFile('weird-suffix.imgfile', 'image/webp'),
      asFile('blobimg.unknown', 'application/octet-stream'),
    ], deps);
    expect(entries).toEqual([
      { path: '/tmp/weird-suffix.imgfile', content: '', isImage: true, dataUrl: 'data:image/webp;base64,BBBB', size: 120 },
      { path: '/tmp/blobimg.unknown', content: '', isImage: true, dataUrl: 'data:image/webp;base64,CCCC', size: 120 },
    ]);
  });

  it('attaches pathless images via addPastedImage and pathless text/binary without skipping or suffix rules', async () => {
    const { deps, entries } = makeDeps({
      getPathForFile: () => '',
      readFileText: async () => 'inline text',
    });
    const result = await attachDroppedFiles([
      asFile('img.data', 'image/png'),
      asFile('script.bin', 'text/x-custom'),
      asFile('blob.weird', 'application/octet-stream'),
    ], deps);
    expect(result).toEqual({ added: 3 });
    expect(deps.addPastedImage).toHaveBeenCalledWith('data:image/png;base64,BBBB', 'img.data');
    // Both remaining items are clean text, regardless of .bin/.weird suffix.
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ path: 'script.bin', content: 'inline text', turnScoped: true });
    expect(entries[1]).toMatchObject({ path: 'blob.weird', content: 'inline text', turnScoped: true });
  });

  it('still attaches a path reference when stat and read both fail', async () => {
    const { deps, entries } = makeDeps({ stat: async () => null, readText: async () => null });
    const result = await attachDroppedFiles([asFile('ghost.ts')], deps);
    expect(result).toEqual({ added: 1 });
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe('/tmp/ghost.ts');
  });
});
