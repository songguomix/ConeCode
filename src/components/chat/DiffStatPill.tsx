import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  FiAlertTriangle,
  FiCheck,
  FiChevronRight,
  FiCopy,
  FiEdit3,
  FiFilePlus,
  FiLayers,
  FiLoader,
  FiMove,
  FiRotateCcw,
  FiTerminal,
  FiTrash2,
  FiX,
} from 'react-icons/fi';
import { useCodeChangesStore, useLanguageStore } from '../../stores';
import { needsApproval, type CodeChange } from '../../stores/codeChanges.store';
import { buildDisplayDiff } from '../../core/editor/displayDiff';
import { bulkApprovableChanges } from '../../core/remote/approvalScope';
import { fileText, summarizeFileRevisions } from './fileChangePreview';
import DiffPreview from './DiffPreview';
import CheckpointRollbackDialog from './CheckpointRollbackDialog';
import { useConversationChanges } from './useConversationChanges';

interface FileGroup {
  path: string;
  revisions: CodeChange[]; // newest first
  added: number;
  removed: number;
  approximate: boolean;
  status: CodeChange['status'];
  executing: boolean;
  hasPending: boolean;
}

function isCommandLike(change: CodeChange): boolean {
  return change.kind === 'exec' || change.kind === 'computer';
}

function operationMeta(change: CodeChange) {
  switch (change.kind) {
    case 'delete': return { Icon: FiTrash2, tone: 'text-[var(--error)]' };
    case 'rename': return { Icon: FiMove, tone: 'text-[var(--accent)]' };
    case 'copy': return { Icon: FiCopy, tone: 'text-[var(--accent)]' };
    case 'create': return { Icon: FiFilePlus, tone: 'text-[var(--success)]' };
    case 'exec': case 'computer': return { Icon: FiTerminal, tone: 'text-[var(--warning)]' };
    default: return { Icon: FiEdit3, tone: 'text-[var(--success)]' };
  }
}

function StatusBadge({ status, executing }: { status: CodeChange['status']; executing?: boolean }) {
  const { t } = useLanguageStore();
  if (executing) {
    return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)]"><FiLoader size={11} className="animate-spin" />{t('executing')}</span>;
  }
  if (status === 'pending') {
    return <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--warning)]"><span className="pending-dot" />{t('pendingApproval')}</span>;
  }
  if (status === 'applied') {
    return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--success)]"><FiCheck size={11} />{t('applied')}</span>;
  }
  if (status === 'failed') {
    return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--error)]"><FiAlertTriangle size={11} />{t('changeFailed')}</span>;
  }
  return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]"><FiRotateCcw size={11} />{t('reverted')}</span>;
}

function FileDiffBody({ change }: { change: CodeChange }) {
  const { t } = useLanguageStore();
  const diff = useMemo(() => {
    const text = fileText(change);
    return text ? buildDisplayDiff(...text) : null;
  }, [change]);
  const pathKey = change.filePath;

  if (change.kind === 'rename') {
    return (
      <div className="space-y-1.5 px-4 py-3 font-mono text-xs [overflow-wrap:anywhere]">
        <p className="text-[var(--text-muted)]">{t('from')} <span className="text-[var(--text-primary)]">{change.filePath}</span></p>
        <p className="text-[var(--text-muted)]">{t('to')} <span className="text-[var(--success)]">{change.newCode.replace('Rename to: ', '')}</span></p>
      </div>
    );
  }
  if (change.kind === 'copy') {
    return (
      <div className="space-y-1.5 px-4 py-3 font-mono text-xs [overflow-wrap:anywhere]">
        <p className="text-[var(--text-muted)]">{t('source')} <span className="text-[var(--text-primary)]">{change.filePath}</span></p>
        <p className="text-[var(--text-muted)]">{t('destination')} <span className="text-[var(--success)]">{change.newCode.replace('Copy to: ', '')}</span></p>
      </div>
    );
  }
  return diff && diff.lines.length > 0 ? (
    <DiffPreview lines={diff.lines} approximate={diff.approximate} label={`${t('gitDiff')}: ${pathKey}`} className="min-h-0 flex-1" />
  ) : (
    <p className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">{t('noChanges')}</p>
  );
}

