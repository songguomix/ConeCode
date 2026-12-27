import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FiCheck, FiCornerDownLeft, FiFileText, FiLoader, FiX } from 'react-icons/fi';
import { FaReact } from 'react-icons/fa';
import { useChatStore, useLanguageStore } from '../../stores';
import { checkpointScope, useCodeChangesStore } from '../../stores/codeChanges.store';
import { checkpointFiles } from './fileChangePreview';

const basename = (path: string) => path.split(/[/\\]/).pop() || path;

function FileIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (ext === 'tsx' || ext === 'jsx') return <FaReact size={15} />;
  if (ext === 'ts' || ext === 'js') return <span className="font-mono text-[10px] font-bold">{ext.toUpperCase()}</span>;
  return <FiFileText size={14} />;
}

export default function CheckpointRollbackDialog({ messageId, onDismiss }: { messageId: string; onDismiss: () => void }) {
  const { t } = useLanguageStore();
  const messages = useChatStore((s) => s.messages);
  const changes = useCodeChangesStore((s) => s.changes);
  const scope = useMemo(() => checkpointScope(messages, messageId, changes), [messages, messageId, changes]);
  const files = useMemo(() => checkpointFiles(scope.files), [scope]);
  const executing = scope.pending.some((change) => change.executing);
  const [revertFiles, setRevertFiles] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef(false);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('h2')?.focus();
    return () => element.close();
  }, []);

  async function confirm() {
    if (active.current || !scope.first || executing) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await useCodeChangesStore.getState().revertToMessage(messageId, { revertFiles });
      if (result.success) onDismiss();
      else setError(result.error || t('revertFailed'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('revertFailed'));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { path } of files) {
    const name = basename(path);
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId} aria-busy={busy}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.repeat && !event.nativeEvent.isComposing && !(event.target instanceof Element && event.target.closest('button'))) {
          event.preventDefault();
          void confirm();
        }
      }}
      onCancel={(event) => { event.preventDefault(); if (!active.current) onDismiss(); }}
      className="m-auto w-[min(520px,calc(100vw-2rem))] overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--bg-2)] text-[var(--text-primary)] shadow-2xl backdrop:bg-[var(--scrim)]">
      <form className="flex max-h-[85dvh] flex-col" onSubmit={(event) => { event.preventDefault(); void confirm(); }}>
        <header className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-4">
          <h2 tabIndex={-1} id={titleId} className="text-lg font-semibold tracking-tight outline-none">{t('checkpointRollbackTitle')}</h2>
          <button type="button" onClick={onDismiss} disabled={busy} aria-label={t('close')}
            className="cursor-pointer rounded-full p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-3)]">
            <FiX size={16} />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto px-5 pb-1 text-sm">
          <p id={descriptionId} className="leading-relaxed text-[var(--text-secondary)]">
            {scope.first ? t('checkpointRollbackChat').replace('{count}', String(scope.messageCount)) : t('checkpointUnavailable')}
          </p>
          {files.length > 0 && (
            <div className="mt-5">
              <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                <span className="relative inline-flex">
                  <input type="checkbox" checked={revertFiles} disabled={busy} onChange={(event) => setRevertFiles(event.target.checked)}
                  className="peer h-4 w-4 cursor-pointer appearance-none rounded border border-[var(--text-muted)] checked:border-[var(--composer-button)] checked:bg-[var(--composer-button)] forced-colors:appearance-auto" />
                  <FiCheck aria-hidden="true" size={12} strokeWidth={3} className="pointer-events-none absolute left-0.5 top-0.5 hidden text-[var(--on-confirm)] peer-checked:block forced-colors:invisible" />
                </span>
                {t('checkpointRevertFiles')}
              </label>
              <ul className={`mt-2 space-y-1.5 ${revertFiles ? '' : 'opacity-50'}`}>
                {files.map(({ path, renamedFrom, hasCounts, added, removed, approximate }) => (
                  <li key={path} className="flex min-w-0 items-center gap-2 py-0.5" title={renamedFrom ? `${renamedFrom} → ${path}` : path}>
                    <span aria-hidden="true" className="flex w-4 shrink-0 justify-center text-[var(--accent)]"><FileIcon name={path} /></span>
                    <span className="min-w-0 truncate">
                      {renamedFrom && `${basename(renamedFrom)} → `}{duplicates.has(basename(path)) ? path : basename(path)}
                    </span>
                    {hasCounts && (
                      <span className="inline-flex shrink-0 gap-1 text-xs font-medium tabular-nums" title={approximate ? t('diffApproximateCounts') : undefined}>
                        {approximate && '≈'}<span className="text-[var(--success)]">+{added}</span><span className="text-[var(--error)]">−{removed}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {executing && <p className="mt-3 text-xs text-[var(--text-secondary)]">{t('checkpointWaitForCommand')}</p>}
          {!executing && scope.pending.length > 0 && <p className="mt-3 text-xs text-[var(--text-secondary)]">{t('checkpointPending').replace('{count}', String(scope.pending.length))}</p>}
          {scope.retainedEffects > 0 && <p className="mt-3 text-xs text-[var(--warning)]">{t('checkpointExternalEffects')}</p>}
          {error && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-xs text-[var(--error)]">{error}</p>}
        </div>
        <footer className="flex shrink-0 justify-end gap-2 px-5 pb-4 pt-5">
          <button type="button" onClick={onDismiss} disabled={busy}
            className="rounded-full bg-[var(--composer-button)] px-4 py-2 text-sm font-medium text-[var(--composer-bg)] hover:bg-[color-mix(in_srgb,var(--composer-button)_88%,black)] disabled:opacity-50">{t('cancel')}</button>
          <button type="submit" disabled={busy || !scope.first || executing}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--composer-button)] px-4 py-2 text-sm font-semibold text-[var(--composer-bg)] hover:bg-[color-mix(in_srgb,var(--composer-button)_88%,black)] disabled:opacity-50">
            {t('confirmCheckpointRollback')}{busy ? <FiLoader aria-hidden="true" size={14} className="animate-spin" /> : <FiCornerDownLeft aria-hidden="true" size={14} />}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
