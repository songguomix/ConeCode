import { memo, useState, useRef, useEffect, useMemo } from 'react';
import { FiSearch, FiStar, FiRefreshCw, FiCpu, FiSliders, FiChevronDown, FiCheck, FiX } from 'react-icons/fi';
import { useModelStore, useProviderStore, useUIStore, useLanguageStore, useChatStore } from '../../stores';
import { modelLimitKey } from '../../stores/model.store';
import { CONTEXT_PRESETS, formatLimitTokens, parseLimitInput } from '../../core/model/limitInput';
import { FREE_PROVIDER_ID } from '../../core/providers/free.adapter';
import ThinkingSlider from './ThinkingSlider';
import type { AIModel } from '../../types';
import { parseModelLimitDraft } from './limitDraft';
import { openGroupInWorkspace, useActiveGroupId, useEnterpriseSession } from '../home/useEnterpriseSession';
import type { GroupSharedModel } from '../home/enterpriseStore';
import { canManageGroup } from '../home/teamPermissions';

export interface ModelGroup {
  id: string;
  label: string;
  models: AIModel[];
}

export interface SharedModelItem {
  shared: GroupSharedModel;
  model: AIModel | null;
  providerName: string;
}

/**
 * Resolve group resources against the models configured on this device. A
 * group resource is only visible when it is enabled and either has no explicit
 * assignees or includes the current account. Unresolved resources stay in the
 * result so the picker can explain why they cannot be selected yet.
 */
export function resolveSharedModels(
  sharedModels: GroupSharedModel[],
  models: Map<string, AIModel[]>,
  providers: { id: string; name: string; defaultModel?: string; sharedProviderKey?: string }[],
  userId: string,
  search: string,
): SharedModelItem[] {
  const q = search.trim().toLowerCase();
  return sharedModels
    .filter((shared) => {
      if (!shared?.enabled) return false;
      const assignees = Array.isArray(shared.assignedUserIds) ? shared.assignedUserIds.filter(Boolean) : [];
      if (assignees.length && !assignees.includes(userId)) return false;
      return true;
    })
    .map((shared) => {
      const providerKey = shared.provider.trim().toLowerCase();
      const provider = providers.find((item) => item.id === shared.provider)
        || providers.find((item) => item.sharedProviderKey?.toLowerCase() === providerKey && item.defaultModel === shared.model)
        || providers.find((item) => item.name.toLowerCase() === providerKey)
        || providers.find((item) => item.sharedProviderKey?.toLowerCase() === providerKey);
      const providerId = provider?.id || shared.provider;
      const model = (models.get(providerId) || []).find((item) => item.id === shared.model || item.name === shared.name) || null;
      return { shared, model, providerName: provider?.name || shared.provider };
    })
    .filter((item) => {
      if (!q) return true;
      const { shared, model, providerName } = item;
      return [shared.name, shared.model, shared.provider, providerName, model?.id, model?.name]
        .some((value) => value?.toLowerCase().includes(q));
    });
}

