import { useChatStore } from '../../stores/chat.store';
import { useUIStore } from '../../stores/ui.store';
import { useModelStore } from '../../stores/model.store';
import { useWorkspaceStore } from '../../stores/workspace.store';
import { isChatConversation, isUnarchivedConversation, isWorkConversation } from './conversations';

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
 * Creating a project also opens its conversation: `newConversation` reuses a
 * blank Work chat already bound to this folder, or creates the first one.
 * Rejects if the folder could not be mounted so the dialog stays open.
 */
export async function openCreatedProject(path: string): Promise<void> {
  const model = useModelStore.getState().getSelectedModel();
  const chat = useChatStore.getState();
  const id = await chat.newConversation(model?.providerId || '', model?.id || '', path);
  if (useChatStore.getState().activeConversationId !== id
    || useWorkspaceStore.getState().rootPath !== path) {
    throw new Error('Project conversation could not be opened');
  }
}
