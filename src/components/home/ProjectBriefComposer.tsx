import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { FiArrowUp, FiCheck, FiCopy, FiCornerDownLeft, FiFolder, FiLoader, FiMessageSquare } from 'react-icons/fi';
import { useLanguageStore, useModelStore, useWorkspaceStore } from '../../stores';
import { useProjectBriefStore } from '../../stores/projectBrief.store';

export default function ProjectBriefComposer() {
  const { t, locale } = useLanguageStore();
  const model = useModelStore((s) => s.getSelectedModel());
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const { idea, brief, prompt, generating, starting, projectContext, projectReadError, error, errorDetail, directory, generationProgress, setIdea, setPrompt, generate, start, cancel } = useProjectBriefStore();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const outputRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const compositionEndedAt = useRef(0);
  const busy = generating || starting;
  // Step 1 (describe) never needs a folder; step 3 reuses the open one.
  const willReuseFolder = !!rootPath;
  useEffect(() => { if (brief) outputRef.current?.focus(); }, [brief]);
  useEffect(() => { setCopied(false); setCopyFailed(false); }, [prompt]);

  const generateBrief = () => model && void generate(model.providerId, model.id, locale);
  const startProject = () => model && void start(model.providerId, model.id);
  const onEnter = (event: KeyboardEvent<HTMLTextAreaElement>, action: () => void) => {
    if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing ||
        event.keyCode === 229 || Date.now() - compositionEndedAt.current < 250) return;
    event.preventDefault();
    if (!busy) action();
  };
  const compositionProps = {
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: () => { composing.current = false; compositionEndedAt.current = Date.now(); },
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setCopyFailed(false); }
    catch { setCopyFailed(true); }
  };

  return (
    <section className="mb-5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-card)] p-4 min-w-0 shadow-2xs" aria-label={t(willReuseFolder ? 'briefTitleExisting' : 'briefTitle')}>
      <div className="flex flex-wrap items-center gap-2 mb-3 min-w-0">
        <FiMessageSquare size={15} className="text-[var(--accent)] shrink-0" />
        <h2 className="text-[16px] font-bold text-[var(--text-primary)] font-serif tracking-tight truncate">{t(willReuseFolder ? 'briefTitleExisting' : 'briefTitle')}</h2>
        <div className="ml-auto flex flex-wrap items-center gap-1.5 text-[10px] font-medium shrink-0" aria-hidden={!brief}>
          <Step label={t('briefStep1')} active={!brief} done={!!brief} />
          <span className="text-[var(--text-muted)]">→</span>
          <Step label={t('briefStep2')} active={!!brief && !starting} done={false} />
          <span className="text-[var(--text-muted)]">→</span>
          <Step label={t('briefStep3')} active={starting} done={false} />
        </div>
      </div>
      <div className="rounded-xl bg-[color-mix(in_srgb,var(--glass-surface)_80%,transparent)] border border-[var(--glass-border)] p-3 focus-within:ring-2 focus-within:ring-[color-mix(in_srgb,var(--accent)_30%,transparent)] focus-within:border-[color-mix(in_srgb,var(--accent)_60%,transparent)] transition-all">
        <textarea
          id="conecode-project-idea"
          aria-label={t('briefIdeaLabel')}
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          onKeyDown={(e) => onEnter(e, generateBrief)}
          {...compositionProps}
          disabled={busy}
          rows={2}
          placeholder={t(willReuseFolder ? 'briefPlaceholderExisting' : 'briefPlaceholder')}
          className="block w-full resize-y min-h-[56px] max-h-64 bg-transparent text-[15px] font-[450] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] disabled:opacity-60"
        />
        <div className="mt-2 flex items-center gap-2 flex-wrap">
          {generating ? (
            <button onClick={cancel} className="ml-auto px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-2)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors">{t('cancel')}</button>
          ) : (
            <button onClick={generateBrief} disabled={!idea.trim() || !model || busy}
              className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--accent)] text-on-solid text-xs font-medium hover:bg-[var(--accent-hover)] shadow-xs disabled:opacity-40 transition-all cursor-pointer">
              <FiArrowUp size={12} /> {t(brief ? 'briefRegenerate' : 'briefGenerate')}
            </button>
          )}
        </div>
      </div>

      {rootPath && (
        <div className="mt-2 flex items-start gap-1.5 text-[10px] text-[var(--text-muted)] min-w-0">
          <FiFolder size={11} className="mt-0.5 shrink-0" />
          <span className="break-words min-w-0">
            {projectReadError
              ? t('briefProjectReadFailed')
              : projectContext
                ? `${t('briefProjectContext')}: ${projectContext.name} · ${projectContext.fileCount} ${t('briefFiles')}${projectContext.stack.length > 0 ? ` · ${projectContext.stack.slice(0, 3).join(', ')}` : ''}${projectContext.truncated ? ` · ${t('briefProjectTruncated')}` : ''}`
                : generating
                  ? t('briefProjectReading')
                  : `${t('briefProjectWillRead')} · ${rootPath.split(/[\\/]/).filter(Boolean).pop() ?? rootPath}`}
          </span>
        </div>
      )}

      {generating && (
        <div role="status" className="mt-3 flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <FiLoader size={13} className="animate-spin text-[var(--accent)] shrink-0" />{t('briefThinking')}
        </div>
      )}
      {generationProgress && (generating || generationProgress.stage === 'done' || generationProgress.stage === 'error') && (
        <div className="mt-3 rounded-lg border border-[var(--glass-border)] bg-[color-mix(in_srgb,var(--glass-surface)_70%,transparent)] px-3 py-2" aria-label={t(`briefProgress${generationProgress.stage[0].toUpperCase()}${generationProgress.stage.slice(1)}`)}>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              {generating && <FiLoader size={11} className="animate-spin text-[var(--accent)] shrink-0" />}
              <span className="truncate">{t(`briefProgress${generationProgress.stage[0].toUpperCase()}${generationProgress.stage.slice(1)}`)}</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">{generationProgress.percent}%</span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={generationProgress.percent}
            aria-valuetext={`${generationProgress.percent}%`}
            className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-3)]"
          >
            <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${generationProgress.percent}%` }} />
          </div>
          <p className="m-0 mt-1.5 truncate text-[10px] text-[var(--text-muted)]">{generationProgress.detail}</p>
        </div>
      )}
      {brief && !generating && (
        <div className="mt-4 min-w-0">
          <div className="mb-2 flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-[var(--text-primary)] shrink-0">{t('briefOutputTitle')}</span>
            <span className="text-xs text-[var(--text-muted)] truncate min-w-0">{brief.title}</span>
          </div>
          <textarea
            ref={outputRef}
            aria-label={t('briefOutputTitle')}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => onEnter(e, startProject)}
            {...compositionProps}
            disabled={starting}
            rows={11}
            className="block w-full resize-y min-h-[180px] max-h-[480px] rounded-xl border border-[var(--glass-border)] bg-[color-mix(in_srgb,var(--glass-surface)_70%,transparent)] backdrop-blur-md p-3 text-sm leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] min-w-0">
            <FiFolder size={12} className="shrink-0" />
            <span className="break-all min-w-0">
              {directory || (willReuseFolder ? `${t('briefFolderReuse')} ${rootPath}` : t('briefFolderNew'))}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2 flex-wrap">
            <button onClick={copy} disabled={!prompt.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--bg-2)] text-xs text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-40 cursor-pointer transition-colors">
              {copied ? <FiCheck size={12} /> : <FiCopy size={12} />}{t(copied ? 'briefCopied' : 'briefCopy')}
            </button>
            <button onClick={startProject} disabled={!prompt.trim() || !model || busy}
              title={willReuseFolder ? t('briefStartInCurrent') : t('briefStartInNew')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent)] text-on-solid text-xs font-medium hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer transition-colors">
              {starting ? <FiLoader size={12} className="animate-spin" /> : <FiCornerDownLeft size={12} />}{t(starting ? 'briefStarting' : willReuseFolder ? 'briefStartInCurrent' : 'briefStartInNew')}
            </button>
          </div>
        </div>
      )}
      {(error || copyFailed) && (
        <div role="alert" className="mt-3">
          <p className="text-xs text-[var(--error)] break-words">{t(error || 'briefCopyFailed')}</p>
          {error && errorDetail && errorDetail !== t(error) && (
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)] break-all">{errorDetail}</p>
          )}
        </div>
      )}
    </section>
  );
}

function Step({ label, active, done }: { label: string; active: boolean; done: boolean }) {
  return (
    <span className={`px-1.5 py-0.5 rounded-md whitespace-nowrap ${
      done ? 'bg-[color-mix(in_srgb,var(--success)_15%,transparent)] text-[var(--success)]'
      : active ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
      : 'bg-[var(--bg-3)] text-[var(--text-muted)]'
    }`}>{label}</span>
  );
}