export function groupModels(
  models: Map<string, AIModel[]>,
  search: string,
  favorites: string[],
  recentModels: string[],
  providers: { id: string; name: string }[],
  t: (key: string) => string,
): ModelGroup[] {
  const all = Array.from(models.values()).flat();
  const q = search.trim().toLowerCase();
  const providerLabel = (providerId: string) => providers.find((p) => p.id === providerId)?.name || providerId;
  const filtered = q
    ? all.filter((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q) || providerLabel(m.providerId).toLowerCase().includes(q))
    : all;

  const groups: ModelGroup[] = [];
  const officialModels = filtered.filter((m) => m.providerId === FREE_PROVIDER_ID);
  if (officialModels.length) groups.push({ id: 'official', label: t('officialFreeModels'), models: officialModels });

  const officialKeys = new Set(officialModels.map((m) => modelLimitKey(m.providerId, m.id)));
  const favModels = filtered.filter(
    (m) => favorites.includes(m.id) && !officialKeys.has(modelLimitKey(m.providerId, m.id)),
  );
  if (favModels.length) groups.push({ id: 'favorites', label: t('favorites'), models: favModels });

  const recentM = filtered.filter(
    (m) => recentModels.includes(m.id) && !favorites.includes(m.id) && !officialKeys.has(modelLimitKey(m.providerId, m.id)),
  );
  if (recentM.length) groups.push({ id: 'recent', label: t('recent'), models: recentM });

  const featured = new Set([...officialModels, ...favModels, ...recentM].map((m) => modelLimitKey(m.providerId, m.id)));
  const isUnfeatured = (m: AIModel) => !featured.has(modelLimitKey(m.providerId, m.id)) && m.providerId !== FREE_PROVIDER_ID;

  for (const p of providers) {
    if (p.id === FREE_PROVIDER_ID) continue;
    const pModels = filtered.filter((m) => m.providerId === p.id && isUnfeatured(m));
    if (pModels.length) groups.push({ id: `provider:${p.id}`, label: p.name, models: pModels });
  }

  // Cached models from a removed/unlisted provider must still be selectable
  // instead of silently falling through to an empty-state card.
  const knownProviders = new Set(providers.map((p) => p.id));
  const orphanGroups = new Map<string, AIModel[]>();
  for (const m of filtered) {
    if (!isUnfeatured(m) || knownProviders.has(m.providerId)) continue;
    orphanGroups.set(m.providerId, [...(orphanGroups.get(m.providerId) ?? []), m]);
  }
  for (const [providerId, pModels] of orphanGroups) {
    groups.push({ id: `provider:${providerId}`, label: providerLabel(providerId), models: pModels });
  }

  return groups;
}

/** Live "what did I just type" feedback for a limit field: ≈ 128K tokens. */
function LimitInputHint({ raw, invalidLabel }: { raw: string; invalidLabel: string }) {
  if (!raw.trim()) return null;
  const parsed = parseLimitInput(raw);
  if (parsed == null || !Number.isSafeInteger(parsed)) {
    return <span className="text-[10.5px] text-[var(--error)] leading-tight">{invalidLabel}</span>;
  }
  return <span className="text-[10.5px] text-[var(--text-muted)] leading-tight tabular-nums">≈ {formatLimitTokens(parsed)} tokens</span>;
}

