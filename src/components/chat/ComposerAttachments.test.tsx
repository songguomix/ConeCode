import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ComposerAttachments, {
  attachmentBaseName, attachmentExtBadge, attachmentExtRaw, formatAttachmentBytes,
} from './ComposerAttachments';
import type { ContextFile } from '../../stores/workspace.store';
import { useLanguageStore } from '../../stores/language.store';

afterEach(() => {
  useLanguageStore.getState().setLocale('en');
});

const img: ContextFile = {
  path: '/Users/me/pictures/cover-artwork.png', content: '', isImage: true,
  dataUrl: 'data:image/png;base64,AAAA', size: 2048,
};
const folder: ContextFile = {
  path: '/Users/me/code/my-project', content: 'summary', isDirectory: true, entryCount: 12,
};
const doc: ContextFile = {
  path: '/Users/me/docs/design-notes.md', content: 'hello world', size: 1536,
};
const archive: ContextFile = {
  path: '/Users/me/downloads/release-bundle.zip', content: 'meta', isBinary: true, size: 1048576,
};

describe('ComposerAttachments', () => {
  it('renders distinct image, folder, and document cards with metadata and remove buttons', () => {
    useLanguageStore.getState().setLocale('zh');
    const onRemove = vi.fn();
    const html = renderToStaticMarkup(<ComposerAttachments files={[img, folder, doc, archive]} onRemove={onRemove} />);

    expect(html).toContain('composer-attach-image');
    expect(html).toContain('aria-label="预览图片 cover-artwork.png"');
    expect(html).toContain('cover-artwork.png');

    expect(html).toContain('composer-attach-folder');
    expect(html).toContain('文件夹 · 12');

    expect(html).toContain('composer-attach-document');
    expect(html).toContain('>MD</span>');
    expect(html).toContain('MD · 1.5 KB');
    expect(html).toContain('>ZIP</span>');
    expect(html).toContain('二进制文件 · 1.0 MB');

    expect(html).toContain('aria-label="关闭 cover-artwork.png"');
    expect(html).toContain('aria-label="关闭 my-project"');
    expect(html).toContain('aria-label="关闭 design-notes.md"');
    // No nested buttons inside the clickable image card button.
    const imgBtn = html.split('class="composer-attach-image-btn"')[1].split('</button>')[0];
    expect(imgBtn).not.toContain('<button');
  });

  it('uses localized folder/document labels across all four locales', () => {
    const expected: Record<string, string> = { en: 'Folder', zh: '文件夹', zhHant: '資料夾', ja: 'フォルダ' };
    for (const [locale, label] of Object.entries(expected)) {
      useLanguageStore.getState().setLocale(locale as 'en' | 'zh' | 'zhHant' | 'ja');
      const html = renderToStaticMarkup(<ComposerAttachments files={[folder]} onRemove={() => {}} />);
      expect(html).toContain(`${label} · 12`);
    }
  });

  it('renders nothing when there are no attachments', () => {
    expect(renderToStaticMarkup(<ComposerAttachments files={[]} onRemove={() => {}} />)).toBe('');
  });

  it('handles extension badges and byte sizes cleanly', () => {
    expect(attachmentBaseName('/a/b/file.ts')).toBe('file.ts');
    expect(attachmentBaseName('C:\\dir\\file.ts')).toBe('file.ts');
    expect(attachmentExtBadge('notes.md')).toBe('MD');
    expect(attachmentExtBadge('.gitignore')).toBe('');
    expect(attachmentExtBadge('data.jsonl')).toBe('');
    expect(attachmentExtRaw('data.jsonl')).toBe('JSONL');
    expect(formatAttachmentBytes(512)).toBe('512 B');
    expect(formatAttachmentBytes(1536)).toBe('1.5 KB');
    expect(formatAttachmentBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatAttachmentBytes(undefined)).toBe('');
  });
});
