import { memo } from 'react';
import { FiExternalLink, FiUploadCloud, FiX } from 'react-icons/fi';
import { useGithubReleaseStore } from '../../stores/githubRelease.store';
import { useLanguageStore } from '../../stores/language.store';

const STAGE_KEYS: Record<string, string> = {
  prepare: 'releaseStagePrepare',
  check: 'releaseStageCheck',
  create: 'releaseStageCreate',
  upload: 'releaseStageUpload',
  verify: 'releaseStageVerify',
  publish: 'releaseStagePublish',
  done: 'releaseStageDone',
};

/** Inline progress card shown inside the AI conversation area — never a modal. */
export default memo(function GithubReleaseProgressCard({ conversationId }: { conversationId?: string | null }) {
  const progress = useGithubReleaseStore((s) => s.progress);
  const dismiss = useGithubReleaseStore((s) => s.dismissProgress);
  const { t } = useLanguageStore();

  if (!progress) return null;
  if (progress.conversationId && conversationId && progress.conversationId !== conversationId) return null;

  const percent = Math.min(100, Math.max(0, progress.percent));
  const barColor = progress.status === 'error'
    ? 'bg-[var(--error)]'
    : progress.status === 'done'
      ? 'bg-[var(--success)]'
      : 'bg-[var(--accent)]';
  const stageKey = STAGE_KEYS[progress.stage];
  const stageLabel = stageKey ? t(stageKey) : progress.stage;

  return (
    <div data-testid="github-release-progress" className="my-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-2)] px-4 py-3 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
          <FiUploadCloud size={15} className={'shrink-0 ' + (progress.status === 'running' ? 'animate-pulse text-[var(--accent)]' : '')} aria-hidden="true" />
          <span className="shrink-0">{t('releaseProgressTitle')}</span>
          <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">{progress.repo} · {progress.tag}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{Math.round(percent)}%</span>
          {progress.status !== 'running' && (
            <button type="button" onClick={dismiss} aria-label={t('dismiss')}
              className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-3)] hover:text-[var(--text-primary)]">
              <FiX size={14} />
            </button>
          )}
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={t('releaseProgressTitle')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-3)]"
      >
        <div className={`h-full rounded-full transition-all duration-300 ease-out ${barColor}`} style={{ width: `${percent}%` }} />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)]">
        <span className="font-medium text-[var(--text-secondary)]">{stageLabel}</span>
        {progress.fileCount !== undefined && (
          <span className="font-mono">{progress.doneFiles ?? 0}/{progress.fileCount} {t('releaseAttachments')}</span>
        )}
      </div>
      <p className="mt-1 break-words text-xs leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">
        {progress.fileName ? <span className="font-mono text-[var(--text-muted)]">{progress.fileName} · </span> : null}
        {progress.message}
      </p>
      {progress.url && progress.status === 'done' && (
        <a href={progress.url} target="_blank" rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline">
          <FiExternalLink size={12} aria-hidden="true" />
          {t('releaseOpen')}
        </a>
      )}
    </div>
  );
});