function ModelSelector() {
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [editingLimits, setEditingLimits] = useState<{ providerId: string; modelId: string } | null>(null);
  const [refreshingLimits, setRefreshingLimits] = useState(false);
  const [limitDraft, setLimitDraft] = useState<{ context: string }>({ context: '' });
  const [dropDirection, setDropDirection] = useState<'up' | 'down'>('up');
  const searchRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const limitRequestRef = useRef(0);

  const models = useModelStore((s) => s.models);
  const selectModel = useModelStore((s) => s.selectModel);
  const favorites = useModelStore((s) => s.favorites);
  const recentModels = useModelStore((s) => s.recentModels);
  const toggleFavorite = useModelStore((s) => s.toggleFavorite);
  const limitOverrides = useModelStore((s) => s.limitOverrides);
  const setModelLimits = useModelStore((s) => s.setModelLimits);
  const fetchModels = useModelStore((s) => s.fetchModels);
  const fetchAllModels = useModelStore((s) => s.fetchAllModels);
  const modelsLoading = useModelStore((s) => s.loading);
  const providers = useProviderStore((s) => s.providers);
  const isOpen = useUIStore((s) => s.modelSelectorOpen);
  const toggleModelSelector = useUIStore((s) => s.toggleModelSelector);
  const closeModelSelector = useUIStore((s) => s.closeModelSelector);
  const { t } = useLanguageStore();
  const reasoningEffort = useChatStore((s) => s.reasoningEffort);
  const setReasoningEffort = useChatStore((s) => s.setReasoningEffort);
  const activeGroupId = useActiveGroupId();
  const { state: enterpriseState, remote } = useEnterpriseSession();
  const selectedModel = useModelStore((s) => s.getSelectedModel());
  // Effort is a request preference. A missing capability flag or unfamiliar
  // model name must not hide the control, including for cached catalogs.
  const showThinking = selectedModel != null && selectedModel.supportsText !== false;

  const currentUserId = remote.userId || 'local-self';
  const scopedGroupId = useMemo(() => {
    if (!activeGroupId) return null;
    const workspace = enterpriseState.cloudWorkspaces.find((item) => item.id === activeGroupId);
    if (!workspace || workspace.isPersonal || enterpriseState.deletedWorkspaceIds[workspace.id]) return null;
    const memberIds = new Set([
      ...(workspace.memberIds || []),
      ...(workspace.members || []).map((member) => member.id),
      ...(workspace.ownerId ? [workspace.ownerId] : []),
    ]);
    return memberIds.has(currentUserId) ? activeGroupId : null;
  }, [activeGroupId, currentUserId, enterpriseState.cloudWorkspaces, enterpriseState.deletedWorkspaceIds]);
  const scopedGroupName = useMemo(
    () => scopedGroupId ? enterpriseState.cloudWorkspaces.find((workspace) => workspace.id === scopedGroupId)?.name || null : null,
    [enterpriseState.cloudWorkspaces, scopedGroupId],
  );
  const scopedGroup = useMemo(
    () => scopedGroupId ? enterpriseState.cloudWorkspaces.find((workspace) => workspace.id === scopedGroupId) || null : null,
    [enterpriseState.cloudWorkspaces, scopedGroupId],
  );
  const canManageSharedModels = useMemo(
    () => !!scopedGroup && canManageGroup(scopedGroup, currentUserId, remote.role, !!remote.token),
    [currentUserId, remote.role, remote.token, scopedGroup],
  );
  const sharedModels = useMemo(() => resolveSharedModels(
    scopedGroupId ? enterpriseState.groupModels[scopedGroupId] || [] : [],
    models,
    providers,
    remote.userId || 'local-self',
    search,
  ), [scopedGroupId, enterpriseState.groupModels, models, providers, remote.userId, search]);
  const sharedSelectableKeys = useMemo(
    () => new Set(sharedModels.flatMap((item) => item.model ? [modelLimitKey(item.model.providerId, item.model.id)] : [])),
    [sharedModels],
  );
  const grouped = useMemo(() => groupModels(models, search, favorites, recentModels, providers, t)
    .map((group) => ({ ...group, models: group.models.filter((model) => !sharedSelectableKeys.has(modelLimitKey(model.providerId, model.id))) }))
    .filter((group) => group.models.length > 0),
  [models, search, favorites, recentModels, providers, t, sharedSelectableKeys]);

  const sharedSelectable = useMemo(
    () => sharedModels.flatMap((item) => item.model ? [item.model] : []),
    [sharedModels],
  );
  const flatModels = useMemo(() => [...sharedSelectable, ...grouped.flatMap((g) => g.models)], [sharedSelectable, grouped]);

  useEffect(() => {
    setSelectedIndex((index) => Math.max(0, Math.min(index, flatModels.length - 1)));
  }, [flatModels.length]);

  useEffect(() => {
    if (isOpen) containerRef.current?.querySelector(`[data-model-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, selectedIndex]);

  useEffect(() => {
    if (isOpen) searchRef.current?.focus();
    else {
      limitRequestRef.current += 1;
      setRefreshingLimits(false);
      setEditingLimits(null);
    }
    return () => { limitRequestRef.current += 1; };
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeModelSelector();
      }
    };
    if (isOpen) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeModelSelector(); return; }
    // Enter on a favorite/refresh button must activate that button, not select
    // whichever model happened to be highlighted by the search field.
    if (e.target !== searchRef.current || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex((i) => Math.max(0, Math.min(i + 1, flatModels.length - 1))); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.max(i - 1, 0)); }
    if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing && flatModels[selectedIndex]) {
      e.preventDefault();
      selectModel(flatModels[selectedIndex].id, flatModels[selectedIndex].providerId);
      closeModelSelector();
    }
  };

  const openLimitEditor = (model: AIModel) => {
    limitRequestRef.current += 1;
    setRefreshingLimits(false);
    if (editingLimits?.providerId === model.providerId && editingLimits.modelId === model.id) {
      setEditingLimits(null);
      return;
    }
    setEditingLimits({ providerId: model.providerId, modelId: model.id });
    setLimitDraft({ context: String(model.contextWindow ?? '') });
  };

  useEffect(() => {
    if (isOpen && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      if (spaceBelow > 340 && spaceBelow > spaceAbove) {
        setDropDirection('down');
      } else {
        setDropDirection('up');
      }
    }
  }, [isOpen]);

  const saveLimits = () => {
    if (!editingLimits) return;
    const limits = parseModelLimitDraft(limitDraft);
    if (!limits || refreshingLimits) return;
    limitRequestRef.current += 1;
    setModelLimits(editingLimits.providerId, editingLimits.modelId, limits);
    setEditingLimits(null);
  };

  const resetLimits = () => {
    if (!editingLimits) return;
    limitRequestRef.current += 1;
    setRefreshingLimits(false);
    setModelLimits(editingLimits.providerId, editingLimits.modelId, { contextWindow: null });
    setEditingLimits(null);
  };

  const readLimitsFromApi = async () => {
    if (!editingLimits || refreshingLimits) return;
    const request = ++limitRequestRef.current;
    setRefreshingLimits(true);
    try {
      const loaded = await fetchModels(editingLimits.providerId);
      if (!loaded || request !== limitRequestRef.current) return;
      const apiModel = useModelStore.getState().models
        .get(editingLimits.providerId)
        ?.find((m) => m.id === editingLimits.modelId);
      if (!apiModel) return;
      // Reading values is a draft operation; the saved override changes only
      // when Save is clicked, and an old request cannot edit a different model.
      setLimitDraft({
        context: String(apiModel.autoContextWindow ?? apiModel.contextWindow ?? ''),
      });
    } finally {
      if (request === limitRequestRef.current) setRefreshingLimits(false);
    }
  };

  const handleLimitKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); saveLimits(); }
    if (e.key === 'Escape') {
      e.preventDefault();
      limitRequestRef.current += 1;
      setRefreshingLimits(false);
      setEditingLimits(null);
      searchRef.current?.focus();
    }
  };

  const trimmedSearch = search.trim();
  const showSharedSection = !!scopedGroupId && (sharedModels.length > 0 || canManageSharedModels);

  return (
    <div ref={containerRef} className="composer-model">
      {showThinking && <ThinkingSlider value={reasoningEffort} onChange={setReasoningEffort} levels={selectedModel?.reasoningEfforts} />}
      <button type="button" onClick={toggleModelSelector} aria-label={t('selectModel')} aria-expanded={isOpen}
        aria-haspopup="dialog" title={selectedModel?.name || t('selectModel')} className="composer-model-trigger">
        <span className="truncate">{selectedModel?.name || t('selectModel')}</span>
        <FiChevronDown size={13} aria-hidden="true" className={`shrink-0 ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {isOpen && (
        <div role="dialog" aria-label={t('selectModel')}
          className={`model-selector-popover anim-menu absolute right-2 z-50 w-[min(340px,calc(100%-16px))] ${
            dropDirection === 'down' ? 'top-full mt-2' : 'bottom-full mb-2'
          }`}
          style={{ ['--menu-origin' as any]: dropDirection === 'down' ? 'top right' : 'bottom right', ['--menu-shift' as any]: dropDirection === 'down' ? '-4px' : '4px' }}
          onKeyDown={handleKeyDown}>
          <div className="p-2">
            <div className="model-selector-search">
              <FiSearch size={14} className="shrink-0 text-[var(--text-muted)]" />
              <input ref={searchRef} value={search} onChange={(e) => { setSearch(e.target.value); setSelectedIndex(0); }}
                aria-label={t('searchModels')}
                placeholder={t('searchModels')} className="search-input flex-1 min-w-0 bg-transparent text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]" />
              {search && (
                <button type="button" onClick={() => { setSearch(''); setSelectedIndex(0); searchRef.current?.focus(); }}
                  aria-label={t('clearSearch')} title={t('clearSearch')}
                  className="model-selector-icon-btn">
                  <FiX size={12} />
                </button>
              )}
              <button type="button" onClick={() => { void fetchAllModels(); }} disabled={modelsLoading}
                aria-label={t('refresh')}
                className="model-selector-icon-btn disabled:opacity-50"
                title={t('refresh')}>
                <FiRefreshCw size={13} className={modelsLoading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>

          <div className="max-h-[min(320px,46vh)] overflow-y-auto overscroll-contain px-2 pb-2">
            {showSharedSection && (
              <div data-model-group="group-shared" className="mb-2">
                <div className="flex min-h-6 items-center gap-1.5 px-2 text-[11px] font-medium leading-none text-[var(--accent)]">
                  <span className="min-w-0 flex-1 truncate"><span aria-hidden="true">●</span>{t('groupSharedModels')}
                    {scopedGroupName && <span className="ml-1 max-w-[150px] truncate font-normal text-[var(--text-muted)]">· {scopedGroupName}</span>}
                  </span>
                  {canManageSharedModels && scopedGroupId && (
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-1.5 py-1 text-[10px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/10"
                      aria-label="管理群共享模型"
                      title="管理群共享模型"
                      onClick={(event) => {
                        event.stopPropagation();
                        openGroupInWorkspace(scopedGroupId, 'models');
                        closeModelSelector();
                      }}
                    >
                      管理共享模型
                    </button>
                  )}
                </div>
                {sharedModels.map((item) => {
                  const model = item.model;
                  const idx = model ? flatModels.indexOf(model) : -1;
                  const isSelected = !!model && selectedModel?.providerId === model.providerId && selectedModel.id === model.id;
                  const title = model
                    ? `${item.shared.name || model.name} · ${item.providerName}`
                    : `${item.shared.name || item.shared.model} · ${item.providerName} · ${t('groupSharedUnavailable')}`;
                  return (
                    <div key={`group-shared:${item.shared.workspaceId}:${item.shared.id}`}
                      data-model-index={idx >= 0 ? idx : undefined}
                      data-active={idx >= 0 && idx === selectedIndex || undefined}
                      data-selected={isSelected || undefined}
                      aria-disabled={!model}
                      title={title}
                      onClick={() => { if (model) { selectModel(model.id, model.providerId); closeModelSelector(); } }}
                      onMouseEnter={() => { if (idx >= 0) setSelectedIndex(idx); }}
                      className={`model-selector-item group flex min-h-[36px] items-center gap-2 rounded-[10px] px-2 text-[13px] transition-colors ${model ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                      <button type="button" disabled={!model} aria-pressed={isSelected}
                        onClick={(event) => { event.stopPropagation(); if (model) { selectModel(model.id, model.providerId); closeModelSelector(); } }}
                        className={`min-w-0 flex-1 truncate text-left leading-5 ${isSelected ? 'font-medium text-[var(--accent)]' : 'font-normal text-[var(--text-primary)]'} disabled:cursor-not-allowed`}>
                        {item.shared.name || model?.name || item.shared.model}
                      </button>
                      <span className="max-w-[92px] shrink-0 truncate text-[10px] text-[var(--text-muted)]">{item.providerName}</span>
                      <span className="min-w-[34px] shrink-0 text-right text-[11px] leading-none tabular-nums text-[var(--text-muted)]">
                        {model ? formatLimitTokens(model.contextWindow) : '—'}
                      </span>
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                        {isSelected && <FiCheck size={13} className="text-[var(--accent)]" />}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {grouped.map((group, groupIndex) => (
              <div key={group.id} className={groupIndex > 0 || sharedModels.length > 0 ? 'mt-2' : ''}>
                <div className="flex h-6 items-center px-2 text-[11px] font-medium leading-none text-[var(--text-muted)]">{group.label}</div>
                {group.models.map((model) => {
                  const idx = flatModels.indexOf(model);
                  const hasReasoning = model.supportsReasoning || model.userEnabledReasoning;
                  const scopedLimitKey = modelLimitKey(model.providerId, model.id);
                  const hasLimitOverride = !!(limitOverrides[scopedLimitKey] ?? limitOverrides[model.id]);
                  const isEditing = editingLimits?.providerId === model.providerId && editingLimits.modelId === model.id;
                  const isSelected = selectedModel?.providerId === model.providerId && selectedModel.id === model.id;
                  const isFavorite = favorites.includes(model.id);
                  return (
                    <div key={scopedLimitKey}>
                      <div
                        data-model-index={idx}
                        data-active={idx === selectedIndex || undefined}
                        data-selected={isSelected || undefined}
                        onClick={() => { selectModel(model.id, model.providerId); closeModelSelector(); }}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        className="model-selector-item group flex min-h-[36px] cursor-pointer items-center gap-2 rounded-[10px] px-2 text-[13px] transition-colors">
                        <button type="button" title={model.name} aria-pressed={isSelected}
                          onClick={(e) => { e.stopPropagation(); selectModel(model.id, model.providerId); closeModelSelector(); }}
                          className={`min-w-0 flex-1 truncate text-left leading-5 ${isSelected ? 'font-medium text-[var(--accent)]' : 'font-normal text-[var(--text-primary)]'}`}>
                          {model.name}
                        </button>
                        <span className="min-w-[34px] shrink-0 text-right text-[11px] leading-none tabular-nums text-[var(--text-muted)]"
                          title={`${t('context')}: ${formatLimitTokens(model.contextWindow)}`}>
                          {formatLimitTokens(model.contextWindow)}
                        </span>
                        <div className="model-selector-actions shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                          <button type="button" onClick={() => { void toggleFavorite(model.id); }}
                            aria-label={`${t('favorites')} · ${model.name}`}
                            aria-pressed={isFavorite}
                            data-on={isFavorite || undefined}
                            className="model-selector-icon-btn"
                            title={t('favorites')}>
                            <FiStar size={12} fill={isFavorite ? 'currentColor' : 'none'} />
                          </button>
                          <button type="button" onClick={() => openLimitEditor(model)}
                            aria-label={`${t('editLimits')} · ${model.name}`}
                            aria-expanded={isEditing}
                            data-on={isEditing || hasLimitOverride || undefined}
                            className="model-selector-icon-btn"
                            title={t('editLimits')}>
                            <FiSliders size={12} />
                          </button>
                          <button type="button" onClick={() => useModelStore.getState().toggleReasoning(model.providerId, model.id)}
                            aria-label={`${hasReasoning ? t('disableReasoning') : t('enableReasoning')} · ${model.name}`}
                            aria-pressed={!!hasReasoning}
                            data-on={hasReasoning || undefined}
                            className="model-selector-icon-btn"
                            title={hasReasoning ? t('disableReasoning') : t('enableReasoning')}>
                            <FiCpu size={12} />
                          </button>
                        </div>
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                          {isSelected && <FiCheck size={13} className="text-[var(--accent)]" />}
                        </span>
                      </div>
                      {isEditing && (
                        <div className="mb-1.5 mt-0.5 rounded-xl bg-[var(--bg-1)] p-2.5 text-xs"
                          onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-start gap-2">
                            <label className="flex min-w-0 flex-1 flex-col gap-1">
                              <span className="text-[11px] leading-4 text-[var(--text-secondary)]">{t('contextWindow')}</span>
                              <input type="text" value={limitDraft.context} autoFocus
                                disabled={refreshingLimits}
                                aria-invalid={!!limitDraft.context.trim() && !parseModelLimitDraft(limitDraft)}
                                onChange={(e) => setLimitDraft((d) => ({ ...d, context: e.target.value }))}
                                onKeyDown={handleLimitKey}
                                placeholder="128k / 20万 / 200000"
                                className="h-8 w-full rounded-lg bg-[var(--bg-2)] px-2.5 text-xs leading-none outline-none ring-1 ring-[var(--border)] focus:ring-[var(--accent)]" />
                              <LimitInputHint raw={limitDraft.context} invalidLabel={t('limitInputInvalid')} />
                            </label>
                            {model.providerId !== FREE_PROVIDER_ID && <div className="flex min-w-0 flex-1 flex-col gap-1">
                              <span className="text-[11px] leading-4 text-[var(--text-secondary)]">{t('maxOutput')}</span>
                              <div
                                aria-readonly="true"
                                title={t('maxOutputFromApi')}
                                className="flex h-8 w-full items-center rounded-lg bg-[var(--bg-2)] px-2.5 text-xs leading-none tabular-nums text-[var(--text-secondary)] ring-1 ring-[var(--border)]"
                              >
                                {formatLimitTokens(model.autoMaxOutputTokens ?? model.maxOutputTokens)}
                              </div>
                            </div>}
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {CONTEXT_PRESETS.map((preset) => {
                              const active = parseLimitInput(limitDraft.context) === preset.value;
                              return (
                                <button type="button" key={preset.label}
                                  disabled={refreshingLimits}
                                  onClick={() => setLimitDraft((d) => ({ ...d, context: String(preset.value) }))}
                                  className={`inline-flex h-5 items-center rounded-md px-1.5 text-[10.5px] leading-none tabular-nums transition-colors ${
                                    active
                                      ? 'bg-[var(--accent)] text-[var(--on-solid)]'
                                      : 'bg-[var(--bg-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                  }`}>
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                          <div className="mt-2 flex items-center justify-end gap-1.5">
                            <button type="button" onClick={readLimitsFromApi} disabled={refreshingLimits}
                              aria-label={t('readFromApi')} title={t('readFromApi')}
                              className="model-selector-icon-btn mr-auto !h-7 !w-7 disabled:opacity-50">
                              <FiRefreshCw size={12} className={refreshingLimits ? 'animate-spin' : ''} />
                            </button>
                            <button type="button" onClick={resetLimits}
                              className="inline-flex h-7 items-center rounded-md px-2.5 text-[11px] leading-none text-[var(--text-secondary)] hover:bg-[var(--bg-2)] hover:text-[var(--text-primary)]">{t('reset')}</button>
                            <button type="button" onClick={saveLimits}
                              disabled={refreshingLimits || !parseModelLimitDraft(limitDraft)}
                              className="inline-flex h-7 items-center rounded-md bg-[var(--accent)] px-3 text-[11px] font-medium leading-none text-[var(--on-solid)] hover:bg-[var(--accent-hover)] disabled:opacity-40">{t('save')}</button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

            {grouped.length === 0 && sharedModels.length === 0 && (modelsLoading ? (
              <div className="space-y-2.5 px-3 py-4" aria-label={t('loadingModels')}>
                {[0, 1, 2].map((row) => <div key={row} className="h-4 animate-pulse rounded bg-[var(--bg-3)]" />)}
              </div>
            ) : (
              <div className="model-selector-empty px-4 py-9 text-center">
                <FiSearch size={20} className="mx-auto block text-[var(--text-muted)]" aria-hidden="true" />
                <p className="mt-2 text-[13px] font-medium leading-5 text-[var(--text-primary)]">{t('noModels')}</p>
                <div className="mt-3 flex items-center justify-center gap-1.5">
                  {trimmedSearch && (
                    <button type="button" onClick={() => { setSearch(''); setSelectedIndex(0); searchRef.current?.focus(); }}
                      className="inline-flex h-7 items-center rounded-lg bg-[var(--accent-soft)] px-3 text-xs font-medium leading-none text-[var(--accent)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)]">
                      {t('clearSearch')}
                    </button>
                  )}
                  <button type="button" onClick={() => { void fetchAllModels(); }} disabled={modelsLoading}
                    className={trimmedSearch
                      ? 'model-selector-icon-btn !h-7 !w-7'
                      : 'inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-3 text-xs font-medium leading-none text-[var(--accent)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)]'}
                    aria-label={t('refresh')} title={t('refresh')}>
                    <FiRefreshCw size={12} />
                    {!trimmedSearch && t('refresh')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default memo(ModelSelector);
