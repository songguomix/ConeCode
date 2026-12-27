import { Dock, usePanelLayout } from '../blocks/Controls';
import { record } from '../../stores/blocks.store';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { FiFolder, FiFolderPlus, FiPlus, FiSettings, FiTrash2, FiGlobe, FiEdit3, FiMenu, FiTerminal, FiFileText, FiSmartphone, FiMonitor, FiCpu, FiGrid, FiShield, FiGitBranch, FiLoader, FiMessageSquare, FiBriefcase, FiChevronDown, FiChevronRight, FiClock, FiUsers, FiShare2, FiX, FiZap, FiPackage, FiArchive, FiCornerUpLeft } from 'react-icons/fi';
import { useChatStore, useUIStore, useLanguageStore, usePreviewStore, useComputerStore, useModelStore, useCodeChangesStore, useWorkspaceStore, useAiHighlightsStore, useSettingsStore, LOCALES, type Locale } from '../../stores';
import { useBackgroundStore } from '../../stores/background.store';
import { useDshMarketStore } from '../../stores/dshMarket.store';
import { folderDisplayName, groupConversationsByFolder, groupOpenProjectConversations, isChatConversation, isWorkConversation, isRsiConversation, isUnarchivedConversation } from '../../core/workspace/conversations';
import { rootLabel } from '../../core/workspace/roots';
import { activateWorkspaceView, openCreatedProject } from '../../core/workspace/activateView';
import HandoffPanel from '../handoff/HandoffPanel';
import { mostUrgentDot, type DotKind } from './panelDot';
import { rsiSidebarLayout } from './rsiLayout';
import { ProjectDialog } from './ProjectDialog';
import { indexSidebarChanges } from './sidebarChanges';
import type { Conversation } from '../../types';

function FolderRows({ items, isRunning, activeId, editingId, renderRow }: {
  items: Conversation[];
  isRunning: (conversation: Conversation) => boolean;
  activeId: string | null;
  editingId: string | null;
  renderRow: (conversation: Conversation) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const t = useLanguageStore((s) => s.t);
  const running: Conversation[] = [];
  const visible: Conversation[] = [];
  const older: Conversation[] = [];
  for (const item of items) {
    if (isRunning(item)) running.push(item);
    else if (item.id === activeId || item.id === editingId) visible.push(item);
    else older.push(item);
  }
  if (!running.length && !visible.length && older.length) {
    const latest = older.reduce((a, b) => b.updatedAt > a.updatedAt ? b : a);
    visible.push(latest);
    older.splice(older.indexOf(latest), 1);
  }
  return (
    <>
      {running.map(renderRow)}
      {visible.map(renderRow)}
      {older.length > 0 && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--glass-card)] cursor-pointer">
          {expanded ? <FiChevronDown size={12} className="shrink-0" /> : <FiChevronRight size={12} className="shrink-0" />}
          {t(expanded ? 'homeShowLess' : 'homeShowMore')} · {older.length}
        </button>
      )}
      {expanded && older.map(renderRow)}
    </>
  );
}

interface PanelItem {
  key: string;
  icon: ReactNode;
  label: string;
  open: boolean;
  toggle: () => void;
  /** Live state worth showing even when the panel is closed. */
  dot?: DotKind | null;
}

