import { FiChevronLeft, FiChevronRight, FiGitBranch, FiSliders, FiSearch, FiX } from 'react-icons/fi';
import { useState } from 'react';
import semver from 'semver';
import { useDshMarketStore } from '../../stores/dshMarket.store';
import type { CatalogPage } from '../../core/dsh-market/types';
import { CompatBadge, PluginIcon } from './MarketCommon';
import RepositoryImportDialog from './RepositoryImportDialog';

export default function DiscoverView({ t }: { t: (key: string) => string }) {
  const snapshot = useDshMarketStore((s) => s.snapshot);
  const loading = useDshMarketStore((s) => s.loading);
  const query = useDshMarketStore((s) => s.query);
  const category = useDshMarketStore((s) => s.category);
  const label = useDshMarketStore((s) => s.label);
  const sort = useDshMarketStore((s) => s.sort);
  const page = useDshMarketStore((s) => s.page);
  const compatibleOnly = useDshMarketStore((s) => s.compatibleOnly);
  const compatFilter = useDshMarketStore((s) => s.compatFilter);
  const formatFilter = useDshMarketStore((s) => s.formatFilter);
  const localPreview = useDshMarketStore((s) => s.localPreview);
  const setQuery = useDshMarketStore((s) => s.setQuery);
  const setCategory = useDshMarketStore((s) => s.setCategory);
  const setLabel = useDshMarketStore((s) => s.setLabel);
  const setSort = useDshMarketStore((s) => s.setSort);
  const setPage = useDshMarketStore((s) => s.setPage);
  const setCompatibleOnly = useDshMarketStore((s) => s.setCompatibleOnly);
  const setCompatFilter = useDshMarketStore((s) => s.setCompatFilter);
  const setFormatFilter = useDshMarketStore((s) => s.setFormatFilter);
  const selectPlugin = useDshMarketStore((s) => s.selectPlugin);
  const install = useDshMarketStore((s) => s.install);
  const installLocal = useDshMarketStore((s) => s.installLocal);
  const clearLocalPreview = useDshMarketStore((s) => s.clearLocalPreview);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);

  const catalog = snapshot?.catalog;
  const totalPages = catalog ? Math.max(1, Math.ceil(catalog.total / catalog.pageSize)) : 1;
  const categories = (catalog?.categories || []).filter((item) => item.count > 0 || item.id === category);
  const labels = (catalog?.labels || []).slice(0, 12);
  const [allowScripts, setAllowScripts] = useState(false);
  const [acceptRisk, setAcceptRisk] = useState(false);
  const [installingLocal, setInstallingLocal] = useState(false);
  const requiresRisk = localPreview?.compatibility.state === 'incompatible';

  if (!snapshot && loading) {
    return <div className="flex-1 flex items-center justify-center text-sm text-[var(--text-muted)]">{t('loading')}</div>;
  }

  const activeFilters = [category !== 'all', Boolean(label), compatFilter !== 'all', formatFilter !== 'all', compatibleOnly].filter(Boolean).length;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[960px] px-4 pb-5 sm:px-7">
        <div className="flex flex-wrap items-center gap-2 py-4">
          <div className="relative min-w-0 basis-full sm:flex-1">
            <FiSearch aria-hidden="true" size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchPh')}
              aria-label={t('searchPh')} spellCheck={false} autoFocus
              className="h-10 w-full rounded-lg border border-[var(--dm-border)] bg-[var(--dm-elevated)] pl-10 pr-9 text-sm placeholder:text-[var(--text-muted)]" />
            {query && <button onClick={() => setQuery('')} aria-label={t('clearSearch')}
              className="dm-icon-button absolute right-1 top-1/2 -translate-y-1/2"><FiX size={14} /></button>}
          </div>
          <button onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen} aria-controls="market-filters" className="dm-tool-button">
            <FiSliders size={14} />{t('filters')}{activeFilters > 0 && <span className="tabular-nums">({activeFilters})</span>}
          </button>
          <button onClick={() => setRepoOpen(true)} className="dm-tool-button"><FiGitBranch size={14} />{t('importRepo')}</button>
        </div>
        <div id="market-filters" hidden={!filtersOpen}>
          <div className="mb-4 grid grid-cols-2 gap-3 border-b border-[var(--dm-border)] pb-4 sm:grid-cols-4">
            <label className="dm-filter">{t('category')}
              <select value={category} onChange={(event) => setCategory(event.target.value as typeof category)}>
                <option value="all">{t('all')}</option>
                {categories.map((item) => <option key={item.id} value={item.id}>{t(`category_${item.id}`)} ({item.count})</option>)}
              </select>
            </label>
            <label className="dm-filter">{t('filterCompat')}
              <select value={compatFilter} onChange={(event) => setCompatFilter(event.target.value as typeof compatFilter)}>
                {(['all', 'verified', 'partial', 'unverified', 'client'] as const).map((id) =>
                  <option key={id} value={id}>{t(id === 'client' ? 'filterClientUi' : id)}</option>)}
              </select>
            </label>
            <label className="dm-filter">{t('filterFormat')}
              <select value={formatFilter} onChange={(event) => setFormatFilter(event.target.value as typeof formatFilter)}>
                <option value="all">{t('formatAll')}</option><option value="dsh">{t('formatDsh')}</option><option value="native">{t('formatNative')}</option>
              </select>
            </label>
            <label className="dm-filter">{t('tags')}
              <select value={label ?? ''} onChange={(event) => setLabel(event.target.value || null)}>
                <option value="">{t('all')}</option>
                {label && !labels.some((item) => item.id === label) && <option value={label}>{label}</option>}
                {labels.map((item) => <option key={item.id} value={item.id}>{item.id} ({item.count})</option>)}
              </select>
            </label>
            <label className="col-span-full flex items-center gap-2 text-xs">
              <input type="checkbox" checked={compatibleOnly} onChange={(event) => setCompatibleOnly(event.target.checked)} />{t('compatibleOnly')}
            </label>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 border-b border-[var(--dm-border)] pb-2 text-xs text-[var(--text-muted)]">
          <span aria-live="polite">{catalog ? `${catalog.total} ${t('results')}` : t('loading')}</span>
          <select aria-label={t('sort')} value={sort} onChange={(event) => setSort(event.target.value as typeof sort)} className="max-w-[60%] bg-transparent p-1">
            <option value="relevance">{t('sortRelevance')}</option><option value="name">{t('sortName')}</option>
            <option value="updated">{t('sortUpdated')}</option><option value="downloads">{t('sortDownloads')}</option><option value="stars">{t('sortStars')}</option>
          </select>
        </div>
        <div>
          {localPreview && (
            <div className="rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/35 p-3.5">
              <div className="flex items-start gap-3">
                <PluginIcon plugin={localPreview.plugin} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">{localPreview.plugin.title}</span>
                    <span className="dm-num text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--bg-3)] text-[var(--text-muted)] font-mono">{t('sourceLocal')} · {localPreview.plugin.name}@{localPreview.version.version}</span>
                    <CompatBadge state={localPreview.compatibility.state}>{t(localPreview.compatibility.state)}</CompatBadge>
                  </div>
                  <p className="dm-prose mt-1 text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap">{localPreview.plugin.description || t('noDescription')}</p>
                  <p className="mt-1 text-[10px] text-[var(--text-muted)]">{t('localImportHint')}</p>
                  {requiresRisk && (
                    <label className="mt-2 flex items-start gap-1.5 text-[10.5px] text-[var(--warning)]">
                      <input type="checkbox" checked={acceptRisk} onChange={(event) => setAcceptRisk(event.target.checked)} />
                      <span>{localPreview.compatibility.reasons.map((reason) => reason.message).join(' · ')} {t('riskBody')}</span>
                    </label>
                  )}
                  {localPreview.plugin.format === 'dsh' && (
                    <label title={t('scriptsHint')} className="mt-2 flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                      <input type="checkbox" checked={allowScripts} onChange={(event) => setAllowScripts(event.target.checked)} />
                      {t('allowScripts')}
                    </label>
                  )}
                  {localPreview.warnings.length > 0 && (
                    <div className="mt-1.5 text-[10px] text-[var(--warning)] whitespace-pre-wrap">
                      <span className="font-medium">{t('localWarnings')}: </span>{localPreview.warnings.join(' · ')}
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-1.5 shrink-0">
                  <button disabled={installingLocal || (requiresRisk && !acceptRisk)} onClick={() => {
                    setInstallingLocal(true);
                    void installLocal(acceptRisk, allowScripts).catch(() => {}).finally(() => setInstallingLocal(false));
                  }} className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-on-solid text-[11px] font-medium hover:bg-[var(--accent-hover)]">
                    {installingLocal ? t('installing') : t('localInstall')}
                  </button>
                  <button disabled={installingLocal} onClick={clearLocalPreview} className="px-3 py-1.5 rounded-lg border border-[var(--dm-border)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                    {t('cancel')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {loading && !catalog && <p className="text-xs text-[var(--text-muted)]">{t('loading')}</p>}
          {catalog && catalog.items.length === 0 && (
            <div className="py-16 text-center text-sm text-[var(--text-muted)]">{t('empty')}</div>
          )}
          <div className="divide-y divide-[var(--dm-border)]">
            {catalog?.items.map((plugin) => (
              <PluginRow key={plugin.name} plugin={plugin} t={t}
                onOpen={() => void selectPlugin(plugin.name).catch(() => {})}
                onInstall={() => {
                  const version = plugin.versions[0].version;
                  if (plugin.compatibility.state === 'incompatible') void selectPlugin(plugin.name, version);
                  else void install(plugin.name, version).catch(() => {});
                }} />
            ))}
          </div>
          {catalog && totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 pt-2 pb-4">
              <button aria-label={t('previousPage')} disabled={page <= 1} onClick={() => setPage(page - 1)} className="w-8 h-8 rounded-lg border border-[var(--dm-border)] text-[var(--text-secondary)] disabled:opacity-35 flex items-center justify-center">
                <FiChevronLeft size={14} />
              </button>
              <span className="dm-num text-[11px] text-[var(--text-muted)] font-mono">{page} / {totalPages}</span>
              <button aria-label={t('nextPage')} disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="w-8 h-8 rounded-lg border border-[var(--dm-border)] text-[var(--text-secondary)] disabled:opacity-35 flex items-center justify-center">
                <FiChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
      {repoOpen && <RepositoryImportDialog t={t} onClose={() => setRepoOpen(false)} />}
    </div>
  );
}

function PluginRow({ plugin, t, onOpen, onInstall }: {
  plugin: CatalogPage['items'][number];
  t: (key: string) => string;
  onOpen: () => void;
  onInstall: () => void;
}) {
  // Some catalogs use a README badge as the entire package description.
  const description = plugin.description?.replace(/\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)/g, '').trim();
  const installed = plugin.installed;
  const latest = plugin.versions[0];
  const canUpdate = installed && semver.gt(latest.version, installed.version);
  return (
    <article className="dm-plugin-row">
      <button type="button" onClick={onOpen} className="group flex min-w-0 items-start gap-3 text-left">
        {plugin.icon && <PluginIcon plugin={plugin} />}
        <span className="min-w-0">
          <span className="block break-words text-[15px] font-semibold leading-5 group-hover:text-[var(--dm-accent)]">{plugin.title}</span>
          <span className="mt-1 block text-xs leading-relaxed text-[var(--text-secondary)] line-clamp-2">{description || t('noDescription')}</span>
          <span className="mt-1.5 block truncate text-xs text-[var(--text-muted)]">{plugin.author && `${plugin.author} · `}v{latest.version}</span>
        </span>
      </button>
      <div className="dm-row-actions">
        <CompatBadge state={plugin.compatibility.state}>{t(plugin.compatibility.state)}</CompatBadge>
        {!installed || canUpdate ? (
          <button onClick={onInstall} aria-label={`${t(installed ? 'update' : 'install')} · ${plugin.title}`} className="dm-install">
            {t(installed ? 'update' : 'install')}
          </button>
        ) : <span className="text-xs text-[var(--text-secondary)]">{t('installedState')}</span>}
      </div>
    </article>
  );
}
