import { useState } from 'react';
import { FiFolder } from 'react-icons/fi';
import { rootLabel } from '../../core/workspace/roots';
import { useChatStore, useLanguageStore, useModelStore, useUIStore, useWorkspaceStore } from '../../stores';
import { ProjectDialog, useProjectPaths } from '../layout/ProjectDialog';

export default function ComposerProject({ draft }: { draft: string }) {
  const { t } = useLanguageStore();
  const projects = useProjectPaths();
  const names = useUIStore(s => s.projectNames);
  const work = useUIStore(s => s.viewMode === 'work');
  const root = useWorkspaceStore(s => s.rootPath);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const label = (path: string) => names[path] || rootLabel(path, projects);
  const active = work ? root : null;

  async function openProject(path: string) {
    if (busy || !path || path === active) return;
    setBusy(true);
    setError(false);
    try {
      const model = useModelStore.getState().getSelectedModel();
      const chat = useChatStore.getState();
      const remounts = !work && !chat.messages.length;
      const id = await chat.newConversation(model?.providerId || '', model?.id || '', path);
      if (useChatStore.getState().activeConversationId !== id || useWorkspaceStore.getState().rootPath !== path) throw new Error();
      if (remounts && draft) useUIStore.getState().setInputContent(draft);
    } catch (cause) {
      if (creating) throw cause;
      setError(true);
    }
    finally { setBusy(false); }
  }

  return (
    <>
      {error && <p role="alert" className="mb-1 text-xs text-[var(--error)]">{t('projectOperationFailed')}</p>}
      <div className="composer-project">
        <span className="flex items-center gap-1.5 shrink-0">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="3" y="4" width="18" height="13" rx="2" /><rect x="1.5" y="17" width="21" height="3.5" rx="1.5" />
          </svg>
          {t('projectComputer')}
        </span>
        <label className="relative flex items-center gap-1.5 min-w-0" title={active || t('projectSelect')}>
          <FiFolder size={15} className="shrink-0" />
          <span className="truncate">{active ? label(active) : t('projectSelect')}</span>
          <select aria-label={t('projectSelect')} disabled={busy} value={active || ''}
            className="absolute inset-0 w-full opacity-0 cursor-pointer"
            onChange={e => {
              const value = e.target.value;
              if (value === 'create') setCreating(true);
              else void openProject(value);
            }}>
            <option value="" disabled>{t('projectSelect')}</option>
            {projects.map(path => <option key={path} value={path}>{label(path)} · {path}</option>)}
            <option value="create">{t('projectCreate')}</option>
          </select>
        </label>
      </div>
      {creating && <ProjectDialog onClose={() => setCreating(false)} onCreated={(paths) => openProject(paths[0])} />}
    </>
  );
}
