import { useEffect, useRef, useState } from 'react';
import { FiLayers, FiTarget, FiList, FiZap, FiCheck } from 'react-icons/fi';
import type { IconType } from 'react-icons';
import type { AgentMode } from '../../core/agents/modePrompts';
import { useLanguageStore, useUIStore } from '../../stores';

interface ModeSwitchProps {
  value: AgentMode;
  onChange: (mode: AgentMode) => void;
  compact?: boolean;
}

const MODE_META: Record<AgentMode, { shortKey: string; labelKey: string; hintKey: string; Icon: IconType }> = {
  standard: { shortKey: 'agentModeStandard', labelKey: 'agentModeStandard', hintKey: 'agentModeStandardHint', Icon: FiLayers },
  goal: { shortKey: 'agentModeGoal', labelKey: 'agentModeGoal', hintKey: 'agentModeGoalHint', Icon: FiTarget },
  orchestrate: { shortKey: 'modeOrchestrate', labelKey: 'agentModeOrchestrate', hintKey: 'agentModeOrchestrateHint', Icon: FiList },
  rsi: { shortKey: 'modeRsi', labelKey: 'agentModeRsi', hintKey: 'agentModeRsiHint', Icon: FiZap },
};

// 编排融合到标准模式中，RSI 则在侧边栏导航独立显示，此处仅保留标准与目标模式
const ORDER: AgentMode[] = ['standard', 'goal'];

/**
 * ThinkingSlider-style agent mode switch: a collapsed pill next to the model
 * row that opens a small upward popup with the four modes. Replaces the old
 * mode rows buried in the + menu — one tap, no menu diving.
 */
export default function ModeSwitch({ value, onChange, compact = false }: ModeSwitchProps) {
  const { t } = useLanguageStore();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handleDown);
    return () => document.removeEventListener('mousedown', handleDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Same upward space as the model menu and the effort popup — one at a time.
    useUIStore.getState().closeModelSelector();
  }, [open ]);

  const effectiveMode: AgentMode = (value === 'orchestrate' || value === 'rsi') ? 'standard' : value;
  const Meta = MODE_META[effectiveMode] || MODE_META.standard;
  const active = effectiveMode !== 'standard';

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title={`${t('modeMenu')} · ${t(Meta.labelKey)}`}
        aria-label={t('modeMenu')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex items-center h-8 ${compact ? 'w-8 justify-center px-0' : 'pl-1.5 pr-2.5'} rounded-full border transition-all backdrop-blur-md shadow-2xs cursor-pointer ${
          open || active
            ? 'bg-[var(--accent-soft)] border-[color-mix(in_srgb,var(--accent)_50%,transparent)] text-[var(--accent)] font-medium shadow-xs'
            : 'bg-[var(--glass-card)] hover:bg-[var(--bg-2)] border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
      >
        {/* keyed remount → the label pops on every mode change */}
        <span key={effectiveMode} className={`flex items-center ${compact ? 'justify-center' : 'gap-2'} anim-pop`}>
          <span className={`w-5 h-5 rounded-full ${compact ? '' : 'bg-[var(--accent-soft)] text-[var(--accent)]'} flex items-center justify-center shrink-0`}>
            <Meta.Icon size={compact ? 13 : 11} className={compact ? (active ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]') : ''} />
          </span>
          {!compact && (
            <span className="text-[11px] font-semibold whitespace-nowrap">{t(Meta.shortKey)}</span>
          )}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('modeMenu')}
          className="absolute bottom-full right-0 mb-2.5 w-[210px] p-1.5 rounded-2xl bg-[var(--glass-surface)] backdrop-blur-2xl border border-[var(--glass-border)] shadow-2xl z-50 anim-effort-pop ring-1 ring-black/5 dark:ring-white/10"
        >
          <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t('modeMenu')}
          </div>
          {ORDER.map((mode, i) => {
            const m = MODE_META[mode];
            const selected = effectiveMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => { onChange(mode); setOpen(false); }}
                aria-pressed={selected}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition-colors effort-stagger-${Math.min(i + 1, 2)} cursor-pointer ${
                  selected
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                    : 'hover:bg-[var(--bg-3)] text-[var(--text-primary)]'
                }`}
              >
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                  selected ? 'bg-[var(--accent)] text-on-solid' : 'bg-[var(--bg-3)] text-[var(--text-secondary)]'
                }`}>
                  <m.Icon size={13} />
                </span>
                <span className="flex-1 min-w-0 text-[13px] font-medium truncate">
                  {t(m.labelKey)}
                </span>
                {selected && <FiCheck size={14} className="text-[var(--accent)] shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
