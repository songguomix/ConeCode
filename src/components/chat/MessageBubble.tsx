import { MessageImages } from './ChatImage';
import { memo, useState, useRef, useEffect } from 'react';
import type { Message } from '../../types';
import { FiCopy, FiCheck, FiEdit2, FiRotateCcw, FiChevronDown, FiChevronRight, FiHelpCircle, FiClock, FiZap } from 'react-icons/fi';
import { useChatStore, useModelStore, useLanguageStore, useSettingsStore } from '../../stores';
import { formatCount, formatUSD, messageCost } from '../../core/pricing/cost';
import CheckpointRollbackDialog from './CheckpointRollbackDialog';
import MessageContent from './MessageContent';
import AppIcon from '../common/AppIcon';
import { isHolding, useInstallGateStore } from '../../stores/installGate.store';

const answeredQuestions = new WeakMap<Message[], Set<string>>();

function hasQuestionReply(messages: Message[], id: string): boolean {
  let answers = answeredQuestions.get(messages);
  if (!answers) {
    // Every question bubble observes the same history. Index it once per
    // transcript revision so streaming updates can test each answer in O(1).
    answers = new Set();
    let hasReply = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (hasReply && message.isQuestion) answers.add(message.id);
      if (message.role === 'user' && !message.isToolResult) hasReply = true;
    }
    answeredQuestions.set(messages, answers);
  }
  return answers.has(id);
}

/**
 * Memoized: historical rows must not re-parse markdown every time a stream
 * token lands. Props that change (editing, continuation) stay explicit.
 */
