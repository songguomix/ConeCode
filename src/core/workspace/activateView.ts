import { useChatStore } from '../../stores/chat.store';
import { useUIStore } from '../../stores/ui.store';
import { useModelStore } from '../../stores/model.store';
import { useWorkspaceStore } from '../../stores/workspace.store';
import { isChatConversation, isUnarchivedConversation, isWorkConversation } from './conversations';
import { canAddRoot, normalizeRoot } from './roots';

export type WorkspaceView = 'chat' | 'work' | 'rsi';
let navigation: Promise<void> = Promise.resolve();

/** Sidebar and phone share one hand-off, so entering a view never creates duplicate blank chats. */
export function activateWorkspaceView(view: WorkspaceView): Promise<void> {
  const next = navigation.catch(() => undefined).then(async () => {
    const chat = useChatStore.getState();
    if (view === 'rsi') { chat.setAgentMode('rsi'); return; }
    const setViewMode = useUIStore.getState().setViewMode;
    if (chat.agentMode === 'rsi') {
      setViewMode(view);
      chat.setAgentMode('standard');
      return;
    }
    const matches = view === 'chat' ? isChatConversation : isWorkConversation;
    const current = chat.conversations.find((c) => c.id === chat.activeConversationId);
    if (current && !current.backgroundTask && matches(current)) { setViewMode(view); return; }
    const existing = chat.conversations.find((c) => !c.backgroundTask && isUnarchivedConversation(c) && matches(c));
    if (existing) { await chat.setActiveConversation(existing.id); return; }
    const root = useWorkspaceStore.getState().rootPath;
    if (view === 'work' && !root) {
      // Binding the selected folder activates Work. Cancellation keeps Chat visible.
      await chat.ensureWorkFolder();
      return;
    }
    const model = useModelStore.getState().getSelectedModel();
    if (view === 'chat') setViewMode('chat');
    await chat.newConversation(model?.providerId || '', model?.id || '', view === 'chat' ? null : root);
  });
  navigation = next;
  return next;
}

/**
 * Creating a project opens ONE conversation whose workspace contains every
 * selected folder: the first is the primary root and the rest are extraRoots.
 * Never creates one conversation per folder (which used to switch through
 * each folder in turn). Rejects if any folder cannot be mounted.
 */
export async function openCreatedProject(pathOrPaths: string | string[]): Promise<void> {
  const requested = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
  const roots: string[] = [];
  for (const raw of requested) {
    const path = normalizeRoot(raw);
    if (path && canAddRoot(path, roots).ok) roots.push(path);
  }
  if (!roots.length) throw new Error('Project folder is required');
  const [primary, ...extras] = roots;

  const model = useModelStore.getState().getSelectedModel();
  const id = await useChatStore.getState().newConversation(model?.providerId || '', model?.id || '', primary, extras);
  if (useChatStore.getState().activeConversationId !== id
    || useWorkspaceStore.getState().rootPath !== primary) {
    throw new Error('Project conversation could not be opened');
  }

  // Reused blank chats may have had cached snapshots with a different extra set;
  // make sure both the mounted workspace and persisted binding hold every root.
  const matchesExtras = (list: string[]) =>
    list.length === extras.length && extras.every((root, index) => list[index] === root);
  const ws = useWorkspaceStore.getState();
  const bound = useChatStore.getState().conversations.find((c) => c.id === id)?.extraRoots ?? [];
  if (!matchesExtras(ws.extraRoots.map((r) => r.path)) || !matchesExtras(bound)) {
    if (useChatStore.getState().activeConversationId !== id || ws.rootPath !== primary) {
      throw new Error('Project workspace could not be mounted');
    }
    const snapshot = await ws.loadSnapshot(primary, extras);
    if (!snapshot || snapshot.extraRoots.length !== extras.length
      || useChatStore.getState().activeConversationId !== id) {
      throw new Error('Project workspace could not be mounted');
    }
    ws.restoreSnapshot(snapshot);
    await useChatStore.getState().setConversationFolder(primary);
  }
}
