import { useWorkspaceStore } from '../../stores';

/**
 * Called by the Electron main process immediately before the window closes.
 * The operation is best-effort so closing the app is never blocked forever if
 * a user is offline or has not configured a GitHub repository.
 */
export async function autoSaveEnterpriseWorkspace(): Promise<void> {
  const rootPath = useWorkspaceStore.getState().rootPath;
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (rootPath && api?.git?.pushProject) {
    // pushProject commits before attempting the network push. If the GitHub
    // CLI is temporarily signed out or offline, the local commit still keeps
    // the user's work safe for the next manual push.
    await api.git.pushProject({ cwd: rootPath, commitChanges: true, message: 'Auto-save workspace before closing ConeCode' }).catch(() => {});
  }
}
