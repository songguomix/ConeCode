// Drag-and-drop attachment policy: never skip dropped items. Images attach as
// base64 thumbnails, text files inline their text, folders attach as a directory
// reference with a listing summary, and binary files attach by path + metadata
// so raw bytes never turn into mojibake inside the prompt. Pure/DI for tests.

import type { ContextFile } from '../stores/workspace.store';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);

const BINARY_EXTENSIONS = new Set([
  'zip', 'gz', 'tgz', 'tar', 'rar', '7z', 'bz2', 'xz', 'dmg', 'iso', 'img', 'pak', 'asar',
  'exe', 'msi', 'dll', 'so', 'dylib', 'a', 'o', 'class', 'jar', 'pyc', 'bin', 'dat',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pages', 'numbers', 'key', 'odt', 'ods', 'odp',
  'mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'sqlite', 'sqlite3', 'db', 'psd', 'ai', 'sketch',
]);

export interface DropAttachmentDeps {
  getPathForFile: (file: File) => string;
  stat: (filePath: string) => Promise<{ size: number; isDirectory: boolean; isFile: boolean } | null>;
  readDir: (dirPath: string) => Promise<{ name: string; isDirectory: boolean }[]>;
  readText: (filePath: string) => Promise<string | null>;
  readBase64: (filePath: string) => Promise<string | null>;
  addContextFileEntry: (file: ContextFile) => void;
  addPastedImage: (dataUrl: string, name?: string) => void;
  readFileDataUrl: (file: File) => Promise<string | null>;
  readFileText: (file: File) => Promise<string | null>;
}

export function isImageAttachmentPath(filePath: string): boolean {
  const ext = filePath.split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXTENSIONS.has(ext);
}

export function isBinaryAttachmentPath(filePath: string): boolean {
  const ext = filePath.split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? '';
  return BINARY_EXTENSIONS.has(ext);
}

function formatSize(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return 'size unknown';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function binaryNote(filePath: string, size: number | undefined, mime: string): string {
  return `Binary attachment (${formatSize(size)}, ${mime || 'application/octet-stream'}). Bytes are not inlined as text; read or convert this file with tools using path: ${filePath}`;
}

function directorySummary(entries: { name: string; isDirectory: boolean }[]): string {
  const names = entries.slice(0, 80).map((e) => (e.isDirectory ? `${e.name}/` : e.name));
  const more = entries.length > names.length ? ` (and ${entries.length - names.length} more)` : '';
  return `Folder reference with ${entries.length} non-hidden top-level entries: ${names.join(', ')}${more}.\nList or read files inside this folder with tools using path reference above.`;
}

function isNulBinary(text: string): boolean {
  // Scan a small sample for NUL bytes so mislabeled binary extensions don't
  // inject decoded garbage into the prompt.
  return text.slice(0, 8192).includes('\u0000');
}

/**
 * Attach every dropped item into the current composer context. Nothing is
 * filtered out by kind, size, or folder status. `addContextFileEntry` dedupes by
 * path; folder/binary summaries keep large or binary payloads out of code fences
 * while preserving the exact path for tool access.
 */
export async function attachDroppedFiles(
  files: readonly File[],
  deps: DropAttachmentDeps,
): Promise<{ added: number }> {
  let added = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let filePath = '';
    try {
      filePath = deps.getPathForFile(file) || '';
    } catch {
      filePath = '';
    }

    if (!filePath) {
      const name = file.name || `dropped-${Date.now()}-${i}`;
      if (file.type.startsWith('image/')) {
        let dataUrl: string | null = null;
        try { dataUrl = await deps.readFileDataUrl(file); } catch { dataUrl = null; }
        if (dataUrl) deps.addPastedImage(dataUrl, name);
        else deps.addContextFileEntry({ path: name, content: binaryNote(name, file.size, file.type), isBinary: true, size: file.size });
      } else {
        let text: string | null = null;
        try { text = await deps.readFileText(file); } catch { text = null; }
        if (text != null && !isNulBinary(text) && !isBinaryAttachmentPath(name)) {
          deps.addContextFileEntry({ path: name, content: text, size: file.size || text.length });
        } else {
          deps.addContextFileEntry({ path: name, content: binaryNote(name, file.size, file.type), isBinary: true, size: file.size });
        }
      }
      added++;
      continue;
    }

    let info: { size: number; isDirectory: boolean; isFile: boolean } | null = null;
    try { info = await deps.stat(filePath); } catch { info = null; }

    if (info?.isDirectory) {
      let entries: { name: string; isDirectory: boolean }[] = [];
      try { entries = await deps.readDir(filePath); } catch { entries = []; }
      deps.addContextFileEntry({ path: filePath, content: directorySummary(entries), isDirectory: true, entryCount: entries.length });
      added++;
      continue;
    }

    if (isImageAttachmentPath(filePath)) {
      let dataUrl: string | null = null;
      try { dataUrl = await deps.readBase64(filePath); } catch { dataUrl = null; }
      if (dataUrl) {
        deps.addContextFileEntry({ path: filePath, content: '', isImage: true, dataUrl, size: info?.size });
      } else {
        deps.addContextFileEntry({ path: filePath, content: binaryNote(filePath, info?.size, file.type), isBinary: true, size: info?.size });
      }
      added++;
      continue;
    }

    if (!isBinaryAttachmentPath(filePath)) {
      let text: string | null = null;
      try { text = await deps.readText(filePath); } catch { text = null; }
      if (text != null && !isNulBinary(text)) {
        deps.addContextFileEntry({ path: filePath, content: text, size: info?.size ?? text.length });
        added++;
        continue;
      }
      if (text == null && !info) {
        // Metadata and text read both failed (e.g. transient permission/mount issue):
        // still attach the path reference rather than dropping it silently.
        deps.addContextFileEntry({ path: filePath, content: `Path reference attached (unreadable during drop): ${filePath}`, isBinary: true });
        added++;
        continue;
      }
    }

    deps.addContextFileEntry({ path: filePath, content: binaryNote(filePath, info?.size, file.type), isBinary: true, size: info?.size });
    added++;
  }

  return { added };
}
