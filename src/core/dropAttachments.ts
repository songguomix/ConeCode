// Drag-and-drop attachment policy: never skip or extension-filter dropped items.
// Classification comes from the OS/browser MIME type and the actual bytes/text
// (NUL / replacement-char sampling), not file suffixes: text files inline their
// text, images attach as base64 thumbnails, folders attach as a directory
// reference with a listing summary, and binary files attach by path + metadata
// so raw bytes never turn into mojibake inside the prompt. Pure/DI for tests.

import type { ContextFile } from '../stores/workspace.store';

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

function isBinaryText(text: string): boolean {
  // Sample decoded content rather than its extension: NUL bytes or a high
  // share of UTF-8 replacement/control characters mean it is binary data.
  const sample = text.slice(0, 8192);
  if (!sample) return false;
  if (sample.includes('\u0000')) return true;
  let suspicious = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) suspicious++;
  }
  return suspicious > sample.length * 0.05;
}

function isImageDataUrl(dataUrl: string | null): dataUrl is string {
  return !!dataUrl && /^data:image\//i.test(dataUrl);
}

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
        if (isImageDataUrl(dataUrl)) deps.addPastedImage(dataUrl, name);
        else deps.addContextFileEntry({ path: name, content: binaryNote(name, file.size, file.type), isBinary: true, size: file.size, turnScoped: true });
      } else {
        let text: string | null = null;
        try { text = await deps.readFileText(file); } catch { text = null; }
        if (text != null && !isBinaryText(text)) {
          deps.addContextFileEntry({ path: name, content: text, size: file.size || text.length, turnScoped: true });
        } else {
          // MIME may be missing/wrong on drag (e.g. extensionless image): let the
          // browser's own data URL reveal an image before treating it as binary.
          let dataUrl: string | null = null;
          try { dataUrl = await deps.readFileDataUrl(file); } catch { dataUrl = null; }
          if (isImageDataUrl(dataUrl)) deps.addPastedImage(dataUrl, name);
          else deps.addContextFileEntry({ path: name, content: binaryNote(name, file.size, file.type), isBinary: true, size: file.size, turnScoped: true });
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
      deps.addContextFileEntry({ path: filePath, content: directorySummary(entries), isDirectory: true, entryCount: entries.length, turnScoped: true });
      added++;
      continue;
    }

    if (file.type.startsWith('image/')) {
      let dataUrl: string | null = null;
      try { dataUrl = await deps.readBase64(filePath); } catch { dataUrl = null; }
      if (!isImageDataUrl(dataUrl)) {
        try { dataUrl = await deps.readFileDataUrl(file); } catch { dataUrl = null; }
      }
      if (isImageDataUrl(dataUrl)) {
        deps.addContextFileEntry({ path: filePath, content: '', isImage: true, dataUrl, size: info?.size ?? file.size });
      } else {
        deps.addContextFileEntry({ path: filePath, content: binaryNote(filePath, info?.size ?? file.size, file.type), isBinary: true, size: info?.size ?? file.size, turnScoped: true });
      }
      added++;
      continue;
    }

    let text: string | null = null;
    try { text = await deps.readText(filePath); } catch { text = null; }
    if (text != null && !isBinaryText(text)) {
      deps.addContextFileEntry({ path: filePath, content: text, size: info?.size ?? text.length, turnScoped: true });
      added++;
      continue;
    }

    // Unknown MIME or binary-looking text: content-sniff the base64 header for
    // an image (magic-byte MIME in main), otherwise keep a binary path note.
    let imageDataUrl: string | null = null;
    try {
      const candidate = await deps.readBase64(filePath);
      if (isImageDataUrl(candidate)) imageDataUrl = candidate;
    } catch { imageDataUrl = null; }
    if (imageDataUrl) {
      deps.addContextFileEntry({ path: filePath, content: '', isImage: true, dataUrl: imageDataUrl, size: info?.size ?? file.size });
    } else if (text == null && !info) {
      deps.addContextFileEntry({ path: filePath, content: `Path reference attached (unreadable during drop): ${filePath}`, isBinary: true, turnScoped: true });
    } else {
      deps.addContextFileEntry({ path: filePath, content: binaryNote(filePath, info?.size ?? file.size, file.type), isBinary: true, size: info?.size ?? file.size, turnScoped: true });
    }
    added++;
  }

  return { added };
}
