import { useEffect, useState, type ReactNode } from 'react';
import {
  FiAlertTriangle,
  FiCheck,
  FiChevronRight,
  FiEdit3,
  FiFileText,
  FiGlobe,
  FiImage,
  FiLoader,
  FiTerminal,
  FiTool,
} from 'react-icons/fi';
import { useLanguageStore } from '../../stores/language.store';
import MessageContent from './MessageContent';
import type { ActivityKind, WorkProcess, WorkProcessStep } from './workProcess';

const KIND_ICONS: Record<ActivityKind, ReactNode> = {
  Read: <FiFileText size={12} aria-hidden="true" />,
  Edit: <FiEdit3 size={12} aria-hidden="true" />,
  Command: <FiTerminal size={12} aria-hidden="true" />,
  Web: <FiGlobe size={12} aria-hidden="true" />,
  Image: <FiImage size={12} aria-hidden="true" />,
  Tool: <FiTool size={12} aria-hidden="true" />,
};

function StepRow({ step, index, open, onToggleOutput }: {
  step: WorkProcessStep;
  index: number;
  open: boolean;
  onToggleOutput: () => void;
}) {
  const { t } = useLanguageStore();
  const hasOutput = !!step.output?.trim();
  return (
    <li className="process-step" style={{ animationDelay: `${Math.min(index * 24, 168)}ms` }}>
      <button
        type="button"
        disabled={!hasOutput}
        onClick={onToggleOutput}
        aria-expanded={hasOutput ? open : undefined}
        title={step.title || step.detail}
        className={`flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
          hasOutput ? 'cursor-pointer hover:bg-[var(--bg-3)]/70' : 'cursor-default'
        }`}
      >
        <span className="shrink-0 text-[var(--text-muted)]">{KIND_ICONS[step.kind]}</span>
        <span className="shrink-0 text-xs font-medium text-[var(--text-secondary)]">{t(step.verbKey)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--text-muted)]">{step.detail}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {step.status === 'running' ? (
            <FiLoader size={11} className="animate-spin text-[var(--accent)]" aria-label={t('executing')} />
          ) : step.status === 'failed' ? (
            <FiAlertTriangle size={11} className="text-[var(--warning)]" aria-label={t('changeFailed')} />
          ) : (
            <FiCheck size={11} className="text-[var(--success)] opacity-75" aria-hidden="true" />
          )}
          {hasOutput && (
            <FiChevronRight size={11} className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          )}
        </span>
      </button>
      {hasOutput && (
        <div className="chat-collapse" data-open={open} aria-hidden={!open}>
          <div className="min-h-0 overflow-hidden">
            <pre className="mx-2 mb-1.5 mt-0.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-1)]/80 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {step.output}
            </pre>
          </div>
        </div>
      )}
    </li>
  );
}

export default function ActivityDisclosure({ process, open, onToggle, content, children, showContentWhenOpen = false }: {
  process: WorkProcess;
  open: boolean;
  onToggle: () => void;
  content: string;
  children?: ReactNode;
  showContentWhenOpen?: boolean;
}) {
  const { t } = useLanguageStore();
  const [openStepId, setOpenStepId] = useState<string | null>(null);
  // Long transcripts open with every process folded. Mounting every step's full
  // tool output inside closed grids makes initial load parse and lay out
  // megabytes of hidden <pre> text, so mount the body lazily (kept after first
  // open so the collapse transition still animates).
  const [hasOpened, setHasOpened] = useState(open);
  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);
  const state = process.running ? 'Running' : process.incomplete ? 'Label' : 'Done';
  const label = process.kinds?.map((kind) => t(`activity${kind}${state}`)).join(' · ') || t('workProcess');
  const steps = process.steps ?? [];
  const body = children !== undefined
    ? children
    : steps.length > 0
      ? (
        <ul className="space-y-0.5 border-t border-[color-mix(in_srgb,var(--border)_65%,transparent)] px-2 py-1.5">
          {steps.map((step, index) => (
            <StepRow key={step.id} step={step} index={index} open={openStepId === step.id}
              onToggleOutput={() => setOpenStepId((current) => current === step.id ? null : step.id)} />
          ))}
        </ul>
      )
      : null;

  return (
    <div className="process-block my-2">
      {(!open || showContentWhenOpen) && content.trim() && (
        <div className="mb-1.5">
          <MessageContent content={content} hideActions />
        </div>
      )}
      <div className={`overflow-hidden rounded-xl border transition-colors duration-200 ${
        open
          ? 'border-[var(--border)] bg-[color-mix(in_srgb,var(--bg-2)_82%,transparent)]'
          : 'border-[color-mix(in_srgb,var(--border)_65%,transparent)] bg-[color-mix(in_srgb,var(--bg-2)_48%,transparent)] hover:border-[var(--border)] hover:bg-[color-mix(in_srgb,var(--bg-2)_80%,transparent)]'
      }`}>
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full max-w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] cursor-pointer"
        >
          <span className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full" aria-hidden="true">
            {process.running ? (
              <span className="process-live-dot" />
            ) : process.incomplete ? (
              <FiAlertTriangle size={13} className="text-[var(--warning)]" />
            ) : (
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--success)_12%,transparent)] text-[var(--success)]">
                <FiCheck size={12} strokeWidth={2.4} />
              </span>
            )}
          </span>
          {process.kinds?.length ? (
            <span className="shrink-0 text-[var(--text-muted)]">{KIND_ICONS[process.kinds[0]]}</span>
          ) : null}
          <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-secondary)]" title={label}>{label}</span>
          {steps.length > 0 && (
            <span className="shrink-0 rounded-md bg-[var(--bg-3)]/80 px-1.5 py-0.5 text-[11px] font-normal tabular-nums text-[var(--text-muted)]">
              {t('processSteps').replace('{count}', String(steps.length))}
            </span>
          )}
          <FiChevronRight
            size={14}
            aria-hidden="true"
            className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
          />
        </button>
        {body !== null && hasOpened && (
          <div className="chat-collapse" data-open={open} aria-hidden={!open}>
            <div className="min-h-0 overflow-hidden">
              {body}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
