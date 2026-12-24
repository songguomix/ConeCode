import { useId, useState } from 'react';
import { useLanguageStore } from '../../stores';
import { hasGithubCredentials, loadGithubToken, normalizeRepo, useMarketStore } from '../../stores/market.store';
import { useGithubReleaseStore } from '../../stores/githubRelease.store';
import GithubReleaseProgressCard from '../chat/GithubReleaseProgressCard';
import './plugin-layout.css';

export default function GithubReleaseView() {
  const { t } = useLanguageStore();
  const configuredRepo = useMarketStore((s) => s.repo);
  const presets = useMarketStore((s) => s.repos);
  const presetListId = useId();
  const busy = useGithubReleaseStore((s) => s.busy);
  const releaseProgress = useGithubReleaseStore((s) => s.progress);
  const publishRelease = useGithubReleaseStore((s) => s.publish);
  const [repo, setRepo] = useState('');
  const [tag, setTag] = useState('');
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [target, setTarget] = useState('main');
  const [files, setFiles] = useState<string[]>([]);
  const [draft, setDraft] = useState(false);
  const [prerelease, setPrerelease] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; url?: string } | null>(null);
  const inputClass = 'w-full min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg-2)] px-2.5 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--accent)_10%,transparent)]';
  const destination = normalizeRepo(repo || configuredRepo);
  const choose = async () => {
    try {
      const picked = await window.electronAPI.dialog.openFile();
      setFiles((previous) => [...new Set([...previous, ...picked])]);
    } catch { setResult({ ok: false, message: t('releaseSelectFailed') }); }
  };
  const publish = async () => {
    if (busy || !destination || !tag.trim()) return;
    setResult(null);
    try {
      const token = loadGithubToken();
      if (!token && !await hasGithubCredentials()) { setResult({ ok: false, message: t('releaseTokenRequired') }); return; }
      // Goes through the shared release store: progress bar in chat area + here, zero dialogs.
      const outcome = await publishRelease({ repo: destination, tag: tag.trim(), name, notes: body, target, files: [...files], draft, prerelease });
      setResult(outcome);
    } catch { setResult({ ok: false, message: t('releaseFailed') }); }
  };
  return (
    <section className="mt-3.5 border-t border-[var(--border)] pt-3">
      <h3 className="mb-2 text-sm font-semibold text-[var(--text-primary)]">GitHub Release</h3>
      <p className="mb-3 text-xs leading-relaxed text-[var(--text-secondary)]">{t('releaseHint')}</p>
      <fieldset disabled={busy} className="min-w-0 space-y-2 disabled:opacity-60">
        <label className="block text-xs">{t('pluginRepoLabel')}<input aria-label={t('pluginRepoLabel')} className={inputClass} list={presetListId} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={configuredRepo || 'owner/repo'} /></label>
        <datalist id={presetListId}>{presets.map((preset) => <option key={preset} value={preset} />)}</datalist>
        <label className="block text-xs">{t('releaseTag')}<input className={inputClass} value={tag} onChange={(e) => setTag(e.target.value)} placeholder="v2.4.8" /></label>
        <label className="block text-xs">{t('releaseName')}<input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={tag} /></label>
        <label className="block text-xs">{t('releaseTarget')}<input className={inputClass} value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        <label className="block text-xs">{t('releaseNotes')}<textarea className={`${inputClass} resize-y leading-relaxed`} rows={3} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        <button type="button" onClick={() => void choose()} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs cursor-pointer hover:bg-[var(--bg-3)] transition-colors">{t('releaseAttachments')}</button>
        {files.length > 0 && <ul className="max-h-40 overflow-y-auto space-y-1">
          {files.map((file) => <li key={file} className="flex items-center gap-2 text-xs"><span title={file} className="min-w-0 flex-1 truncate">{file.split(/[\\/]/).pop()}</span><button type="button" onClick={() => setFiles((previous) => previous.filter((f) => f !== file))} aria-label={`${t('dismiss')} ${file}`} className="cursor-pointer p-0.5 hover:text-[var(--error)] transition-colors">×</button></li>)}
        </ul>}
        <label className="flex items-center gap-2 text-xs cursor-pointer"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} className="cursor-pointer" />{t('releaseDraft')}</label>
        <label className="flex items-center gap-2 text-xs cursor-pointer"><input type="checkbox" checked={prerelease} onChange={(e) => setPrerelease(e.target.checked)} className="cursor-pointer" />{t('releasePrerelease')}</label>
        <button type="button" disabled={!destination || !tag.trim() || !target.trim() || !files.length || busy} onClick={() => void publish()} className="w-full rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-medium text-on-solid hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors">{busy ? t('releaseUploading') : t('releasePublish')}</button>
      </fieldset>
      {busy && <p role="status" className="mt-2 text-xs">{t('releaseUploading')}</p>}
      {(busy || releaseProgress) && <GithubReleaseProgressCard />}
      {result && !busy && <div role="status" className={`mt-2 break-words text-xs ${result.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}><p>{result.message}</p>{result.url && <a href={result.url} target="_blank" rel="noopener noreferrer" className="underline">{t('releaseOpen')}</a>}</div>}
    </section>
  );
}
