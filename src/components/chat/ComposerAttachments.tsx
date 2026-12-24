import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FiFolder, FiFileText, FiX, FiMaximize2 } from 'react-icons/fi';
import type { ContextFile } from '../../stores/workspace.store';
import { useLanguageStore } from '../../stores/language.store';

export function attachmentBaseName(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() || filePath;
}

/** Uppercase short extension for the document badge (max 4 chars), or ''. */
export function attachmentExtBadge(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0 || idx === fileName.length - 1) return '';
  const ext = fileName.slice(idx + 1);
  return ext.length <= 4 ? ext.toUpperCase() : '';
}

export function attachmentExtRaw(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 && idx < fileName.length - 1 ? fileName.slice(idx + 1).toUpperCase() : '';
}

export function formatAttachmentBytes(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ComposerAttachmentsProps {
  files: ContextFile[];
  onRemove: (path: string) => void;
}

/**
 * Attachment cards rendered inside the white composer card above the textarea:
 * - images: polaroid-style thumbnail card with filename caption & lightbox preview
 * - folders: warm-tinted folder badge card with entry count
 * - documents/binaries: extension-badge card with kind/size subtitle
 */
export default function ComposerAttachments({ files, onRemove }: ComposerAttachmentsProps) {
  const { t } = useLanguageStore();
  const [preview, setPreview] = useState<{ name: string; src: string; path: string } | null>(null);

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  if (files.length === 0) return null;

  return (
    <>
      <div className="composer-attachments" role="list" aria-label={t('attachFiles')}>
        {files.map((file) => {
          const name = attachmentBaseName(file.path);
          if (file.isImage && file.dataUrl) {
            return (
              <div key={file.path} role="listitem" className="composer-attach-image" title={file.path}>
                <button
                  type="button"
                  className="composer-attach-image-btn"
                  onClick={() => setPreview({ name, src: file.dataUrl!, path: file.path })}
                  title={`${t('previewAttachmentImage')} · ${name}`}
                  aria-label={`${t('previewAttachmentImage')} ${name}`}
                >
                  <span className="composer-attach-thumb">
                    <img src={file.dataUrl} alt={name} />
                    <span className="composer-attach-thumb-overlay" aria-hidden="true"><FiMaximize2 size={15} /></span>
                  </span>
                  <span className="composer-attach-name truncate">{name}</span>
                </button>
                <button
                  type="button"
                  className="composer-attach-remove"
                  onClick={() => onRemove(file.path)}
                  aria-label={`${t('dismiss')} ${name}`}
                  title={`${t('dismiss')} ${name}`}
                >
                  <FiX size={11} aria-hidden="true" />
                </button>
              </div>
            );
          }

          if (file.isDirectory) {
            return (
              <div key={file.path} role="listitem" className="composer-attach-card composer-attach-folder" title={file.path}>
                <span className="composer-attach-icon" aria-hidden="true"><FiFolder size={17} /></span>
                <span className="composer-attach-meta">
                  <span className="composer-attach-title truncate">{name}</span>
                  <span className="composer-attach-sub truncate">
                    {t('attachKindFolder')}{file.entryCount != null ? ` · ${file.entryCount}` : ''}
                  </span>
                </span>
                <button
                  type="button"
                  className="composer-attach-remove"
                  onClick={() => onRemove(file.path)}
                  aria-label={`${t('dismiss')} ${name}`}
                  title={`${t('dismiss')} ${name}`}
                >
                  <FiX size={12} aria-hidden="true" />
                </button>
              </div>
            );
          }

          const badge = attachmentExtBadge(name);
          const extLabel = attachmentExtRaw(name);
          const sizeText = formatAttachmentBytes(file.size ?? file.content.length);
          const kindLabel = file.isBinary ? t('attachKindBinary') : (extLabel || t('attachKindDocument'));
          const sub = sizeText ? `${kindLabel} · ${sizeText}` : kindLabel;
          return (
            <div key={file.path} role="listitem" className="composer-attach-card composer-attach-document" title={file.path}>
              <span className="composer-attach-icon" aria-hidden="true">
                {badge ? <span>{badge}</span> : <FiFileText size={17} />}
              </span>
              <span className="composer-attach-meta">
                <span className="composer-attach-title truncate">{name}</span>
                <span className="composer-attach-sub truncate">{sub}</span>
              </span>
              <button
                type="button"
                className="composer-attach-remove"
                onClick={() => onRemove(file.path)}
                aria-label={`${t('dismiss')} ${name}`}
                title={`${t('dismiss')} ${name}`}
              >
                <FiX size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      {preview && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 backdrop-blur-xl p-6 anim-scrim"
          onClick={() => setPreview(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={preview.name}
            className="flex max-w-[min(900px,92vw)] max-h-[88vh] flex-col overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 border-b border-[var(--glass-border)] px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">{preview.name}</div>
                <div className="truncate text-[11px] text-[var(--text-muted)]">{preview.path}</div>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                aria-label={t('close')}
                title={t('close')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-3)] transition-colors cursor-pointer"
              >
                <FiX size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="flex items-center justify-center overflow-auto bg-black/5 p-3 dark:bg-black/30">
              <img src={preview.src} alt={preview.name} className="max-h-[76vh] max-w-full rounded-xl object-contain" />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
