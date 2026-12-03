import { useEffect } from 'react';
import { FiAlertCircle, FiCheckCircle, FiRefreshCw, FiX } from 'react-icons/fi';
import { useDshMarketStore } from '../../stores/dshMarket.store';
import { useLanguageStore } from '../../stores';
import { marketText } from '../../core/dsh-market/marketI18n';
import DiscoverView from './DiscoverView';
import InstalledView from './InstalledView';
import SourcesView from './SourcesView';
import PluginDetailView from './PluginDetailView';
import './dsh-market.css';

export default function DshMarketPanel() {
  const open = useDshMarketStore((s) => s.open);
  const tab = useDshMarketStore((s) => s.tab);
  const snapshot = useDshMarketStore((s) => s.snapshot);
  const error = useDshMarketStore((s) => s.error);
  const notice = useDshMarketStore((s) => s.notice);
  const selectedPluginId = useDshMarketStore((s) => s.selectedPluginId);
  const setTab = useDshMarketStore((s) => s.setTab);
  const closePanel = useDshMarketStore((s) => s.closePanel);
  const clearSelection = useDshMarketStore((s) => s.clearSelection);
  const refreshSources = useDshMarketStore((s) => s.refreshSources);
  const sourceBusy = useDshMarketStore((s) => s.sourceBusy);
  const clearError = useDshMarketStore((s) => s.clearError);
  const pushNotice = useDshMarketStore((s) => s.pushNotice);
  const locale = useLanguageStore((s) => s.locale);
  const t = (key: string) => marketText(locale, key);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (selectedPluginId) clearSelection();
        else closePanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selectedPluginId, clearSelection, closePanel]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => pushNotice(null), 4200);
    return () => clearTimeout(timer);
  }, [notice, pushNotice]);

  if (!open) return null;

  const tabs = ['discover', 'installed', 'sources'] as const;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-2 sm:p-4 bg-[var(--scrim)] backdrop-blur-sm" onMouseDown={(event) => {
      if (event.target === event.currentTarget) closePanel();
    }}>
      <div role="dialog" aria-modal="true" aria-label={t('title')}
        className="dsh-market-panel w-[min(1056px,calc(100vw-16px))] h-[min(94vh,920px)] rounded-2xl border border-[var(--dm-border)] flex flex-col overflow-hidden">
        <header className="shrink-0 border-b border-[var(--dm-border)] px-4 pt-4 sm:px-7">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
            <div className="flex gap-1">
              <button disabled={sourceBusy !== null} onClick={() => void refreshSources()} aria-label={t('sync')} title={t('sync')} className="dm-icon-button">
                <FiRefreshCw size={15} className={sourceBusy !== null ? 'animate-spin' : ''} />
              </button>
              <button onClick={closePanel} aria-label={t('close')} title={t('close')} className="dm-icon-button"><FiX size={17} /></button>
            </div>
          </div>
          <nav aria-label={t('title')} className="mt-2 flex gap-5 overflow-x-auto">
            {tabs.map((item) => (
              <button key={item} onClick={() => setTab(item)} aria-current={tab === item ? 'page' : undefined}
                className="dm-nav-item">{t(item)}</button>
            ))}
          </nav>
        </header>
        {snapshot?.offline && <p role="status" className="px-5 pt-3 text-xs text-[var(--warning-text)]">{t('offline')}</p>}

        {error && (
          <div role="alert" className="shrink-0 mx-5 mt-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-600 dark:text-red-400 flex items-start gap-2">
            <FiAlertCircle size={13} className="mt-0.5 shrink-0" />
            <span className="flex-1 whitespace-pre-wrap break-words">{error}</span>
            <button aria-label={t('close')} onClick={clearError} className="shrink-0 p-0.5 rounded hover:bg-red-500/10"><FiX size={12} /></button>
          </div>
        )}

        <main className="flex-1 min-h-0 flex flex-col">
          {selectedPluginId ? <PluginDetailView t={t} /> : tab === 'discover' ? <DiscoverView t={t} /> : tab === 'installed' ? <InstalledView t={t} /> : <SourcesView t={t} />}
        </main>

        {notice && (
          <div role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-[var(--dm-elevated)] border border-[var(--dm-border)] shadow-xl px-3.5 py-2 text-[11px] text-[var(--text-secondary)] flex items-center gap-2 max-w-[80%]">
            <FiCheckCircle size={12} className="text-[var(--success)] shrink-0" />
            <span className="truncate">{notice}</span>
          </div>
        )}
      </div>
    </div>
  );
}
