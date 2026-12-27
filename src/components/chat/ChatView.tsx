import ContextSummary from './ContextSummary';
import { memo, useRef, useEffect, useLayoutEffect, useState, useMemo, useCallback, Fragment } from 'react';
import ResponseAlert from './ResponseAlert';
import { useChatStore, useLanguageStore, useModelStore, useUIStore } from '../../stores';
import { orderForDisplay, selectConversationError } from '../../stores/chat.store';
import ActivityDisclosure from './ActivityDisclosure';
import ChatInput from './ChatInput';
import MessageBubble from './MessageBubble';
import StreamingReply from './StreamingReply';
import TodoList from './TodoList';
import DiffStatPill from './DiffStatPill';
import GoalProgressRow from './GoalProgressRow';
import GithubReleaseProgressCard from './GithubReleaseProgressCard';
import { useInstallGateStore, activeInstallLabel, isHolding } from '../../stores/installGate.store';
import AgentHome from '../home/AgentHome';
import EnterpriseDashboard from '../home/EnterpriseDashboard';
import NewChatHero from './NewChatHero';
import { formatUSD, messageCost } from '../../core/pricing/cost';
import { isVisibleAssistantProse, transcriptProcesses } from './workProcess';
import { responseHealth } from '../../core/model/responseHealth';
import { useConversationChanges } from './useConversationChanges';

const INITIAL_TIMELINE_ITEMS = 30;
const TIMELINE_PAGE_SIZE = 30;

function isAiSideMessage(m: { role: string; isToolResult?: boolean }) {
  return !(m.role === 'user' && !m.isToolResult);
}

