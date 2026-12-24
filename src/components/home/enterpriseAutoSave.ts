import { loadEnterpriseState } from './enterpriseStore';
import { buildEnterpriseSnapshot, loadConnectorSettings, pushGithubSnapshot } from './enterpriseConnectors';
import { loadRemoteConfig } from './remoteSync';
import { useWorkspaceStore } from '../../stores';

/**
 * Called by the Electron main process immediately before the window closes.
 * The operation is best-effort so closing the app is never blocked forever if
 * a user is offline or has not configured a GitHub repository.
 */
export async function autoSaveEnterpriseWorkspace(): Promise<void> {
  const settings = loadConnectorSettings();
  const repo = settings.github.repo.trim();
  if (repo) {
    const snapshot = buildEnterpriseSnapshot(loadEnterpriseState(), loadRemoteConfig().email);
    await pushGithubSnapshot(settings.github, snapshot).catch(() => {});
  }

  const rootPath = useWorkspaceStore.getState().rootPath;
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (rootPath && api?.git?.pushProject) {
    const account = await api.githubAccount.status().catch(() => ({ state: 'signed-out' as const }));
    if (account.state === 'signed-in') {
      await api.git.pushProject({ cwd: rootPath, commitChanges: true, message: 'Auto-save workspace before closing ConeCode' }).catch(() => {});
    }
  }
}
