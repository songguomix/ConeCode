import { create } from 'zustand';

// Width of the editor panel (as a % of the editor+chat split) when a file is
// open. Persisted so the user's chosen split survives restarts. Clamped so
// neither panel can be dragged shut.
const EDITOR_WIDTH_KEY = 'conecode.editorWidthPct';
const DEFAULT_EDITOR_WIDTH = 50;
export const clampEditorWidth = (n: number) => Math.min(80, Math.max(20, n));

// Panel sizes (px). Persisted like the editor split; clamped so nothing can be
// dragged shut or blown out.
const SIDEBAR_WIDTH_KEY = 'conecode.sidebarWidthPx';
const DEFAULT_SIDEBAR_WIDTH = 260;
export const clampSidebarWidth = (n: number) => Math.min(480, Math.max(200, n));

const PREVIEW_WIDTH_KEY = 'conecode.previewWidthPx';
const DEFAULT_PREVIEW_WIDTH = 480;
export const clampPreviewWidth = (n: number) => Math.min(720, Math.max(280, n));

const TERMINAL_HEIGHT_KEY = 'conecode.terminalHeightPx';
const DEFAULT_TERMINAL_HEIGHT = 280;
export const clampTerminalHeight = (n: number) => Math.min(640, Math.max(120, n));

function loadNumber(key: string, fallback: number, clamp: (n: number) => number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v > 0) return clamp(v);
  } catch {}
  return fallback;
}

function loadEditorWidth(): number {
  try {
    const v = Number(localStorage.getItem(EDITOR_WIDTH_KEY));
    if (Number.isFinite(v) && v > 0) return clampEditorWidth(v);
  } catch {}
  return DEFAULT_EDITOR_WIDTH;
}

// Sidebar file tree stays open by default so folders remain browsable; the
// choice is remembered so Codex-style chat-first layouts persist across restarts.
const FILE_TREE_OPEN_KEY = 'conecode.fileTreeOpen';

function loadFileTreeOpen(): boolean {
  try {
    const raw = localStorage.getItem(FILE_TREE_OPEN_KEY);
    if (raw == null) return true;
    return raw !== '0';
  } catch {}
  return true;
}

/** The left column shows one of these at a time; both stay mounted. */
export type WorkbenchTab = 'code' | 'preview';

/**
 * Floating panels all occupy the same `fixed left-4 top-[96px]` slot. Opening
 * a second one used to leave both mounted, so the previously opened panel kept
 * painting over the one the user just clicked. Every toggle now closes the
 * others first: the panel you picked is always the one in front.
 */
const FLOATING_PANELS_CLOSED = {
  changedFilesOpen: false,
  reviewOpen: false,
  backgroundOpen: false,
  subAgentsOpen: false,
  worktreesOpen: false,
  remoteOpen: false,
  computerOpen: false,
} as const;


export type ViewMode = 'chat' | 'work';
const VIEW_MODE_KEY = 'conecode.viewMode';
function loadViewMode(): ViewMode {
  try {
    const raw = localStorage.getItem(VIEW_MODE_KEY);
    if (raw === 'work' || raw === 'chat') return raw;
  } catch {}
  return 'chat';
}

interface UIStore {
  viewMode: ViewMode;
  sidebarOpen: boolean;
  projectNames: Record<string, string>;
  saveProjects: (updates: Record<string, string>) => void;
  workProjectPaths: string[];
  settingsOpen: boolean;
  settingsPluginId?: string;
  settingsSection?: string;
  modelSelectorOpen: boolean;
  terminalOpen: boolean;
  changedFilesOpen: boolean;
  reviewOpen: boolean;
  backgroundOpen: boolean;
  subAgentsOpen: boolean;
  worktreesOpen: boolean;
  remoteOpen: boolean;
  previewOpen: boolean;
  computerOpen: boolean;
  workbenchTab: WorkbenchTab;
  /** Editor has unsaved edits — surfaced as a dot on the code tab. */
  editorDirty: boolean;
  inputContent: string;
  editorWidthPct: number;
  /** Resizable panel sizes (px, persisted). */
  sidebarWidthPx: number;
  previewWidthPx: number;
  terminalHeightPx: number;
  /** Sidebar file tree section expanded (persisted). */
  fileTreeOpen: boolean;
  toggleSidebar: () => void;
  toggleFileTree: () => void;
  toggleSettings: () => void;
  openSettings: (section?: string) => void;
  toggleModelSelector: () => void;
  closeModelSelector: () => void;
  toggleTerminal: () => void;
  toggleChangedFiles: () => void;
  closeChangedFiles: () => void;
  toggleReview: () => void;
  closeReview: () => void;
  toggleBackground: () => void;
  closeBackground: () => void;
  toggleSubAgents: () => void;
  closeSubAgents: () => void;
  toggleWorktrees: () => void;
  closeWorktrees: () => void;
  toggleRemote: () => void;
  closeRemote: () => void;
  togglePreview: () => void;
  openPreview: () => void;
  closePreview: () => void;
  toggleComputer: () => void;
  closeComputer: () => void;
  setWorkbenchTab: (tab: WorkbenchTab) => void;
  setEditorDirty: (dirty: boolean) => void;
  setInputContent: (content: string) => void;
  setEditorWidthPct: (pct: number) => void;
  setSidebarWidthPx: (px: number) => void;
  setPreviewWidthPx: (px: number) => void;
  setTerminalHeightPx: (px: number) => void;
  setViewMode: (mode: ViewMode) => void;
}

