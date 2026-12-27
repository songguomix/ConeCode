import { useEffect, useMemo, useRef, useState } from 'react';
import { FiAlertCircle, FiChevronDown, FiFolder, FiFolderPlus, FiX } from 'react-icons/fi';
import { folderDisplayName, isWorkConversation } from '../../core/workspace/conversations';
import { useChatStore, useLanguageStore, useUIStore, useWorkspaceStore } from '../../stores';

export function useProjectPaths() {
  const paths = useUIStore(s => s.workProjectPaths);
  const chats = useChatStore(s => s.conversations);
  const root = useWorkspaceStore(s => s.rootPath);
  const extras = useWorkspaceStore(s => s.extraRoots);
  // Extra roots are part of the currently mounted multi-root workspace. They
  // are shown under the primary project and must not be offered as standalone
  // projects here, otherwise picking one remounts it as a new primary folder.
  const extraPaths = useMemo(() => new Set(extras.map(r => r.path)), [extras]);
  return useMemo(() => [...new Set([
    ...paths, root,
    ...chats.filter(c => !c.archivedAt && !c.backgroundTask && isWorkConversation(c)).map(c => c.rootPath),
  ].filter((p): p is string => !!p && !extraPaths.has(p)))], [paths, root, chats, extraPaths]);
}

interface Props {
  multiple?: boolean;
  onClose: () => void;
  onCreated: (paths: string[]) => void | Promise<void>;
}