function ChatView() {
  const viewMode = useUIStore((s) => s.viewMode);
  const rawMessages = useChatStore((s) => s.messages);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  // Live tokens only update StreamingReply. History and the composer need to
  // know when a run starts or ends, rather than on every streaming frame.
  const isStreaming = useChatStore((s) => !!activeConversationId && !!s.streamingRuns[activeConversationId]);
  const pendingSummary = useChatStore((s) => activeConversationId ? s.streamingRuns[activeConversationId]?.pendingSummary : undefined);
  const error = useChatStore((s) => selectConversationError(s, s.activeConversationId));
  const clearError = useChatStore((s) => s.clearError);
  const { t } = useLanguageStore();
  const selectedModel = useModelStore((s) => s.getSelectedModel());
  const health = useMemo(() => selectedModel ? responseHealth(rawMessages, selectedModel.providerId, selectedModel.id, !!(selectedModel.supportsReasoning || selectedModel.userEnabledReasoning)) : null, [rawMessages, selectedModel]);
  const healthAlertKey = JSON.stringify([activeConversationId, selectedModel?.providerId, selectedModel?.id, health?.missingReasoning, health?.repeatedInterruptions, health?.fingerprintChanged && health.latest?.fingerprint]);
  const [dismissedHealthAlerts, setDismissedHealthAlerts] = useState<Set<string>>(() => new Set());
  // Compaction hides messages from the MODEL, never from the user: the earlier
  // conversation stays visible above the summary.
  const [expandedProcesses, setExpandedProcesses] = useState<Set<string>>(() => new Set());
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const onEditMessage = useCallback((id: string) => setEditingMessageId(id), []);
  const onCancelEditMessage = useCallback(() => setEditingMessageId(null), []);
  const isEditing = editingMessageId !== null && rawMessages.some((m) => m.id === editingMessageId);
  useEffect(() => {
    setEditingMessageId(null);
    setExpandedProcesses(new Set());
  }, [activeConversationId]);
  const messages = useMemo(() => orderForDisplay(rawMessages, pendingSummary), [rawMessages, pendingSummary]);
  const isNewChat = viewMode === 'chat' && messages.length === 0;
  const compactedIds = useMemo(() => {
    const last = messages.map((m) => !!m.isSummary).lastIndexOf(true);
    return new Set(last < 0 ? [] : messages.slice(0, last).map((m) => m.id));
  }, [messages]);
  const modelTable = useModelStore((s) => s.models);
  // Running conversation cost: only turns with split counts AND known live
  // pricing count in — anything else renders nothing, never a guess.
  const convCost = useMemo(() => {
    let total = 0;
    let known = false;
    for (const m of messages) {
      if (m.role !== 'assistant') continue;
      const pricing = m.providerId ? modelTable.get(m.providerId)?.find((x) => x.id === m.modelId)?.pricing : undefined;
      const c = messageCost(m.promptTokens, m.completionTokens, pricing);
      if (c != null) { total += c; known = true; }
    }
    return known ? total : null;
  }, [messages, modelTable]);
  const changes = useConversationChanges();
  const { pendingChanges, runningCommands } = useMemo(() => {
    const runningCommands = new Set<string>();
    const pendingChanges = new Set<string>();
    for (const change of changes) {
      if (!change.messageId) continue;
      if (change.executing) runningCommands.add(change.messageId);
      else if (change.status === 'pending') pendingChanges.add(change.messageId);
    }
    return { pendingChanges, runningCommands };
  }, [changes]);
  const workProcesses = useMemo(
    () => transcriptProcesses(messages, isStreaming, pendingChanges, viewMode === 'work' && !error, runningCommands),
    [viewMode, messages, isStreaming, error, pendingChanges, runningCommands],
  );
  const processByMessage = useMemo(() => {
    const index = new Map<string, typeof workProcesses[number]>();
    for (const process of workProcesses) {
      for (const id of process.messageIds) index.set(id, process);
    }
    return index;
  }, [workProcesses]);
  // AI speech never folds into a tool disclosure: collect every prose-bearing
  // assistant message in each group so it renders above the block in order.
  const processProseBubbles = useMemo(() => {
    const map = new Map<string, typeof messages>();
    for (const message of messages) {
      const process = processByMessage.get(message.id);
      if (!process || !isVisibleAssistantProse(message)) continue;
      const list = map.get(process.startId) ?? [];
      list.push(message);
      map.set(process.startId, list);
    }
    return map;
  }, [messages, processByMessage]);
  // Mount the transcript tail first and page older entries in as the user
  // scrolls up. Long conversations otherwise mount thousands of markdown/code
  // nodes in one commit before the first paint.
  const timelineItems = useMemo(() => {
    type Msg = (typeof messages)[number];
    const items: Array<
      | { kind: 'msg'; key: string; msg: Msg; isContinuation: boolean }
      | { kind: 'process'; key: string; process: (typeof workProcesses)[number]; msg: Msg; proseBubbles: Msg[]; isContinuation: boolean }
    > = [];
    messages.forEach((msg, i) => {
      const process = processByMessage.get(msg.id);
      if (process && process.startId !== msg.id) return;
      if (!process) {
        items.push({
          kind: 'msg',
          key: msg.id,
          msg,
          isContinuation: i > 0 && isAiSideMessage(messages[i - 1]) === isAiSideMessage(msg),
        });
      } else {
        items.push({
          kind: 'process',
          key: process.startId,
          process,
          msg,
          proseBubbles: processProseBubbles.get(process.startId) ?? [],
          isContinuation: i > 0 && isAiSideMessage(messages[i - 1]) === isAiSideMessage(msg),
        });
      }
    });
    return items;
  }, [messages, processByMessage, processProseBubbles]);
  const [pageState, setPageState] = useState({ convId: activeConversationId, count: INITIAL_TIMELINE_ITEMS });
  const visibleCount = pageState.convId === activeConversationId ? pageState.count : INITIAL_TIMELINE_ITEMS;
  const startIndex = Math.max(0, timelineItems.length - visibleCount);
  const visibleItems = startIndex > 0 ? timelineItems.slice(startIndex) : timelineItems;
  const hasMoreAbove = startIndex > 0;
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const pendingPrependRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const loadEarlier = useCallback(() => {
    const el = containerRef.current;
    if (el) pendingPrependRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
    setPageState((current) => ({
      convId: activeConversationId,
      count: (current.convId === activeConversationId ? current.count : INITIAL_TIMELINE_ITEMS) + TIMELINE_PAGE_SIZE,
    }));
  }, [activeConversationId]);
  useLayoutEffect(() => {
    const saved = pendingPrependRef.current;
    const el = containerRef.current;
    if (!saved || !el) return;
    pendingPrependRef.current = null;
    el.scrollTop = saved.prevTop + (el.scrollHeight - saved.prevHeight);
  }, [visibleCount]);
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    if (!hasMoreAbove || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadEarlier();
    }, { root: containerRef.current, rootMargin: '800px 0px 0px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreAbove, loadEarlier]);
  // Skip running hundreds of entrance animations when switching transcripts;
  // re-enable right after the initial commit so new turns still animate.
  const [suppressEnterAnim, setSuppressEnterAnim] = useState(true);
  useEffect(() => {
    setSuppressEnterAnim(true);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setSuppressEnterAnim(false));
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [activeConversationId]);

  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const checkNearBottom = () => {
    const el = containerRef.current;
    if (!el) return;
    const threshold = 150;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  };

  const scrollToBottom = useCallback(() => {
    if (isNewChat || !isNearBottomRef.current) return;
    bottomRef.current?.scrollIntoView({ behavior: 'instant' });
  }, [isNewChat]);

  useEffect(() => {
    // Reading older messages in one conversation must not disable following a
    // different conversation's latest reply.
    isNearBottomRef.current = true;
    const frame = requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'instant' }));
    return () => cancelAnimationFrame(frame);
  }, [activeConversationId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener('scroll', checkNearBottom, { passive: true });
    return () => el.removeEventListener('scroll', checkNearBottom);
  }, []);

  // Forced jump-to-bottom (e.g. after "Apply all"), regardless of current
  // scroll position; also re-arms the near-bottom flag so streaming keeps
  // following.
  useEffect(() => {
    const onForce = () => {
      isNearBottomRef.current = true;
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'instant' }));
    };
    window.addEventListener('conecode:scrollChatBottom', onForce);
    return () => window.removeEventListener('conecode:scrollChatBottom', onForce);
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, isStreaming, scrollToBottom]);

  const isAiSide = (m: typeof messages[number]) => !(m.role === 'user' && !m.isToolResult);
  const lastMsg = messages[messages.length - 1];
  const streamContinues = !!lastMsg && isAiSide(lastMsg);
  const installJobs = useInstallGateStore((s) => s.jobs);
  const installHolding = isHolding(installJobs);
  const installLabel = activeInstallLabel(installJobs);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-[var(--bg-0)] relative">
      {/* Floating pill, not an in-flow bar: showing/hiding it never shifts the
          transcript, and it clears the window top instead of hugging it. */}
      {installHolding && (
        <div className="absolute top-3 inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
          <div className="flex items-center gap-2 pl-3 pr-3.5 py-1.5 text-[11px] font-medium bg-[color-mix(in_srgb,var(--bg-2)_90%,transparent)] backdrop-blur border border-[var(--border)] shadow-lg rounded-full max-w-full">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
            <span className="truncate text-[var(--text-secondary)]">{t('installHolding')}{installLabel ? ` · ${installLabel}` : ''}</span>
          </div>
        </div>
      )}
      {health && selectedModel && !dismissedHealthAlerts.has(healthAlertKey)
        && (health.missingReasoning || health.repeatedInterruptions || health.fingerprintChanged) && (
        <ResponseAlert
          key={healthAlertKey}
          health={health}
          model={selectedModel.name || selectedModel.id}
          onDismiss={() => setDismissedHealthAlerts((previous) => new Set(previous).add(healthAlertKey))}
        />
      )}
      <div ref={containerRef} className={`flex-1 min-h-0 overflow-x-hidden ${viewMode === 'work' && messages.length === 0 ? 'overflow-hidden py-0' : 'overflow-y-auto py-6'} ${isNewChat ? 'flex flex-col' : ''} ${suppressEnterAnim ? 'suppress-enter-anim' : ''}`}>
        {isNewChat ? (
          <NewChatHero />
        ) : (
          <div className={`${viewMode === 'work' && messages.length === 0 ? 'work-home-frame h-full max-w-[1560px] px-4 pt-0 pb-0 sm:px-5' : 'max-w-[900px] px-4 sm:px-6'} mx-auto w-full`}>
            {/* Keep the empty Work view inside the same app surface instead of
                letting the dashboard look like a separate page. */}
            {messages.length === 0 && (viewMode === 'work'
              ? <div className="work-home-surface"><EnterpriseDashboard /></div>
              : <AgentHome />)}

        {hasMoreAbove && (
          <div ref={topSentinelRef} className="py-2 text-center text-[11px] text-[var(--text-muted)]">
            <button type="button" onClick={loadEarlier} className="hover:underline cursor-pointer">{t('loadEarlierMessages')}</button>
          </div>
        )}

        {visibleItems.map((item) => {
          if (item.kind === 'msg') {
            const { msg } = item;
            return (
              <Fragment key={item.key}>
                {msg.isSummary ? <ContextSummary message={msg} pending={msg === pendingSummary} /> : <MessageBubble
                  message={msg}
                  isContinuation={item.isContinuation}
                  dimmed={compactedIds.has(msg.id)}
                  editing={editingMessageId === msg.id}
                  onEdit={onEditMessage}
                  onCancelEdit={onCancelEditMessage}
                />}
              </Fragment>
            );
          }
          const { process, proseBubbles } = item;
          const processOpen = expandedProcesses.has(process.startId);
          return (
            <Fragment key={item.key}>
              {proseBubbles.map((member, index) => (
                <MessageBubble
                  key={member.id}
                  message={member}
                  proseOnly
                  isContinuation={index > 0 || item.isContinuation}
                  dimmed={compactedIds.has(member.id)}
                />
              ))}
              <ActivityDisclosure
                process={process}
                open={processOpen}
                content=""
                onToggle={() => setExpandedProcesses((previous) => {
                  const next = new Set(previous);
                  if (next.has(process.startId)) next.delete(process.startId);
                  else next.add(process.startId);
                  return next;
                })}
              />
            </Fragment>
          );
        })}

        {convCost != null && (
          <div className="mt-4 text-center text-[11px] text-[var(--text-muted)]">
            {t('convCostTotal')} {formatUSD(convCost)}
          </div>
        )}

        {isStreaming && activeConversationId && (
          <StreamingReply conversationId={activeConversationId} continues={streamContinues} activityVisible={!!lastMsg && processByMessage.get(lastMsg.id)?.running} onUpdate={scrollToBottom} />
        )}

        {error && (
          <div role="alert" className="mt-3 p-3.5 rounded-xl bg-[color-mix(in_srgb,var(--error)_10%,transparent)] border border-[color-mix(in_srgb,var(--error)_20%,transparent)] text-[var(--error)] text-sm flex items-start justify-between gap-3">
            <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"><strong className="mr-2">ConeCode</strong>{error}</span>
            <button onClick={clearError} className="shrink-0 text-xs underline opacity-70 hover:opacity-100">{t('dismiss')}</button>
          </div>
        )}

        <GithubReleaseProgressCard conversationId={activeConversationId} />
        <div ref={bottomRef} />
        </div>
        )}
      </div>

      {isNewChat && <div className="px-4 pb-2"><GithubReleaseProgressCard conversationId={activeConversationId} /></div>}
      <DiffStatPill key={activeConversationId} />

      <TodoList />

      {!isNewChat && (
        <div hidden={isEditing}>
          <GoalProgressRow key={activeConversationId} />
          <ChatInput />
        </div>
      )}
    </div>
  );
}

export default memo(ChatView);
