import { useEffect, useRef } from 'react';
import { FiMapPin, FiCrosshair, FiX } from 'react-icons/fi';
import { usePreviewStore } from '../../stores/preview.store';
import { useLanguageStore } from '../../stores/language.store';
import { formatPinCoords } from '../../core/preview/annotate';

/**
 * Collapsed badge for preview coordinate pins and picked elements. Sits inside
 * the composer bottom bar next to `+` and holds selections until the next send;
 * clicking opens a detail popover to review or remove individual items.
 */
export default function PreviewDraftBadge() {
  const { t } = useLanguageStore();
  const draftPins = usePreviewStore((s) => s.draftPins);
  const draftElements = usePreviewStore((s) => s.draftElements);
  const draftDetailOpen = usePreviewStore((s) => s.draftDetailOpen);
  const setDraftDetailOpen = usePreviewStore((s) => s.setDraftDetailOpen);
  const removeDraftPin = usePreviewStore((s) => s.removeDraftPin);
  const removeDraftElement = usePreviewStore((s) => s.removeDraftElement);
  const clearDraftAnnotations = usePreviewStore((s) => s.clearDraftAnnotations);
  const rootRef = useRef<HTMLDivElement>(null);

  const total = draftPins.length + draftElements.length;

  useEffect(() => {
    if (total === 0 && draftDetailOpen) setDraftDetailOpen(false);
  }, [total, draftDetailOpen, setDraftDetailOpen]);

  useEffect(() => {
    if (!draftDetailOpen) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setDraftDetailOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setDraftDetailOpen(false); }
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [draftDetailOpen, setDraftDetailOpen]);

  if (total === 0) return null;

  return (
    <div ref={rootRef} className="composer-preview-badge-wrap">
      <button
        type="button"
        className="composer-preview-badge anim-pop"
        onClick={() => setDraftDetailOpen(!draftDetailOpen)}
        aria-label={`${t('previewDraftBadgeLabel')} (${total})`}
        title={t('previewDraftBadgeLabel')}
        aria-haspopup="dialog"
        aria-expanded={draftDetailOpen}
      >
        <FiMapPin size={12} aria-hidden="true" />
        <span key={total} className="anim-stat-bump inline-block tabular-nums">{total}</span>
      </button>
      {draftDetailOpen && (
        <div
          role="dialog"
          aria-label={t('previewDraftBadgeLabel')}
          className="composer-preview-pop anim-menu"
          style={{ ['--menu-origin' as any]: 'bottom left', ['--menu-shift' as any]: '4px' }}
        >
          {draftPins.length > 0 && (
            <div className="composer-preview-group">
              <div className="composer-preview-heading">
                <span>{t('previewDraftPinsTitle')}</span>
                <span className="composer-preview-heading-count">{draftPins.length}</span>
              </div>
              {draftPins.map((pin) => (
                <div key={pin.id} className="composer-preview-row">
                  <FiMapPin size={12} className="composer-preview-row-icon" aria-hidden="true" />
                  <span className="composer-preview-row-main">
                    <span className="composer-preview-row-title">{pin.label}</span>
                    <span className="composer-preview-row-sub">{formatPinCoords(pin)}</span>
                  </span>
                  <button
                    type="button"
                    className="composer-preview-row-remove"
                    onClick={() => removeDraftPin(pin.id)}
                    aria-label={`${t('dismiss')} ${pin.label}`}
                    title={`${t('dismiss')} ${pin.label}`}
                  >
                    <FiX size={12} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {draftElements.length > 0 && (
            <div className="composer-preview-group">
              <div className="composer-preview-heading">
                <span>{t('previewDraftElementsTitle')}</span>
                <span className="composer-preview-heading-count">{draftElements.length}</span>
              </div>
              {draftElements.map((el) => {
                const selector = el.selector || el.tag || 'element';
                const label = `${t('dismiss')} ${selector}`;
                return (
                  <div key={el.id} className="composer-preview-row">
                    <FiCrosshair size={12} className="composer-preview-row-icon" aria-hidden="true" />
                    <span className="composer-preview-row-main">
                      <code className="composer-preview-row-title truncate">{selector}</code>
                      {el.text && <span className="composer-preview-row-sub truncate">{el.text}</span>}
                    </span>
                    <button
                      type="button"
                      className="composer-preview-row-remove"
                      onClick={() => removeDraftElement(el.id)}
                      aria-label={label}
                      title={label}
                    >
                      <FiX size={12} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="composer-preview-footer">
            <button type="button" onClick={clearDraftAnnotations} className="composer-preview-clear">
              {t('clear')} ({total})
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
