import { FiAlertTriangle, FiChevronRight, FiX } from 'react-icons/fi';
import { LuFingerprint } from 'react-icons/lu';
import type { responseHealth } from '../../core/model/responseHealth';
import { useLanguageStore } from '../../stores/language.store';

interface Props {
  health: ReturnType<typeof responseHealth>;
  model: string;
  onDismiss: () => void;
}

export default function ResponseAlert({ health, model, onDismiss }: Props) {
  const { t } = useLanguageStore();
  const { latest, previous, fingerprintChanged, samples, reasoning, interruptions } = health;
  const evidence = [
    [t('modelReturned'), latest?.model],
    [t('modelFingerprintLatest'), latest?.fingerprint],
    ...(fingerprintChanged ? [[t('modelFingerprintPrevious'), previous?.fingerprint]] : []),
  ];
  return (
    <div className="response-alert process-block mx-auto w-full max-w-[900px] shrink-0 px-4 pt-2">
      <div className="relative rounded-xl border border-[var(--warning-border)] bg-[var(--bg-0)] text-xs leading-5 text-[var(--text-primary)]">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl bg-[var(--warning-bg)] py-2 pl-3 pr-11 text-[var(--warning-text)] group-open:rounded-b-none focus-visible:outline-[var(--accent)]">
            <FiAlertTriangle size={15} className="shrink-0" aria-hidden />
            <span className="font-semibold">{t(fingerprintChanged ? 'modelFingerprintChanged' : 'modelResponseAlert')}</span>
            <span className="min-w-0 flex-1 truncate" title={model}>{model}</span>
            <FiChevronRight size={15} className="shrink-0 group-open:rotate-90 motion-safe:transition-transform" aria-hidden />
          </summary>
          <div className="max-h-[35vh] overflow-y-auto px-3 py-2.5">
            <div className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
              <span>{t('modelResponseEvidence')} <strong>{samples}</strong></span>
              <span>{t('modelReasoningReturned')} <strong>{reasoning}/{samples}</strong></span>
              <span>{t('modelInterrupted')} <strong>{interruptions}/{samples}</strong></span>
            </div>
            {health.missingReasoning && <p className="mt-1">{t('modelReasoningMissing')}</p>}
            {health.repeatedInterruptions && <p className="mt-1">{t('modelInterruptionsHint')}</p>}
            <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-[var(--border)] pt-2">
              {evidence.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                    {label === t('modelFingerprintLatest') && <LuFingerprint size={14} aria-hidden />}{label}
                  </dt>
                  <dd className="select-text break-all">{value ? <code>{value}</code> : t('modelEvidenceMissing')}</dd>
                </div>
              ))}
            </dl>
            <p className="text-[var(--text-secondary)]">{fingerprintChanged && `${t('modelFingerprintHint')} `}{t('modelHealthLimit')}</p>
          </div>
        </details>
        <button type="button" aria-label={t('dismiss')} title={t('dismiss')} onClick={onDismiss}
          className="absolute right-1 top-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--warning-text)] hover:bg-[var(--warning-border)] focus-visible:outline-[var(--accent)] motion-safe:active:scale-95">
          <FiX size={15} aria-hidden />
        </button>
      </div>
    </div>
  );
}