function MessageBubble({
  message,
  isContinuation = false,
  dimmed = false,
  editing = false,
  onEdit,
  onCancelEdit,
}: {
  message: Message;
  isContinuation?: boolean;
  // Folded into a summary: still readable, visibly out of the model's context.
  dimmed?: boolean;
  editing?: boolean;
  onEdit?: (id: string) => void;
  onCancelEdit?: () => void;
}) {
  const isToolResult = message.isToolResult;
  const isUser = message.role === 'user' && !isToolResult;
  const isQuestion = message.isQuestion;
  const [confirmingRollback, setConfirmingRollback] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showCopied, setShowCopied] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [answerPending, setAnswerPending] = useState(false);
  const answerPendingRef = useRef(false);
  const hasUserAnswer = useChatStore((s) => !!isQuestion && hasQuestionReply(s.messages, message.id));
  const answerBlocked = useChatStore((s) => !!isQuestion &&
    (s.activeConversationId !== message.conversationId || !!s.streamingRuns[message.conversationId] || !!s.messageEdits[message.conversationId]));
  const installHolding = useInstallGateStore((s) => !!isQuestion && isHolding(s.jobs));
  const questionAnswered = answered || hasUserAnswer;
  const saving = useChatStore((s) => isUser && !!s.messageEdits[message.conversationId]);
  const selectedModel = useModelStore((s) => editing ? s.getSelectedModel() : undefined);
  const sendWithEnter = useSettingsStore((s) => editing && s.sendWithEnter);
  const [draft, setDraft] = useState(message.content);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const compositionEndAtRef = useRef(0);
  const { t } = useLanguageStore();
  // Cost needs live pricing (models load after mount), so subscribe — the
  // memo still holds because models rarely change identity.
  const modelInfo = useModelStore((s) =>
    message.providerId ? s.models.get(message.providerId)?.find((m) => m.id === message.modelId) : undefined,
  );
  const cost = messageCost(message.promptTokens, message.completionTokens, modelInfo?.pricing);
  const cacheHitPercent = message.cacheHitTokens != null && message.promptTokens
    ? Math.round((100 * message.cacheHitTokens) / message.promptTokens)
    : null;
  const [thinkingOpen, setThinkingOpen] = useState(true);
  const reasoningText = message.reasoning_content ||
    (message.thinkingBlocks && message.thinkingBlocks.length > 0
      ? message.thinkingBlocks.map((b) => b.thinking).filter(Boolean).join('\n\n')
      : '');
  const hasThinking = Boolean(reasoningText || message.thinkingTime);
  const isConeCodeOutput = !!(message.isLocalNotice || message.isToolResult || message.role === 'system' || message.role === 'tool' || (!message.modelId && !message.providerId));
  const modelDisplayName = isConeCodeOutput ? 'ConeCode' : modelInfo?.name || message.modelId || 'ConeCode';

  useEffect(() => {
    if (!editing) return;
    setDraft(message.content);
    editorRef.current?.focus();
    editorRef.current?.setSelectionRange(message.content.length, message.content.length);
  }, [editing, message.content]);

  useEffect(() => {
    const el = editorRef.current;
    if (!el || !editing) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 64), 300)}px`;
  }, [draft, editing]);

  const formatThinkingTime = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`;
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}m ${remainingSeconds}s`;
  };

  const topMargin =
    (isContinuation ? 'mt-1.5' : 'mt-6') +
    (dimmed ? ' opacity-45' : '') +
    ' anim-message';

  if (isToolResult) {
    const preview = message.content.split('\n')[0].replace(/^Result for /, '').slice(0, 80);
    return (
      <div className={`${topMargin}`}>
        <div className="min-w-0">
          <button
            onClick={() => setExpanded((v) => !v)}
            className="flex max-w-full items-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer"
          >
            {expanded ? <FiChevronDown size={12} /> : <FiChevronRight size={12} />}
            <span className="font-medium">ConeCode</span>
            <span className="font-mono truncate">{expanded ? t('toolResult') : preview}</span>
          </button>
          <MessageImages images={message.images} />
          {expanded && (
            <pre className="mt-1.5 text-xs font-mono whitespace-pre-wrap bg-[var(--glass-card)] border border-[var(--glass-border)] rounded-xl p-3.5 overflow-x-auto text-[var(--text-secondary)] max-h-80 overflow-y-auto backdrop-blur-md shadow-2xs">
              {message.content}
            </pre>
          )}
        </div>
      </div>
    );
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message.content);
    setShowCopied(true);
    setTimeout(() => setShowCopied(false), 1500);
  };

  const handleEdit = () => {
    if (!isUser || saving) return;
    onEdit?.(message.id);
  };

  const handleSubmitEdit = () => {
    if (!selectedModel || !draft.trim() || saving) return;
    void useChatStore.getState().editMessage(message.id, draft, selectedModel.providerId, selectedModel.id);
  };

  const handleAnswer = async (answer: string) => {
    if (questionAnswered || answerPendingRef.current || answerBlocked || installHolding) return;
    const model = useModelStore.getState().getSelectedModel();
    const providerId = message.providerId || model?.providerId || '';
    const modelId = message.modelId || model?.id || '';
    if (!providerId || !modelId) return;
    answerPendingRef.current = true;
    setAnswerPending(true);
    try {
      await useChatStore.getState().sendMessage(answer, providerId, modelId);
      setAnswered(true);
    } catch {
      // sendMessage exposes the error in the transcript. Keep the options so
      // an unsuccessful send can be retried.
    } finally {
      answerPendingRef.current = false;
      setAnswerPending(false);
    }
  };

  return (
    <div className={`group ${topMargin}`}>
      {isUser && editing ? (
        <div className="flex justify-end w-full">
          <div className="w-full max-w-[85%] sm:max-w-[72%] rounded-2xl bg-[var(--glass-surface)] backdrop-blur-xl border border-[var(--glass-border)] shadow-md p-4">
            <textarea
              ref={editorRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t('editMessagePlaceholder')}
              aria-label={t('editMessagePlaceholder')}
              disabled={saving}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; compositionEndAtRef.current = Date.now(); }}
              onKeyDown={(e) => {
                if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229 ||
                    Date.now() - compositionEndAtRef.current < 250) return;
                if (e.key === 'Escape' && !saving) { e.preventDefault(); onCancelEdit?.(); }
                if (e.key === 'Enter' && !e.shiftKey && (sendWithEnter || e.metaKey || e.ctrlKey)) {
                  e.preventDefault(); handleSubmitEdit();
                }
              }}
              className="block w-full min-h-16 resize-none bg-transparent text-[15.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={onCancelEdit} disabled={saving}
                className="px-4 py-2 rounded-xl bg-[var(--glass-card)] border border-[var(--glass-border)] text-sm text-[var(--text-primary)] hover:bg-[var(--bg-3)] disabled:opacity-50 transition-colors cursor-pointer">
                {t('cancel')}
              </button>
              <button onClick={handleSubmitEdit} disabled={saving || !draft.trim() || !selectedModel}
                className="px-4 py-2 rounded-xl bg-[var(--text-primary)] text-[var(--bg-0)] text-sm hover:opacity-90 disabled:opacity-40 shadow-xs transition-opacity cursor-pointer">
                {t('send')}
              </button>
            </div>
          </div>
        </div>
      ) : isUser ? (
        <div className="flex justify-end">
          <div className="flex min-w-0 flex-col items-end gap-1.5 max-w-[85%] sm:max-w-[72%]">
            <div className="py-1 text-[15.5px] leading-relaxed font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[var(--text-primary)]">
              {message.content}
              <MessageImages images={message.images} />
            </div>
            <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
              {message.createdAt && (
                <span className="text-[10.5px] text-[var(--text-muted)] font-mono mr-0.5">
                  {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
              <button onClick={handleCopy} title={t('copy')}
                className="p-1 rounded-lg hover:bg-[var(--bg-3)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer">
                {showCopied ? <FiCheck size={12} className="text-[var(--success)]" /> : <FiCopy size={12} />}
              </button>
              <button onClick={handleEdit} title={t('edit')} aria-label={t('edit')} disabled={saving}
                className="p-1 rounded-lg hover:bg-[var(--bg-3)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer">
                <FiEdit2 size={12} />
              </button>
              <button onClick={() => setConfirmingRollback(true)} title={t('rollbackConversation')}
                aria-label={t('rollbackConversation')} aria-haspopup="dialog" disabled={saving}
                className="p-1 rounded-lg hover:bg-[var(--bg-3)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer">
                <FiRotateCcw size={12} />
              </button>
            </div>
            {confirmingRollback && <CheckpointRollbackDialog messageId={message.id} onDismiss={() => setConfirmingRollback(false)} />}
          </div>
        </div>
      ) : (
        <div>
          {/* Assistant Turn Header with ConeCode Original Icon */}
          {(!isContinuation || isConeCodeOutput) && (
            <div className="flex items-center gap-2 mb-2.5 select-none">
              <div className="w-6 h-6 rounded-lg flex items-center justify-center border border-[color-mix(in_srgb,var(--accent)_20%,transparent)] shadow-2xs shrink-0 overflow-hidden">
                <AppIcon size={24} className="w-full h-full object-cover" />
              </div>
              <span className="text-[13.5px] font-bold text-[var(--text-primary)] font-serif tracking-tight">
                {modelDisplayName}
              </span>
              {message.createdAt && (
                <span className="text-[11px] text-[var(--text-muted)] font-mono opacity-60 ml-1">
                  {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
          )}

          {/* Claude Extended Thinking / Reasoning disclosure */}
          {hasThinking && (
            <div className="mb-3">
              <button
                type="button"
                onClick={() => setThinkingOpen((v) => !v)}
                className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] py-1.5 px-3 rounded-xl bg-[var(--glass-card)] hover:bg-[var(--bg-3)] border border-[var(--glass-border)] transition-all select-none shadow-2xs group/think cursor-pointer"
              >
                <FiClock size={12} className="text-[var(--accent)]" />
                <span>
                  {message.thinkingTime != null
                    ? `${t('thinkingProcess')} (${formatThinkingTime(message.thinkingTime)})`
                    : t('thinkingProcess')}
                </span>
                {reasoningText && (
                  <FiChevronDown
                    size={12}
                    className={`transition-transform duration-200 text-[var(--text-muted)] group-hover/think:text-[var(--text-primary)] ${
                      thinkingOpen ? 'rotate-180' : ''
                    }`}
                  />
                )}
              </button>
              {thinkingOpen && reasoningText && (
                <div className="mt-2 pl-3.5 pr-3 py-2.5 border-l-2 border-[color-mix(in_srgb,var(--accent)_45%,transparent)] text-[14px] leading-relaxed text-[var(--text-secondary)] bg-[color-mix(in_srgb,var(--glass-card)_40%,transparent)] rounded-r-2xl whitespace-pre-wrap font-serif italic shadow-2xs max-h-96 overflow-y-auto">
                  {reasoningText}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1 min-w-0">
            {isQuestion ? (
              <div className="max-w-full py-1 sm:max-w-[85%]">
                <div className="text-[var(--accent)] text-xs font-semibold mb-2 flex items-center gap-1.5">
                  <FiHelpCircle size={13} /> {t('aiAsking')}
                </div>
                <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[var(--text-primary)] font-serif font-bold text-[16px] leading-relaxed">{message.content}</div>
                {message.questionOptions && !questionAnswered && (
                  <div className="mt-3.5 flex flex-wrap gap-2">
                    {message.questionOptions.map((option, index) => (
                      <button key={index} onClick={() => handleAnswer(option)}
                        disabled={answerPending || answerBlocked || installHolding}
                        className="max-w-full break-words [overflow-wrap:anywhere] text-left px-3.5 py-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-card)] backdrop-blur-md text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-all text-sm font-medium shadow-2xs active:scale-98 cursor-pointer disabled:opacity-50">
                        {option}
                      </button>
                    ))}
                  </div>
                )}
                {!message.questionOptions && !questionAnswered && (
                  <div className="mt-3 text-xs text-[var(--text-muted)]">{t('typeAnswerHint')}</div>
                )}
                {questionAnswered && <div className="mt-2 text-xs font-medium text-[var(--success)] flex items-center gap-1"><FiCheck size={12} /> {t('answered')}</div>}
              </div>
            ) : (
              <div className="min-w-0 w-full">
                <MessageContent content={message.content} toolCalls={message.toolCalls} />
                <MessageImages images={message.images} />
              </div>
            )}

            <div className="flex items-center justify-between mt-1">
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <button onClick={handleCopy} title={t('copy')}
                  className="p-1 rounded-lg hover:bg-[var(--bg-3)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer">
                  {showCopied ? <FiCheck size={12} className="text-[var(--success)]" /> : <FiCopy size={12} />}
                </button>
              </div>
              {(message.thinkingTime != null || message.tokensUsed != null || cacheHitPercent != null) && (
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] px-2.5 py-0.5 rounded-full bg-[var(--glass-card)] border border-[var(--glass-border)] shadow-2xs backdrop-blur-sm">
                  {message.thinkingTime != null && (
                    <span className="flex items-center gap-1"><FiClock size={11} />{formatThinkingTime(message.thinkingTime)}</span>
                  )}
                  {message.tokensUsed != null && cost == null && (
                    <span className="flex items-center gap-1"><FiZap size={11} />{message.tokensUsed} {t('tokens')}</span>
                  )}
                  {cacheHitPercent != null && (
                    <span title={`${formatCount(message.cacheHitTokens!)} / ${formatCount(message.promptTokens!)} ${t('costTokensIn')}`}>
                      {t('cacheHitRate')} {cacheHitPercent}%
                    </span>
                  )}
                  {cost != null && (
                    <span className="flex items-center gap-1" title={`${message.promptTokens} ${t('costTokensIn')} · ${message.completionTokens} ${t('costTokensOut')}`}>
                      <FiZap size={11} />{formatCount(message.promptTokens!)} {t('costTokensIn')} · {formatCount(message.completionTokens!)} {t('costTokensOut')} · {formatUSD(cost)}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default memo(MessageBubble);
