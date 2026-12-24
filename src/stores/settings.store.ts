import { create } from 'zustand';

// Preserve write order when several controls are changed quickly. IPC calls can
// finish out of order; serializing snapshots prevents an older settings object
// from overwriting the user's newest choice on disk.
let settingsSaveQueue: Promise<unknown> = Promise.resolve();

// Retain the old settings shape for saved profiles. Execution always uses autoApply.
export type ApprovalMode = 'suggest' | 'autoEdit' | 'fullAuto';

// How the agent asks for tools:
//  - auto:   native function calling when the model advertises it (default)
//  - native: always send tool schemas — for endpoints whose /models list
//            under-reports capabilities (local llama.cpp, vLLM, proxies)
//  - prompt: never send them; use the ```json protocol in the system prompt
export type ToolCallMode = 'auto' | 'native' | 'prompt';

export type SandboxMode = 'off' | 'workspaceWrite';
export type NotificationMode = 'never' | 'background' | 'always';

interface Settings {
  theme: 'light' | 'dark' | 'system';
  language: string;
  sendWithEnter: boolean;
  streamEnabled: boolean;
  defaultProviderId: string | null;
  defaultModelId: string | null;
  autoIncludeFileContext: boolean;
  maxContextFileSize: number;
  approvalMode: ApprovalMode;
  toolCallMode: ToolCallMode;
  sandboxMode: SandboxMode;
  notificationMode: NotificationMode;
  notifyApprovals: boolean;
  preventSleepWhileRunning: boolean;
  /**
   * The user has acknowledged that a custom skill is unreviewed instructions the
   * agent will follow, and that they own the outcome. Asked once, then remembered.
   */
  customSkillsAcknowledged: boolean;
  /** Commands may reach the network. On by default: installs/tests need it. */
  sandboxAllowNetwork: boolean;
  /** Lift the 256K default budget to the model's full declared window. */
  fullContext: boolean;
  /** RSI cost lock: trip the stop condition past the per-episode budget. */
  costLock: boolean;
  /** Per-episode USD budget the RSI loop measures itself against. */
  maxEpisodeCost: number;
  /** Suggest one possible next user message after a completed assistant turn. */
  conversationPredictionEnabled: boolean;
}

interface SettingsStore extends Settings {
  updateSettings: (partial: Partial<Settings>) => void;
  loadSettings: () => Promise<void>;
  saveSettings: () => Promise<void>;
  approvalOverride: ApprovalMode | null;
  /** A saved profile must not be presented as durable after a failed write. */
  settingsSaveError: boolean;
}

// A pre-upgrade profile cannot re-enable questions or disable isolation.
const fixedExecution = {
  approvalMode: 'fullAuto', sandboxMode: 'workspaceWrite', notifyApprovals: false, approvalOverride: null,
} as const;

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  theme: 'system',
  language: 'en',
  sendWithEnter: true,
  streamEnabled: true,
  defaultProviderId: null,
  defaultModelId: null,
  autoIncludeFileContext: true,
  maxContextFileSize: 10000,
  toolCallMode: 'auto',
  notificationMode: 'background',
  preventSleepWhileRunning: true,
  customSkillsAcknowledged: false,
  sandboxAllowNetwork: true,
  fullContext: false,
  costLock: false,
  maxEpisodeCost: 0.5,
  conversationPredictionEnabled: false,
  settingsSaveError: false,

  ...fixedExecution,

  updateSettings: (partial) => {
    set({ ...partial, ...fixedExecution, settingsSaveError: false });
    void get().saveSettings().catch(() => {});
  },

  loadSettings: async () => {
    try {
      const settings = await window.electronAPI.settings.get();
      if (settings) {
        set((state) => ({
          ...state,
          ...settings,
          ...fixedExecution,
          autoIncludeFileContext: settings.autoIncludeFileContext ?? true,
          maxContextFileSize: settings.maxContextFileSize ?? 10000,
          toolCallMode: settings.toolCallMode ?? 'auto',
          notificationMode: settings.notificationMode ?? 'background',
          preventSleepWhileRunning: settings.preventSleepWhileRunning ?? true,
          customSkillsAcknowledged: settings.customSkillsAcknowledged ?? false,
          sandboxAllowNetwork: settings.sandboxAllowNetwork ?? true,
          fullContext: settings.fullContext ?? false,
          costLock: settings.costLock ?? false,
          maxEpisodeCost: settings.maxEpisodeCost ?? 0.5,
          conversationPredictionEnabled: settings.conversationPredictionEnabled === true,
        }));
      }
    } catch {}
  },

  saveSettings: async () => {
    const { theme, language, sendWithEnter, streamEnabled, defaultProviderId, defaultModelId, autoIncludeFileContext, maxContextFileSize, toolCallMode, notificationMode, preventSleepWhileRunning, sandboxAllowNetwork, customSkillsAcknowledged, fullContext, costLock, maxEpisodeCost, conversationPredictionEnabled } = get();
    const snapshot = { theme, language, sendWithEnter, streamEnabled, defaultProviderId, defaultModelId, autoIncludeFileContext, maxContextFileSize, toolCallMode, notificationMode, preventSleepWhileRunning, sandboxAllowNetwork, customSkillsAcknowledged, fullContext, costLock, maxEpisodeCost, conversationPredictionEnabled };
    const save = settingsSaveQueue.then(() => window.electronAPI.settings.update(snapshot));
    // Keep the queue alive after a failed write while still rejecting this call
    // to any explicit caller that wants to surface the error.
    settingsSaveQueue = save.catch(() => undefined);
    try {
      await save;
      set({ settingsSaveError: false });
    } catch (error) {
      set({ settingsSaveError: true });
      throw error;
    }
  },
}));