export function ProjectDialog({ onClose, onCreated, multiple = false }: Props) {
  const { t } = useLanguageStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [workspaceName, setWorkspaceName] = useState('');
  const [invalid, setInvalid] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const paths = useProjectPaths();
  const names = useUIStore(s => s.projectNames);
  const available = paths.filter(p => !selected.includes(p));
  const count = selected.length;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    browseButton.current?.focus();
    return () => el.close();
  }, []);

  // Native pickers disable the trigger, and single selection replaces it entirely.
  useEffect(() => {
    const el = dialog.current;
    if (!el?.open || busy) return;
    const invalidButton = el.querySelector<HTMLButtonElement>('[data-invalid] button');
    if (invalidButton) invalidButton.focus();
    else if (!el.contains(document.activeElement)) {
      (browseButton.current ?? el.querySelector('input'))?.focus();
    }
  }, [busy, selected, invalid]);

  function defaultName(path: string) {
    if (!path) return '';
    return names[path] || folderDisplayName(path.replace(/\\/g, '/').replace(/\/+$/, '')) || path;
  }

  function choose(next: string[]) {
    if (!next.length) return;
    if (multiple && !workspaceName.trim() && names[next[0]]) setWorkspaceName(names[next[0]]);
    if (!count && drafts['']?.trim()) {
      setDrafts(({ '': initial, ...rest }) => ({ ...rest, [next[0]]: initial }));
    }
    setError('');
    setSelected(multiple ? [...new Set([...selected, ...next])] : [next[0]]);
  }

  function remove(path: string) {
    setSelected(selected.filter(p => p !== path));
    setInvalid(invalid.filter(p => p !== path));
    setError('');
  }

  async function browse() {
    setBusy(true);
    try {
      const picker = window.electronAPI.dialog;
      if (multiple && picker.openFolders) choose(await picker.openFolders());
      else {
        const path = await picker.openFolder();
        if (path) choose([path]);
      }
    } catch { setError(t('projectOperationFailed')); }
    finally { setBusy(false); }
  }

  async function submit() {
    if (busy || !count) return;
    setError('');
    setBusy(true);
    try {
      const valid = await Promise.all(selected.map(async path => (await window.electronAPI.fs.stat(path))?.isDirectory));
      const missing = selected.filter((_, index) => !valid[index]);
      setInvalid(missing);
      if (missing.length) return;
      // One workspace with all selected roots — never one project per folder.
      await onCreated(selected);
      if (multiple) {
        useUIStore.getState().saveProjects({
          [selected[0]]: workspaceName.trim() || selected.map(path => defaultName(path)).join(' + '),
        });
      } else {
        useUIStore.getState().saveProjects(Object.fromEntries(selected.map(path => [
          path, drafts[path]?.trim() || defaultName(path),
        ])));
      }
      onClose();
    } catch { setError(t('projectOperationFailed')); }
    finally { setBusy(false); }
  }

  const message = error || (invalid.length ? t('projectUnavailable') : '');
  return (
    <dialog ref={dialog} aria-labelledby="project-title" className="project-dialog"
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <form aria-busy={busy} onSubmit={e => { e.preventDefault(); void submit(); }}>
        <header className="flex items-center justify-between">
          <h2 id="project-title" className="text-lg font-semibold">{t('projectCreate')}</h2>
          <button type="button" disabled={busy} aria-label={t('close')} onClick={onClose} className="project-icon -mr-1.5"><FiX size={17} /></button>
        </header>
        {multiple && <p className="text-[var(--text-muted)]">{t('projectMultiHint')}</p>}
        <div className="project-body">
          <div className="project-folders">
            <ul aria-label={t('projectSource')}>
              {multiple && (
                <li>
                  <FiFolder size={18} />
                  <label className="min-w-0 flex-1">
                    <input disabled={busy} maxLength={100} aria-label={t('projectDisplayName')}
                      value={workspaceName} placeholder={selected.map(defaultName).join(' + ') || t('projectDisplayName')}
                      onChange={e => setWorkspaceName(e.target.value)} />
                    {count > 0 && <span className="block truncate">{t('projectCount').replace('{count}', String(count))}</span>}
                  </label>
                </li>
              )}
              {(count ? selected : (multiple ? [] : [''])).map(path => {
                const missing = invalid.includes(path);
                return (
                  <li key={path} data-invalid={missing || undefined}>
                    {missing ? <FiAlertCircle size={18} /> : <FiFolder size={18} />}
                    {multiple ? (
                      <div className="min-w-0 flex-1">
                        <p className="truncate px-[5px] text-sm font-medium">{defaultName(path)}</p>
                        <span className="block truncate" title={path}>{path}</span>
                      </div>
                    ) : (
                      <label className="min-w-0 flex-1">
                        <input disabled={busy} maxLength={100} aria-label={`${t('projectDisplayName')} ${path}`.trim()}
                          value={drafts[path] ?? defaultName(path)} placeholder={defaultName(path) || t('projectDisplayName')}
                          onChange={e => setDrafts({ ...drafts, [path]: e.target.value })} />
                        {path && <span className="block truncate" title={path}>{path}</span>}
                      </label>
                    )}
                    {path && <button type="button" className="project-icon" disabled={busy} title={t('projectRemove')}
                      aria-label={`${t('projectRemove')} ${path}`} onClick={() => remove(path)}><FiX size={15} /></button>}
                  </li>
                );
              })}
            </ul>
            {(multiple || !count) && <div className="project-actions">
              <button type="button" ref={browseButton} disabled={busy} onClick={browse} title={t('projectLocalSource')}>
                <FiFolderPlus size={16} />{t('addFolder')}
              </button>
              {!!available.length && <label className="relative">
                {t('projectExisting')}<FiChevronDown size={14} className="shrink-0" aria-hidden="true" />
                <select disabled={busy} aria-label={t('projectExisting')} className="absolute inset-0 w-full opacity-0 cursor-pointer"
                  value="" onChange={e => choose([e.target.value])}>
                  <option disabled value="">{t('projectPickExisting')}</option>
                  {available.map(p => <option key={p} value={p}>{defaultName(p)} · {p}</option>)}
                </select>
              </label>}
            </div>}
          </div>
          {message && <p role="alert" className="mt-2 text-xs text-[var(--error)]">{message}</p>}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2">
          {multiple && <span role="status" className="mr-auto text-xs tabular-nums text-[var(--text-muted)]">
            {count > 0 && t('projectCount').replace('{count}', String(count))}
          </span>}
          <button type="button" disabled={busy} onClick={onClose}>{t('cancel')}</button>
          <button type="submit" disabled={busy || !count} className="project-submit">{t('create')}</button>
        </footer>
      </form>
    </dialog>
  );
}
