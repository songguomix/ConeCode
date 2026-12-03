import { useState } from 'react';
import { LuScrollText } from 'react-icons/lu';
import { useLanguageStore } from '../../stores/language.store';
import type { Message } from '../../types';
import MessageContent from './MessageContent';

export default function ContextSummary({ message, pending = false, historyOpen, toggleHistory }: {
  message: Message;
  pending?: boolean;
  historyOpen?: boolean;
  toggleHistory?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useLanguageStore();
  const label = t(pending ? 'contextCompacting' : message.summaryKind === 'auto' ? 'contextAutoCompacted' : 'contextCompacted');
  return (
    <div className="my-3 text-sm">
      <button type="button" aria-expanded={open} disabled={pending} onClick={() => {
        if (open && historyOpen) toggleHistory?.();
        setOpen(!open);
      }} className="inline-flex items-center gap-2 rounded px-1 py-1 text-[var(--text-muted)] hover:text-[var(--text-secondary)] focus-visible:outline-[var(--accent)]">
        <LuScrollText size={15} aria-hidden="true" />
        <span aria-live="polite" aria-atomic="true">{label}</span>
      </button>
      {open && <div className="mt-2 ps-6 text-[var(--text-secondary)]">
        <MessageContent content={message.content.replace(/^\*\*📦 [^\n]*?\*\*\r?\n\s*/, '')} />
        {toggleHistory && <button type="button" aria-expanded={!!historyOpen} onClick={toggleHistory}
          className="mt-2 rounded text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          {t(historyOpen ? 'hideCompacted' : 'showCompacted')}
        </button>}
      </div>}
    </div>
  );
}