const PROJECTS_KEY = 'conecode.workProjects';
function loadProjects(): Record<string, string> {
  try {
    const saved = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '{}');
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string] =>
      typeof entry[1] === 'string' && !!entry[1].trim() && /^(?:[A-Za-z]:[\\/]|[\\/])/.test(entry[0])));
  } catch { return {}; }
}
const projects = loadProjects();

export const useUIStore = create<UIStore>((set) => ({
  viewMode: loadViewMode(),
  sidebarOpen: false,
  workProjectPaths: Object.keys(projects),
  projectNames: projects,
  saveProjects: updates => set(state => {
    const projectNames = { ...state.projectNames };
    for (const [path, name] of Object.entries(updates)) {
      if (name) projectNames[path] = name;
      else delete projectNames[path];
    }
    try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(projectNames)); } catch {}
    return { projectNames, workProjectPaths: Object.keys(projectNames) };
  }),
  settingsOpen: false,
  modelSelectorOpen: false,
  terminalOpen: false,
  changedFilesOpen: false,
  reviewOpen: false,
  backgroundOpen: false,
  subAgentsOpen: false,
  worktreesOpen: false,
  remoteOpen: false,
  previewOpen: false,
  computerOpen: false,
  workbenchTab: 'code',
  editorDirty: false,
  inputContent: '',
  editorWidthPct: loadEditorWidth(),
  sidebarWidthPx: loadNumber(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth),
  previewWidthPx: loadNumber(PREVIEW_WIDTH_KEY, DEFAULT_PREVIEW_WIDTH, clampPreviewWidth),
  terminalHeightPx: loadNumber(TERMINAL_HEIGHT_KEY, DEFAULT_TERMINAL_HEIGHT, clampTerminalHeight),
  fileTreeOpen: loadFileTreeOpen(),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  toggleFileTree: () => set((s) => {
    const next = !s.fileTreeOpen;
    try { localStorage.setItem(FILE_TREE_OPEN_KEY, next ? '1' : '0'); } catch {}
    return { fileTreeOpen: next };
  }),
  toggleSettings: () => set((s) => ({ settingsOpen: !s.settingsOpen, settingsPluginId: undefined, settingsSection: undefined })),
  openSettings: (section) => set({ settingsOpen: true, settingsPluginId: undefined, settingsSection: section }),
  toggleModelSelector: () => set((s) => ({ modelSelectorOpen: !s.modelSelectorOpen })),
  closeModelSelector: () => set({ modelSelectorOpen: false }),
  toggleTerminal: () => set((s) => ({ terminalOpen: !s.terminalOpen })),
  toggleChangedFiles: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, changedFilesOpen: !s.changedFilesOpen })),
  closeChangedFiles: () => set({ changedFilesOpen: false }),
  toggleReview: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, reviewOpen: !s.reviewOpen })),
  closeReview: () => set({ reviewOpen: false }),
  toggleBackground: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, backgroundOpen: !s.backgroundOpen })),
  closeBackground: () => set({ backgroundOpen: false }),
  toggleSubAgents: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, subAgentsOpen: !s.subAgentsOpen })),
  closeSubAgents: () => set({ subAgentsOpen: false }),
  toggleWorktrees: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, worktreesOpen: !s.worktreesOpen })),
  closeWorktrees: () => set({ worktreesOpen: false }),
  toggleRemote: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, remoteOpen: !s.remoteOpen })),
  closeRemote: () => set({ remoteOpen: false }),
  // Opening the preview always brings it to the front of the workbench;
  // closing it falls back to the code tab (which may itself be empty).
  togglePreview: () => set((s) => (s.previewOpen
    ? { previewOpen: false, workbenchTab: 'code' as WorkbenchTab }
    : { previewOpen: true, workbenchTab: 'preview' as WorkbenchTab })),
  openPreview: () => set({ previewOpen: true, workbenchTab: 'preview' }),
  closePreview: () => set({ previewOpen: false, workbenchTab: 'code' }),
  toggleComputer: () => set((s) => ({ ...FLOATING_PANELS_CLOSED, computerOpen: !s.computerOpen })),
  closeComputer: () => set({ computerOpen: false }),
  setWorkbenchTab: (tab) => set({ workbenchTab: tab }),
  setEditorDirty: (dirty) => set({ editorDirty: dirty }),
  setInputContent: (content) => set({ inputContent: content }),
  setEditorWidthPct: (pct) => {
    const clamped = clampEditorWidth(pct);
    try { localStorage.setItem(EDITOR_WIDTH_KEY, String(clamped)); } catch {}
    set({ editorWidthPct: clamped });
  },
  setSidebarWidthPx: (px) => {
    const clamped = clampSidebarWidth(px);
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped)); } catch {}
    set({ sidebarWidthPx: clamped });
  },
  setPreviewWidthPx: (px) => {
    const clamped = clampPreviewWidth(px);
    try { localStorage.setItem(PREVIEW_WIDTH_KEY, String(clamped)); } catch {}
    set({ previewWidthPx: clamped });
  },
  setTerminalHeightPx: (px) => {
    const clamped = clampTerminalHeight(px);
    try { localStorage.setItem(TERMINAL_HEIGHT_KEY, String(clamped)); } catch {}
    set({ terminalHeightPx: clamped });
  },
  setViewMode: (mode) => {
    try { localStorage.setItem(VIEW_MODE_KEY, mode); } catch {}
    set({ viewMode: mode });
  },
}));