function StatusDot({ kind, className = '' }: { kind: DotKind; className?: string }) {
  const style: Record<DotKind, string> = {
    'success': 'bg-[var(--success)]',
    'warning-pulse': 'bg-[var(--warning)] animate-pulse',
    'error': 'bg-[var(--error)]',
    'error-pulse': 'bg-[var(--error)] animate-pulse',
  };
  return <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${style[kind]} ${className}`} />;
}

/** Compact timestamp for conversation rows. */
function shortTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function Sidebar() {
  const viewMode = useUIStore((s) => s.viewMode);
  const { ordered } = usePanelLayout();
  const [panelsOpen, setPanelsOpen] = useState(false);
  // The panels menu lives in body coordinates (portal): sidebar width,
  // overflow, or backdrop-blur must never clip or squeeze it. Right-aligned
  // to the button, but clamped into the viewport — at the narrowest sidebar
  // the button sits too far left for a blind right-align (menu would run off
  // the screen's left edge), so it slides right instead of clipping.
  const panelsBtnRef = useRef<HTMLDivElement>(null);
  const [panelsPos, setPanelsPos] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    const anchor = panelsBtnRef.current;
    if (!panelsOpen || !anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const W = 192; // w-48
      const top = r.bottom + 4;
      const left = Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8));
      setPanelsPos((prev) => prev?.top === top && prev.left === left ? prev : { top, left });
    };
    place();
    // The menu button moves with the sidebar while the panel is being resized.
    const observer = new ResizeObserver(place);
    if (anchor.parentElement) observer.observe(anchor.parentElement);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [panelsOpen]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveError, setArchiveError] = useState(false);
  // Collapsed group keys. Default expanded — Codex shows the chats under each
  // mother folder without requiring a click first.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  // String keys are referentially stable across runs with the same members, so
  // token flushes that only rewrite streamingRuns[...].content don't re-render
  // the sidebar. Object.keys() alone allocated a new array every store tick.
  const runningKey = useChatStore((s) => Object.keys(s.streamingRuns).join('\0'));
  const runningConversationIds = useMemo(() => new Set(runningKey ? runningKey.split('\0') : []), [runningKey]);
  const setActiveConversation = useChatStore((s) => s.setActiveConversation);
  const closeFolderGroup = useChatStore((s) => s.closeFolderGroup);
  const setConversationArchived = useChatStore((s) => s.setConversationArchived);
  const deleteConversation = useChatStore((s) => s.deleteConversation);
  const renameConversation = useChatStore((s) => s.renameConversation);
  const newConversation = useChatStore((s) => s.newConversation);
  const newRsiConversation = useChatStore((s) => s.newRsiConversation);
  const agentMode = useChatStore((s) => s.agentMode);
  const selectedModel = useModelStore((s) => s.getSelectedModel());
  const toggleSettings = useUIStore((s) => s.toggleSettings);
  const openMarket = useDshMarketStore((s) => s.openPanel);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const terminalOpen = useUIStore((s) => s.terminalOpen);
  const toggleTerminal = useUIStore((s) => s.toggleTerminal);
  const changedFilesOpen = useUIStore((s) => s.changedFilesOpen);
  const toggleChangedFiles = useUIStore((s) => s.toggleChangedFiles);
  const reviewOpen = useUIStore((s) => s.reviewOpen);
  const toggleReview = useUIStore((s) => s.toggleReview);
  const worktreesOpen = useUIStore((s) => s.worktreesOpen);
  const toggleWorktrees = useUIStore((s) => s.toggleWorktrees);
  const remoteOpen = useUIStore((s) => s.remoteOpen);
  const toggleRemote = useUIStore((s) => s.toggleRemote);
  const previewOpen = useUIStore((s) => s.previewOpen);
  const togglePreview = useUIStore((s) => s.togglePreview);
  const previewState = usePreviewStore((s) => s.state);
  const computerOpen = useUIStore((s) => s.computerOpen);
  const toggleComputer = useUIStore((s) => s.toggleComputer);
  const computerEnabled = useComputerStore((s) => s.enabled);
  const backgroundOpen = useUIStore((s) => s.backgroundOpen);
  const toggleBackground = useUIStore((s) => s.toggleBackground);
  const subAgentsOpen = useUIStore((s) => s.subAgentsOpen);
  const toggleSubAgents = useUIStore((s) => s.toggleSubAgents);
  const { bgRunning, bgUnseen } = useBackgroundStore(useShallow((s) => {
    let bgRunning = false;
    let bgUnseen = 0;
    for (const task of Object.values(s.tasks)) {
      bgRunning ||= task.status === 'running';
      if (task.unseen) bgUnseen++;
    }
    return { bgRunning, bgUnseen };
  }));
  const { locale, setLocale, t } = useLanguageStore();
  const changes = useCodeChangesStore((s) => s.changes);
  const highlightedFiles = useAiHighlightsStore(useShallow((s) =>
    Object.keys(s.lines).filter((path) => s.lines[path].length > 0),
  ));
  const changesByConversation = useMemo(() => indexSidebarChanges(changes, highlightedFiles), [changes, highlightedFiles]);
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const extraRoots = useWorkspaceStore((s) => s.extraRoots);
  const workProjectPaths = useUIStore((s) => s.workProjectPaths);
  const addRootFromDialog = useWorkspaceStore((s) => s.addRootFromDialog);
  const closeRoot = useWorkspaceStore((s) => s.closeRoot);
  const sidebar = rsiSidebarLayout({ agentMode, viewMode });
  const openFolderPaths = useMemo(
    () => [rootPath, ...extraRoots.map((r) => r.path)].filter((p): p is string => !!p),
    [rootPath, extraRoots],
  );
  const sidebarConversations = useMemo(
    () => conversations.filter((conversation) => !conversation.backgroundTask),
    [conversations],
  );
  const unarchivedConversations = useMemo(
    () => sidebarConversations.filter(isUnarchivedConversation),
    [sidebarConversations],
  );
  const archivedConversations = useMemo(
    () => sidebarConversations.filter((c) => !isUnarchivedConversation(c))
      .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)),
    [sidebarConversations],
  );

  const chatConversations = useMemo(
    () => unarchivedConversations.filter(isChatConversation),
    [unarchivedConversations],
  );

  const workConversations = useMemo(
    () => unarchivedConversations.filter(isWorkConversation),
    [unarchivedConversations],
  );

  const rsiConversations = useMemo(
    () => unarchivedConversations.filter(isRsiConversation),
    [unarchivedConversations],
  );

  const workGroups = useMemo(() => {
    // Extra roots belong to the primary folder's multi-root workspace, not
    // standalone sidebar projects of their own.
    const extras = new Set(extraRoots.map((r) => r.path));
    const openGroups = [...(rootPath ? [rootPath] : []), ...workProjectPaths.filter((p) => !extras.has(p))];
    return groupOpenProjectConversations(workConversations, openGroups);
  }, [workConversations, rootPath, extraRoots, workProjectPaths]);

  const rsiGroups = useMemo(
    () => groupConversationsByFolder(rsiConversations, rootPath, openFolderPaths),
    [rsiConversations, rootPath, openFolderPaths],
  );

  // Labels disambiguate against every listed project, closed ones included.
  const groups = sidebar.isRsi ? rsiGroups : workGroups;
  const projectPaths = useMemo(() => groups.map(([path]) => path), [groups]);
  const newChatLabel = t(sidebar.isRsi ? 'rsiConvNew' : 'newChat');
  const addLabel = t(sidebar.isRsi ? 'addFolder' : 'projectCreate');

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Keep every panel in one flat list: the toolbar menu stays compact and
  // live state is not split behind an extra section label.
  const panels: PanelItem[] = [
    { key: 'terminal', icon: <FiTerminal size={15} />, label: t('terminal'), open: terminalOpen, toggle: toggleTerminal },
    { key: 'background', icon: <FiClock size={15} />, label: `${t('backgroundTasks')}${bgUnseen > 0 ? ` · ${bgUnseen}` : ''}`, open: backgroundOpen, toggle: toggleBackground, dot: bgUnseen > 0 ? 'warning-pulse' : bgRunning ? 'success' : null },
    { key: 'subAgents', icon: <FiUsers size={15} />, label: t('subAgents'), open: subAgentsOpen, toggle: toggleSubAgents },
    { key: 'changed', icon: <FiFileText size={15} />, label: t('changedFiles'), open: changedFilesOpen, toggle: toggleChangedFiles },
    { key: 'review', icon: <FiShield size={15} />, label: t('codeReview'), open: reviewOpen, toggle: toggleReview },
    { key: 'preview', icon: <FiMonitor size={15} />, label: t('preview'), open: previewOpen, toggle: togglePreview, dot: previewState === 'starting' ? 'warning-pulse' : previewState === 'error' ? 'error' : null },
    { key: 'worktrees', icon: <FiGitBranch size={15} />, label: t('worktrees'), open: worktreesOpen, toggle: toggleWorktrees },
    { key: 'remote', icon: <FiSmartphone size={15} />, label: t('remoteControl'), open: remoteOpen, toggle: toggleRemote },
    { key: 'computer', icon: <FiCpu size={15} />, label: t('computerControl'), open: computerOpen, toggle: toggleComputer, dot: computerEnabled ? 'error-pulse' : null },
  ];
  // Background activity stays inside the Panels menu.
  const triggerDot = mostUrgentDot(panels.map((p) => p.key === 'background' ? undefined : p.dot));
  const anyPanelOpen = panels.some((p) => p.key !== 'background' && p.open);

  const handleRename = (id: string) => {
    if (editTitle.trim()) {
      renameConversation(id, editTitle.trim());
    }
    setEditingId(null);
  };

  const [folderError, setFolderError] = useState<string | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);

  const expandProject = (path: string) => {
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      next.delete(path);
      next.delete(`rsi:${path}`);
      return next;
    });
  };

  const [creatingProject, setCreatingProject] = useState(false);
  const projectNames = useUIStore(s => s.projectNames);

  const handleCreateProject = async (paths: string[]) => {
    setFolderError(null);
    setProjectBusy(true);
    try {
      await openCreatedProject(paths);
      expandProject(paths[0]);
    } catch (cause) {
      setFolderError(t('projectOperationFailed'));
      throw cause;
    } finally {
      setProjectBusy(false);
    }
  };

  const handleProjectChat = async (openChat: () => Promise<string>) => {
    setFolderError(null);
    setProjectBusy(true);
    try {
      const id = await openChat();
      if (useChatStore.getState().activeConversationId !== id) return;
      const conversation = useChatStore.getState().conversations.find((item) => item.id === id);
      const path = conversation?.rootPath;
      if (!path) return;
      if (useWorkspaceStore.getState().rootPath !== path) throw new Error('Project folder is unavailable');
      expandProject(path);
    } catch {
      setFolderError(t('projectOperationFailed'));
    } finally {
      setProjectBusy(false);
    }
  };

  const handleCloseProject = (path: string) => {
    useUIStore.getState().saveProjects({ [path]: '' });
    if (useWorkspaceStore.getState().allRoots().includes(path)) void closeFolderGroup(path);
  };

  // RSI never lists files: picking a folder is the only workspace action it
  // exposes. Persist the binding so the active RSI chat keeps its folders.
  const handleAddRsiFolder = async () => {
    setFolderError(null);
    try {
      const result = await addRootFromDialog();
      if (result.ok && result.path) expandProject(result.path);
      if (!result.ok && result.reason && result.reason !== 'empty') {
        setFolderError(t(`addFolder_${result.reason}`));
      }
    } catch {
      setFolderError(t('rsiOperationFailed'));
    }
  };

  const handleRemoveRsiFolder = (path: string) => {
    setFolderError(null);
    closeRoot(path);
  };

  const handleSetArchived = async (id: string, archived: boolean) => {
    setArchiveError(false);
    try {
      await setConversationArchived(id, archived);
    } catch {
      setArchiveError(true);
    }
  };

  const isConversationRunning = (conv: Conversation) =>
    runningConversationIds.has(conv.id) || (isRsiConversation(conv) && conv.rsi?.status === 'running');

  const renderConvRow = (conv: typeof conversations[number], isWork = false, isRsi = false) => {
    const isArchived = !isUnarchivedConversation(conv);
    const archiveAction = t(isArchived ? 'restoreConversation' : 'archiveConversation');
    const isRunning = isConversationRunning(conv);
    const isCompleted = isRsi && conv.rsi?.status === 'completed';
    const isFailed = isRsi && conv.rsi?.status === 'failed';
    const changeSummary = isWork && !isRsi ? changesByConversation.get(conv.id) : undefined;
    const openConversation = () => {
      if (editingId === conv.id) return;
      if (isWork && conv.rootPath && !isRsi && !isArchived) {
        setFolderError(null);
        void setActiveConversation(conv.id).then(() => {
          if (useChatStore.getState().activeConversationId === conv.id && useWorkspaceStore.getState().rootPath !== conv.rootPath) {
            setFolderError(t('projectOperationFailed'));
          }
        }).catch(() => setFolderError(t('projectOperationFailed')));
      } else {
        void setActiveConversation(conv.id);
      }
    };

    const dotClass = isRunning
      ? 'bg-[var(--accent)] animate-pulse'
      : isCompleted
        ? 'bg-[var(--success)]'
        : isFailed
          ? 'bg-[var(--error)]'
          : activeConversationId === conv.id
            ? 'bg-[var(--accent)]'
            : 'bg-[var(--border)]';

    return (
      <div key={conv.id}
        role="button" tabIndex={editingId === conv.id ? -1 : 0}
        aria-current={activeConversationId === conv.id ? 'page' : undefined}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || editingId === conv.id || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          openConversation();
        }}
        onClick={openConversation}
        className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-[13px] transition-all min-w-0 ${
          activeConversationId === conv.id
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium border border-[var(--accent-border)]'
            : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--glass-card)_60%,transparent)] hover:text-[var(--text-primary)] border border-transparent'
        }`}>
        {editingId === conv.id ? (
          <input
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={() => handleRename(conv.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing) handleRename(conv.id);
              if (e.key === 'Escape') setEditingId(null);
            }}
            className="flex-1 min-w-0 bg-[var(--bg-2)] border border-[var(--accent)] rounded-lg px-2 py-0.5 text-sm outline-none"
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`shrink-0 w-1.5 h-1.5 rounded-full ${dotClass}`} />
              <span className="truncate">{conv.title}</span>
              {isRsi && (
                <span className="shrink-0 px-1 py-0.2 rounded text-[9px] font-semibold bg-[color-mix(in_srgb,var(--accent)_15%,transparent)] text-[var(--accent)] leading-tight">
                  RSI
                </span>
              )}
              {changeSummary?.hasAiChanges && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)] shrink-0" title={t('aiChanges')} />
              )}
              {isRunning && (
                <FiLoader size={11} className="shrink-0 text-[var(--accent)] animate-spin" />
              )}
              {isRsi && (
                <span className="ml-auto shrink-0 text-[10px] text-[var(--text-muted)] font-mono">
                  {shortTime(conv.updatedAt)}
                </span>
              )}
            </div>
            {isArchived && conv.rootPath ? (
              <div className="mt-0.5 truncate text-[10px] font-normal text-[var(--text-muted)]" title={conv.rootPath}>
                {folderDisplayName(conv.rootPath)}
              </div>
            ) : changeSummary && changeSummary.fileNames.length > 0 && (
              <div className="mt-0.5 truncate text-[10px] font-normal text-[var(--text-muted)]">
                {changeSummary.fileNames.join(', ')}
              </div>
            )}
          </div>
        )}
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
          <button onClick={(e) => { e.stopPropagation(); setEditingId(conv.id); setEditTitle(conv.title); }}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-4)] cursor-pointer transition-colors"
            title={t('rename')}>
            <FiEdit3 size={12} />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); void handleSetArchived(conv.id, !isArchived); }}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-4)] cursor-pointer transition-colors"
            aria-label={`${archiveAction} · ${conv.title}`}
            title={archiveAction}
          >
            {isArchived ? <FiCornerUpLeft size={12} /> : <FiArchive size={12} />}
          </button>
          <button onClick={(e) => { e.stopPropagation(); void deleteConversation(conv.id); }}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--bg-4)] cursor-pointer transition-colors"
            title={t('delete')}>
            <FiTrash2 size={12} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="workbench-sidebar w-full h-full flex flex-col bg-[var(--glass-surface)] backdrop-blur-3xl border-r border-[var(--glass-border)] min-h-0 relative">
      {/* Clean drag spacer for macOS traffic lights with no corner badge */}
      <div className="h-[44px] shrink-0" style={{ WebkitAppRegion: 'drag' } as any} />
      {/* Toolbar — the row itself drags the window; buttons opt out. */}
      <div className="flex items-center gap-1.5 px-3 pb-2.5 shrink-0" style={{ WebkitAppRegion: 'drag' } as any}>
        <button onClick={toggleSidebar} aria-label={t('toggleSidebar')} title={t('toggleSidebar')}
          style={{ WebkitAppRegion: 'no-drag' } as any}
          className="w-8 h-8 rounded-xl flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] hover:shadow-2xs border border-transparent hover:border-[var(--glass-border)] transition-all cursor-pointer">
          <FiMenu size={16} />
        </button>
        <div className="flex-1" />

        <button onClick={() => void openMarket()}
          style={{ WebkitAppRegion: 'no-drag' } as any}
          className="w-8 h-8 rounded-xl flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] hover:shadow-2xs border border-transparent hover:border-[var(--glass-border)] transition-all cursor-pointer"
          title={t('pluginMarket')}
          aria-label={t('pluginMarket')}>
          <FiPackage size={15} />
        </button>

        <div ref={panelsBtnRef} className="relative" style={{ WebkitAppRegion: 'no-drag' } as any}>
          <button onClick={() => setPanelsOpen(!panelsOpen)}
            className={`relative w-8 h-8 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
              panelsOpen || anyPanelOpen
                ? 'text-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs border border-[color-mix(in_srgb,var(--accent)_30%,transparent)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] border border-transparent hover:border-[var(--glass-border)]'
            }`}
            title={t('panels')}
            aria-haspopup="menu"
            aria-expanded={panelsOpen}>
            <FiGrid size={15} />
            {triggerDot && <StatusDot kind={triggerDot} className="absolute top-1 right-1" />}
          </button>
          {panelsOpen && panelsPos && createPortal(
            <>
              <div className="fixed inset-0 z-40" onClick={() => setPanelsOpen(false)} />
              <div role="menu"
                className="fixed w-48 bg-[var(--glass-surface)] backdrop-blur-2xl border border-[var(--glass-border)] rounded-2xl shadow-2xl z-50 overflow-hidden py-1.5 anim-menu ring-1 ring-black/5 dark:ring-white/10"
                style={{ top: panelsPos.top, left: panelsPos.left, maxHeight: `calc(100dvh - ${panelsPos.top + 8}px)`, overflowY: 'auto' }}>
                {ordered(panels).map((p) => (
                  <button key={p.key} role="menuitem" aria-pressed={p.open}
                    onClick={(e) => { if (e.isTrusted && !p.open) record(p.key, 'opens'); p.toggle(); setPanelsOpen(false); }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] transition-colors cursor-pointer ${
                      p.open ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-3)_60%,transparent)] hover:text-[var(--text-primary)]'
                    }`}>
                    {p.icon}
                    <span className="flex-1 text-left truncate">{p.label}</span>
                    {p.dot && <StatusDot kind={p.dot} />}
                  </button>
                ))}
              </div>
            </>,
            document.body,
          )}
        </div>

        {!sidebar.isRsi && viewMode === 'chat' && (
          <button onClick={() => void newConversation(selectedModel?.providerId || '', selectedModel?.id || '', null)}
          style={{ WebkitAppRegion: 'no-drag' } as any}
          className="w-8 h-8 rounded-xl flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] hover:shadow-2xs border border-transparent hover:border-[var(--glass-border)] transition-all cursor-pointer"
          title={t('newChat')}>
          <FiPlus size={16} />
        </button>
        )}
        <button onClick={() => setHandoffOpen(true)}
          style={{ WebkitAppRegion: 'no-drag' } as any}
          className="w-8 h-8 rounded-xl flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] hover:shadow-2xs border border-transparent hover:border-[var(--glass-border)] transition-all cursor-pointer"
          title={t('handoffButton')}>
          <FiShare2 size={15} />
        </button>
      </div>

      <Dock zone="top" items={panels} />
      <div className="flex-1 flex flex-col min-h-0 px-2 min-w-0 overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <div className="px-1 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {sidebar.showProjects ? <span>{t('sidebarProjects')}</span> : (
                <>
                  <FiMessageSquare size={10} className="text-[var(--accent)]" />
                  <span>{t('conversations')}</span>
                  <span>· {chatConversations.length}</span>
                </>
              )}
            </div>
            {sidebar.showProjects && (
              <button type="button" aria-label={addLabel} title={addLabel}
                onClick={sidebar.isRsi ? handleAddRsiFolder : () => { setFolderError(null); setCreatingProject(true); }}
                className="grid size-8 place-items-center rounded-lg hover:bg-[var(--bg-3)] hover:text-[var(--text-primary)]">
                <FiFolderPlus size={16} />
              </button>
            )}
          </div>
          {creatingProject && <ProjectDialog multiple onClose={() => setCreatingProject(false)} onCreated={handleCreateProject} />}
          {folderError && <div role="alert" className="p-2 text-xs text-[var(--error)]">{folderError}</div>}

          {archiveError && (
            <div role="alert" className="px-2 py-1.5 text-xs text-[var(--error)]">{t('conversationArchiveFailed')}</div>
          )}
          {archivedConversations.length > 0 && (
            <div className="mb-1">
              <button
                className="w-full flex items-center gap-1.5 px-2 py-1.5 text-left text-[11px] font-medium text-[var(--text-muted)] rounded-lg hover:text-[var(--text-primary)] hover:bg-[var(--glass-card)]"
                aria-expanded={archiveOpen}
                aria-controls="sidebar-conversation-archive"
                onClick={() => setArchiveOpen(!archiveOpen)}
              >
                {archiveOpen ? <FiChevronDown size={11} className="shrink-0" /> : <FiChevronRight size={11} className="shrink-0" />}
                <FiArchive size={12} />
                <span className="truncate">{t('archivedConversations')}</span>
                <span className="ml-auto">{archivedConversations.length}</span>
              </button>
              {archiveOpen && (
                <div id="sidebar-conversation-archive" className="space-y-0.5 ml-3 pl-2 border-l border-[var(--border)]">
                  {archivedConversations.map((conv) => renderConvRow(conv, isWorkConversation(conv), isRsiConversation(conv)))}
                </div>
              )}
            </div>
          )}

          {!sidebar.showProjects ? (
            <div className="space-y-0.5 mt-1">
              {chatConversations.map((conv) => renderConvRow(conv, false, false))}
              {chatConversations.length === 0 && (
                <p className="px-2 py-3 text-[11px] text-[var(--text-muted)] text-center">{t('chatConvEmpty')}</p>
              )}
            </div>
          ) : (
            <div className="space-y-2.5 mt-1">
              {sidebar.isRsi && !groups.length && (
                <p className="px-2 py-3 text-[11px] text-[var(--text-muted)] text-center">{t('rsiConvEmpty')}</p>
              )}
              {groups.map(([folderKey, items]) => {
                const groupKey = sidebar.isRsi ? `rsi:${folderKey}` : folderKey;
                const collapsed = collapsedGroups.has(groupKey);
                const label = folderKey ? projectNames[folderKey] || rootLabel(folderKey, projectPaths) : t(sidebar.isRsi ? 'unbound' : 'sidebarNoProject');
                const isOpen = openFolderPaths.includes(folderKey);
                const isCurrent = folderKey === rootPath;
                return (
                  <div key={groupKey} className="min-w-0">
                    <div className={`group flex items-center gap-0.5 px-1 py-1 rounded-lg hover:bg-[var(--glass-card)] ${
                      isCurrent ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`}>
                      <button onClick={() => toggleGroup(groupKey)} title={folderKey || label}
                        aria-expanded={!collapsed} aria-current={isCurrent ? 'true' : undefined}
                        className={`flex flex-1 min-w-0 items-center gap-1.5 px-1 py-1 text-left text-[12px] font-medium ${
                          isOpen ? 'hover:text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}`}>
                        {collapsed ? <FiChevronRight size={12} className="shrink-0" /> : <FiChevronDown size={12} className="shrink-0" />}
                        <FiFolder size={14} className="shrink-0" />
                        <span className="truncate" title={folderKey}>{label}</span>
                      </button>
                      {folderKey && (
                        <button onClick={() => void handleProjectChat(() => sidebar.isRsi
                          ? newRsiConversation(selectedModel?.providerId || '', selectedModel?.id || '', folderKey)
                          : newConversation(selectedModel?.providerId || '', selectedModel?.id || '', folderKey,
                            folderKey === rootPath ? extraRoots.map((r) => r.path) : undefined))} disabled={projectBusy}
                          aria-label={`${newChatLabel} · ${label}`} title={newChatLabel}
                          className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-3)] disabled:opacity-50 cursor-pointer">
                          <FiPlus size={13} />
                        </button>
                      )}
                      {(isOpen || (!sidebar.isRsi && workProjectPaths.includes(folderKey))) && (
                        <button onClick={() => sidebar.isRsi ? handleRemoveRsiFolder(folderKey) : handleCloseProject(folderKey)} disabled={projectBusy}
                          aria-label={`${t('closeFolder')} · ${label}`} title={t('closeFolder')}
                          className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-3)] disabled:opacity-50 cursor-pointer">
                          <FiX size={13} />
                        </button>
                      )}
                    </div>
                    {!collapsed && (
                      <div className="ml-3 pl-2 border-l border-[var(--border)] mt-0.5 space-y-0.5">
                        <FolderRows items={items} isRunning={isConversationRunning} activeId={activeConversationId}
                          editingId={editingId} renderRow={(conv) => renderConvRow(conv, true, sidebar.isRsi)} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

      </div>

      <Dock zone="bottom" items={panels} />
      <div className="p-2.5 border-t border-[var(--glass-border)] bg-[color-mix(in_srgb,var(--glass-subtle)_30%,transparent)]">
        <div className="flex items-center gap-1.5">
          {/* Chat / Work / RSI capsule pill */}
          <div className="flex-1 flex items-center p-0.5 rounded-xl bg-[color-mix(in_srgb,var(--bg-2)_80%,transparent)] border border-[var(--glass-border)] shadow-2xs">
            <button
              onClick={() => { void activateWorkspaceView('chat'); }}
              className={`flex-1 min-w-0 flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg text-[12px] font-medium transition-all cursor-pointer ${
                viewMode === 'chat' && agentMode !== 'rsi'
                  ? 'bg-[var(--glass-card)] text-[var(--accent)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
              title={t('chat')}
            >
              <FiMessageSquare size={12} className={viewMode === 'chat' && agentMode !== 'rsi' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'} />
              <span>{t('chat')}</span>
            </button>
            <button
              onClick={() => { void activateWorkspaceView('work'); }}
              className={`flex-1 min-w-0 flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg text-[12px] font-medium transition-all cursor-pointer ${
                viewMode === 'work' && agentMode !== 'rsi'
                  ? 'bg-[var(--glass-card)] text-[var(--accent)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
              title={t('work')}
            >
              <FiBriefcase size={12} className={viewMode === 'work' && agentMode !== 'rsi' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'} />
              <span>{t('work')}</span>
            </button>
            <button
              onClick={() => { void activateWorkspaceView('rsi'); }}
              className={`flex-1 min-w-0 flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg text-[12px] font-medium transition-all cursor-pointer ${
                agentMode === 'rsi'
                  ? 'bg-[var(--glass-card)] text-[var(--accent)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
              title={t('rsiTitle')}
            >
              <FiZap size={12} className={agentMode === 'rsi' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'} />
              <span>RSI</span>
            </button>
          </div>

          {/* Settings button */}
          <button
            onClick={toggleSettings}
            className="w-8 h-8 rounded-xl flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--glass-card)] hover:text-[var(--text-primary)] border border-transparent hover:border-[var(--glass-border)] transition-all shadow-2xs shrink-0 cursor-pointer"
            title={t('settings')}
          >
            <FiSettings size={15} />
          </button>
        </div>
      </div>
      {handoffOpen && <HandoffPanel onClose={() => setHandoffOpen(false)} />}
    </div>
  );
}

export default memo(Sidebar);
