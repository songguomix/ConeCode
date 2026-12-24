import { memo, useEffect, useState } from 'react';
import { FiChevronRight, FiRefreshCw } from 'react-icons/fi';
import { useChatStore, useLanguageStore } from '../../stores';
import { activityKind } from './workProcess';
import MessageContent from './MessageContent';

export default memo(function StreamingReply({ conversationId, continues, activityVisible, onUpdate }: {
  conversationId: string;
  continues: boolean;
  activityVisible?: boolean;
  onUpdate: () => void;
}) {
  const run = useChatStore((s) => s.streamingRuns[conversationId]);
  const { t } = useLanguageStore();
  const content = run?.content;
  const reasoning = run?.reasoningContent;
  const [thinkingOpen, setThinkingOpen] = useState(true);

  useEffect(() => {
    if (content !== undefined) onUpdate();
  }, [content, reasoning, onUpdate]);

  if (!run || run.pendingSummary?.summaryKind === 'manual') return null;
  const { retry, toolName, status } = run;
  const kind = toolName && activityKind(toolName);
  if (activityVisible && !content && !reasoning && !retry && !toolName) return null;
  return (
    <div className={continues ? 'mt-1.5' : 'mt-6'}>
      <div className="min-w-0">
        {retry && (
          <div className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] text-[12px] font-medium text-[var(--warning)] anim-fade">
            <FiRefreshCw size={12} className="animate-spin shrink-0" />
            <span className="whitespace-nowrap">
              {retry.max != null
                ? `${t('streamRetry')} ${retry.attempt}/${retry.max}`
                : `${t('streamRetryEndless')} · ${retry.attempt}`}
            </span>
            <span className="flex items-center gap-0.5 pb-0.5">
              <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '0ms' }} />
              <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '150ms' }} />
              <span className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '300ms' }} />
            </span>
          </div>
        )}
        {!retry && reasoning && (
          <div className="mb-3 rounded-xl border border-[color-mix(in_srgb,var(--border)_70%,transparent)] bg-[color-mix(in_srgb,var(--bg-2)_60%,transparent)] px-3 py-2">
            <button type="button" aria-expanded={thinkingOpen} onClick={() => setThinkingOpen((value) => !value)}
              className="flex w-full items-center gap-2 text-left text-xs font-medium text-[var(--text-secondary)] cursor-pointer">
              <span className="process-live-dot" aria-hidden="true" />
              <span className="flex-1">{t('thinkingProcess')}</span>
              <FiChevronRight size={12} aria-hidden="true" className={`shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${thinkingOpen ? 'rotate-90' : ''}`} />
            </button>
            <div className="chat-collapse" data-open={thinkingOpen} aria-hidden={!thinkingOpen}>
              <div className="min-h-0 overflow-hidden">
                <div className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-secondary)]">{reasoning}</div>
              </div>
            </div>
          </div>
        )}
        {content
          ? <MessageContent content={content} streaming />
          : !retry && kind ? (
            <div className="anim-message inline-flex items-center gap-2.5 rounded-full border border-[color-mix(in_srgb,var(--border)_65%,transparent)] bg-[color-mix(in_srgb,var(--bg-2)_60%,transparent)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
              <span className="process-live-dot" aria-hidden="true" />
              <span>{t(`activity${kind}Preparing`)}</span>
            </div>
          ) : !retry && (
            <div className="anim-message inline-flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
              <span className="process-live-dot" aria-hidden="true" />
              <span className="anim-caret">
                {toolName
                  ? `${t('callingTool')} ${toolName}...`
                  : status === 'thinking' ? t('thinking') + '...' : '...'}
              </span>
            </div>
          )}
      </div>
    </div>
  );
});
