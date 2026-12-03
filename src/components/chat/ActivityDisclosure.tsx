import { FiBookOpen, FiChevronDown, FiChevronRight } from 'react-icons/fi';
import { useLanguageStore } from '../../stores/language.store';
import MessageContent from './MessageContent';
import type { WorkProcess } from './workProcess';

export default function ActivityDisclosure({ process, open, onToggle, content }: {
  process: WorkProcess;
  open: boolean;
  onToggle: () => void;
  content: string;
}) {
  const { t } = useLanguageStore();
  const state = process.running ? 'Running' : process.incomplete ? 'Label' : 'Done';
  return (
    <>
      {!open && process.kinds && content.trim() && <MessageContent content={content} hideActions />}
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="mt-3 flex max-w-full items-center gap-2 rounded-md py-1.5 text-left text-sm text-[var(--text-muted)] hover:bg-[var(--bg-3)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
        <FiBookOpen size={15} aria-hidden="true" className="shrink-0" />
        <span>{process.kinds?.map((kind) => t(`activity${kind}${state}`)).join(' · ') || t('workProcess')}</span>
        {open ? <FiChevronDown size={12} /> : <FiChevronRight size={12} />}
      </button>
    </>
  );
}