export default function DiffStatPill() {
  const changes = useConversationChanges();
  const { t } = useLanguageStore();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'files' | 'commands'>('files');
  const [filePath, setFilePath] = useState<string | null>(null);
  const [commandId, setCommandId] = useState<string | null>(null);
  const [changeId, setChangeId] = useState<string | null>(null);
  const [confirmUndoId, setConfirmUndoId] = useState<string | null>(null);
  const [checkpointMessageId, setCheckpointMessageId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const seenPendingRef = useRef<Set<string>>(new Set());

  const { files, commands, approvableFiles, pendingCount, executingAny } = useMemo(() => {
    const surviving = changes.filter((change) => change.status !== 'reverted');
    const fileChanges = surviving.filter((change) => !isCommandLike(change));
    const commandChanges = surviving.filter(isCommandLike).sort((a, b) => b.createdAt - a.createdAt);
    const grouped = new Map<string, CodeChange[]>();
    for (const change of fileChanges) {
      const list = grouped.get(change.filePath);
      if (list) list.push(change);
      else grouped.set(change.filePath, [change]);
    }
    const groups: FileGroup[] = [...grouped].map(([path, revisions]) => {
      const newestFirst = [...revisions].sort((a, b) => b.createdAt - a.createdAt);
      const totals = summarizeFileRevisions(newestFirst);
      return {
        path,
        revisions: newestFirst,
        ...totals,
        status: newestFirst[0].status,
        executing: newestFirst.some((item) => item.executing),
        hasPending: newestFirst.some((item) => needsApproval(item)),
      };
    }).sort((a, b) => b.revisions[0].createdAt - a.revisions[0].createdAt);

    const approvableFiles = bulkApprovableChanges(changes).filter((change) => !isCommandLike(change));
    const pendingCount = changes.filter((change) => needsApproval(change)).length;
    const executingAny = surviving.some((change) => change.executing);
    return {
      files: groups,
      commands: commandChanges,
      approvableFiles,
      pendingCount,
      executingAny,
    };
  }, [changes]);

  const totalAdded = useMemo(() => files.reduce((sum, file) => sum + file.added, 0), [files]);
  const totalRemoved = useMemo(() => files.reduce((sum, file) => sum + file.removed, 0), [files]);
  const approximate = files.some((file) => file.approximate);

  // A newly arrived approval opens the island once so it is never stranded off-screen.
  useEffect(() => {
    const fresh = changes.filter((change) => needsApproval(change) && !seenPendingRef.current.has(change.id));
    for (const change of changes) if (needsApproval(change)) seenPendingRef.current.add(change.id);
    if (!fresh.length) return;
    const fileFresh = fresh.find((change) => !isCommandLike(change));
    const commandFresh = fresh.find(isCommandLike);
    if (fileFresh) {
      setTab('files');
      setFilePath(fileFresh.filePath);
      setChangeId(fileFresh.id);
    } else if (commandFresh) {
      setTab('commands');
      setCommandId(commandFresh.id);
    }
    setConfirmUndoId(null);
    setOpen(true);
  }, [changes]);

  // Close popover on outside pointerdown or Escape (never while a modal is active).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (checkpointMessageId) return;
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !checkpointMessageId) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, checkpointMessageId]);

  useEffect(() => {
    if (open && files.length === 0 && commands.length === 0) setOpen(false);
  }, [open, files.length, commands.length]);

  if (files.length === 0 && commands.length === 0) return null;

  const activeTab = tab === 'files' && files.length === 0 && commands.length > 0 ? 'commands' : tab;
  const selectedGroup = (filePath ? files.find((file) => file.path === filePath) : undefined) ?? files[0];
  const selectedChange = selectedGroup?.revisions.find((item) => item.id === changeId) ?? selectedGroup?.revisions[0];
  const selectedCommand = commands.find((item) => item.id === commandId) ?? commands[0];
  const activeItem = activeTab === 'files' ? selectedChange : selectedCommand;

  const runAction = async (id: string, action: 'apply' | 'revert') => {
    setBusyIds((previous) => new Set(previous).add(id));
    setActionError(null);
    try {
      const store = useCodeChangesStore.getState();
      if (action === 'apply') {
        const result = await store.applyChange(id);
        if (!result.success) setActionError(result.result || t('revertFailed'));
        else setConfirmUndoId(null);
      } else {
        const result = await store.revertChange(id);
        if (!result.success) setActionError(result.error || t('revertFailed'));
        else setConfirmUndoId(null);
      }
    } finally {
      setBusyIds((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  };

  const runApplyAll = async () => {
    if (batchBusy || approvableFiles.length === 0) return;
    setBatchBusy(true);
    setActionError(null);
    try {
      const store = useCodeChangesStore.getState();
      for (const item of approvableFiles) {
        const current = store.changes.find((change) => change.id === item.id);
        if (!current || !needsApproval(current)) continue;
        const result = await store.applyChange(current.id);
        if (!result.success) setActionError(result.result || t('revertFailed'));
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const toggleDrawer = (next?: boolean) => {
    setConfirmUndoId(null);
    setOpen((value) => (next === undefined ? !value : next));
  };

  return (
    <div className="relative z-20 mx-auto mb-2 w-full max-w-[770px] shrink-0 px-4">
      <div ref={rootRef} className="relative">
        <div id={panelId} className="chat-collapse absolute bottom-full left-0 right-0 z-30" data-open={open} aria-hidden={!open}>
          <div className="min-h-0 overflow-hidden">
            <div className="px-1 pb-2 pt-1">
              <div className="changes-island-panel flex h-[min(430px,54dvh)] min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg-2)] text-[var(--text-primary)]">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
                  <div className="flex items-center gap-1 rounded-full bg-[var(--bg-1)] p-0.5" role="tablist" aria-label={t('changedFiles')}>
                    <button type="button" role="tab" aria-selected={activeTab === 'files'}
                      onClick={() => { setTab('files'); setConfirmUndoId(null); }}
                      className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${activeTab === 'files' ? 'bg-[var(--bg-2)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}>
                      {t('changedFiles')} <span className="ml-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">{files.length}</span>
                    </button>
                    {commands.length > 0 && (
                      <button type="button" role="tab" aria-selected={activeTab === 'commands'}
                        onClick={() => { setTab('commands'); setConfirmUndoId(null); }}
                        className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${activeTab === 'commands' ? 'bg-[var(--bg-2)] text-[var(--text-primary)] shadow-xs' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}>
                        {t('commandExecution')} <span className="ml-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">{commands.length}</span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {approvableFiles.length > 1 && activeTab === 'files' && (
                      <button type="button" onClick={() => void runApplyAll()} disabled={batchBusy}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50">
                        {batchBusy ? <FiLoader size={11} className="animate-spin" /> : <FiCheck size={12} />}
                        {t('applyAll')}
                      </button>
                    )}
                    <button type="button" onClick={() => toggleDrawer(false)} aria-label={t('close')}
                      className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-3)] hover:text-[var(--text-primary)]">
                      <FiX size={14} />
                    </button>
                  </div>
                </div>

                <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
                  <ul className="max-h-28 shrink-0 space-y-0.5 overflow-y-auto border-b border-[var(--border)] bg-[color-mix(in_srgb,var(--bg-1)_35%,transparent)] p-1.5 sm:max-h-none sm:w-56 sm:border-b-0 sm:border-r">
                    {activeTab === 'files' ? files.map((group) => {
                      const { Icon, tone } = operationMeta(group.revisions[0]);
                      const active = selectedGroup?.path === group.path;
                      return (
                        <li key={group.path} className="list-none">
                          <button type="button" title={group.path} aria-current={active ? 'true' : undefined}
                            onClick={() => { setFilePath(group.path); setChangeId(null); setConfirmUndoId(null); setActionError(null); }}
                            className={`w-full cursor-pointer rounded-lg px-2 py-1.5 text-left transition-colors ${active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-3)]/70'}`}>
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Icon size={12} className={`shrink-0 ${tone}`} />
                              <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">{group.path.split(/[/\\]/).pop()}</span>
                              {group.executing ? <FiLoader size={11} className="shrink-0 animate-spin text-[var(--accent)]" />
                                : group.hasPending ? <span className="pending-dot shrink-0" />
                                  : group.status === 'applied' ? <FiCheck size={11} className="shrink-0 text-[var(--success)]" /> : null}
                            </span>
                            <span className="mt-0.5 flex items-center justify-between gap-2 pl-4 text-[10px] text-[var(--text-muted)]">
                              <span className="truncate">{group.path.split(/[/\\]/).slice(-2, -1)[0] || group.path}</span>
                              {(group.added > 0 || group.removed > 0) && (
                                <span className="shrink-0 tabular-nums">
                                  {group.added > 0 && <span className="text-[var(--success)]">+{group.added}</span>}
                                  {group.added > 0 && group.removed > 0 && ' '}
                                  {group.removed > 0 && <span className="text-[var(--error)]">−{group.removed}</span>}
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    }) : commands.map((command) => {
                      const active = selectedCommand?.id === command.id;
                      return (
                        <li key={command.id} className="list-none">
                          <button type="button" title={command.newCode} aria-current={active ? 'true' : undefined}
                            onClick={() => { setCommandId(command.id); setConfirmUndoId(null); setActionError(null); }}
                            className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors ${active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-3)]/70'}`}>
                            <FiTerminal size={12} className="shrink-0 text-[var(--text-muted)]" />
                            <code className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">{command.newCode}</code>
                            {command.executing ? <FiLoader size={11} className="shrink-0 animate-spin text-[var(--accent)]" />
                              : command.status === 'pending' ? <span className="pending-dot shrink-0" /> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {activeItem ? (
                      <>
                        <div className="shrink-0 border-b border-[var(--border)] px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            {activeTab === 'files' ? (
                              <p className="min-w-0 truncate font-mono text-xs font-medium text-[var(--text-primary)]" title={activeItem.filePath}>{activeItem.filePath}</p>
                            ) : (
                              <code className="min-w-0 truncate font-mono text-xs font-medium text-[var(--text-primary)]" title={activeItem.newCode}>$ {activeItem.newCode}</code>
                            )}
                            <div className="shrink-0"><StatusBadge status={activeItem.status} executing={activeItem.executing} /></div>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {activeTab === 'files' && selectedGroup && selectedGroup.revisions.length > 1 && (
                                <select aria-label={t('aboutVersion')} value={activeItem.id}
                                  onChange={(event) => { setChangeId(event.target.value); setConfirmUndoId(null); }}
                                  className="max-w-[220px] rounded-md border border-[var(--border)] bg-[var(--bg-2)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                                  {selectedGroup.revisions.map((revision, index) => (
                                    <option key={revision.id} value={revision.id}>{selectedGroup.revisions.length - index} · {new Date(revision.createdAt).toLocaleTimeString()}</option>
                                  ))}
                                </select>
                              )}
                              {activeItem.description && activeTab === 'files' && (
                                <span className="truncate text-[11px] text-[var(--text-muted)]">{activeItem.description}</span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {needsApproval(activeItem) && !activeItem.executing ? (
                                <>
                                  <button type="button" disabled={busyIds.has(activeItem.id)} onClick={() => void runAction(activeItem.id, 'revert')}
                                    className="cursor-pointer rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-3)] disabled:opacity-50">
                                    {t('reject')}
                                  </button>
                                  <button type="button" disabled={busyIds.has(activeItem.id)} onClick={() => void runAction(activeItem.id, 'apply')}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-on-solid transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50">
                                    {busyIds.has(activeItem.id) ? <FiLoader size={11} className="animate-spin" /> : <FiCheck size={11} />}
                                    {activeItem.kind === 'exec' ? t('execute') : t('apply')}
                                  </button>
                                </>
                              ) : activeItem.status === 'applied' && !activeItem.executing ? (
                                <>
                                  {!isCommandLike(activeItem) && (
                                    <button type="button" onClick={() => setConfirmUndoId((current) => current === activeItem.id ? null : activeItem.id)}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-3)]">
                                      <FiRotateCcw size={11} />{t('undoChange')}
                                    </button>
                                  )}
                                  {activeItem.messageId && (
                                    <button type="button" onClick={() => setCheckpointMessageId(activeItem.messageId!)}
                                      className="cursor-pointer rounded-lg px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-3)] hover:text-[var(--text-primary)]">
                                      {t('rollbackConversation')}
                                    </button>
                                  )}
                                </>
                              ) : null}
                            </div>
                          </div>
                          {activeItem.status === 'pending' && activeItem.kind === 'exec' && (
                            <p className="mt-1.5 text-[11px] leading-snug text-[var(--warning)]">{t('commandApprovalHint')}</p>
                          )}
                        </div>

                        {confirmUndoId === activeItem.id && (
                          <div className="process-block shrink-0 space-y-1.5 border-b border-[var(--border)] bg-[var(--bg-1)] px-3 py-2">
                            <p className="text-xs font-medium text-[var(--text-primary)]">{t('undoChangeConfirmTitle')}</p>
                            <p className="text-[11px] text-[var(--text-muted)]">{t('undoChangeKeepsChat')}</p>
                            <div className="flex items-center gap-1.5 pt-0.5">
                              <button type="button" disabled={busyIds.has(activeItem.id)} onClick={() => void runAction(activeItem.id, 'revert')}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--bg-3)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-4)] disabled:opacity-50">
                                <FiRotateCcw size={11} />{t('undoChange')}
                              </button>
                              <button type="button" disabled={busyIds.has(activeItem.id)} onClick={() => setConfirmUndoId(null)}
                                className="cursor-pointer rounded-lg px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-3)] disabled:opacity-50">
                                {t('cancel')}
                              </button>
                            </div>
                          </div>
                        )}

                        {actionError && (
                          <p role="alert" className="process-block shrink-0 whitespace-pre-wrap break-words border-b border-[var(--error)]/20 bg-[var(--error-bg)] px-3 py-1.5 text-[11px] text-[var(--error)]">{actionError}</p>
                        )}

                        {activeTab === 'files' ? (
                          <FileDiffBody change={activeItem} />
                        ) : (
                          <div className="min-h-0 flex-1 overflow-y-auto p-3">
                            <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border)] bg-[var(--bg-1)]/70 p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]">$ {activeItem.newCode}</pre>
                            {activeItem.description && <p className="mt-2 text-xs text-[var(--text-muted)]">{activeItem.description}</p>}
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="p-4 text-xs text-[var(--text-muted)]">{t('noChanges')}</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-center">
          <div className="changes-island glass-dock flex max-w-full items-center rounded-full">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => toggleDrawer()}
              className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-l-full py-1.5 pl-3.5 pr-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                {executingAny ? <FiLoader size={11} className="animate-spin" /> : <FiLayers size={11} />}
              </span>
              <span className="truncate">
                {files.length > 0 ? `${files.length} ${t('filesChanged')}` : `${commands.length} ${t('commandExecution')}`}
              </span>
              {(totalAdded > 0 || totalRemoved > 0) && (
                <span key={`${totalAdded}:${totalRemoved}`} className="anim-stat-bump flex shrink-0 gap-1.5 tabular-nums" title={approximate ? t('diffApproximateCounts') : undefined}>
                  {approximate && '≈'}
                  {totalAdded > 0 && <span className="font-semibold text-[var(--success)]">+{totalAdded}</span>}
                  {totalRemoved > 0 && <span className="font-semibold text-[var(--error)]">−{totalRemoved}</span>}
                </span>
              )}
              {pendingCount > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--warning)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                  <span className="pending-dot" />{pendingCount} {t('pending')}
                </span>
              )}
              <FiChevronRight size={13} aria-hidden="true" className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
            </button>
            {approvableFiles.length > 0 && (
              <button
                type="button"
                onClick={() => void runApplyAll()}
                disabled={batchBusy}
                title={t('applyAll')}
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-r-full border-l border-[color-mix(in_srgb,var(--border)_75%,transparent)] py-1.5 pl-2.5 pr-3 text-xs font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-50"
              >
                {batchBusy ? <FiLoader size={11} className="animate-spin" /> : <FiCheck size={12} />}
                <span>{t('applyAll')}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {checkpointMessageId && (
        <CheckpointRollbackDialog messageId={checkpointMessageId} onDismiss={() => setCheckpointMessageId(null)} />
      )}
    </div>
  );
}
