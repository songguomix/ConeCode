import { createDomainLookup, reviewSearch, testVirusTotalKey } from './aegis';
import { publishGithubRelease, type ReleaseOptions } from './githubRelease';
import { checkPullRequests, getReplyThread, listReplyThreads, mergePullRequest, postReply, pullBotTasks } from './githubReply';
import { createGithubAuth } from './githubAuth';
import { commitLocalGithubProject, createGithubBranch, listGithubBranches, listGithubRemoteBranches, pullGithubProject, pushGithubProject } from './githubProject';
import type { GithubCommitLocalOptions, GithubCreateBranchOptions, GithubPullOptions, GithubPushOptions, GithubRemoteOptions } from '../src/types/github.types';
import { DshMarketService } from './dsh-market/market-service';
import { registerDshMarketIpc } from './dsh-market/ipc';
import { registerUpdateIpc } from './updates/ipc';
import { registerEnterpriseRemoteIpc } from './enterpriseRemote';
import { isDshChatServer } from '../src/core/dsh-market/naming';
import { sniffImageMime } from './imageMime';
import { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell, Notification, powerSaveBlocker, desktopCapturer, screen, systemPreferences, globalShortcut, nativeImage, safeStorage, net } from 'electron';
import path from 'path';
import fs from 'fs';
import { exec, spawn, execSync } from 'child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'os';
import { CredentialVault, type CredentialInput } from './credentialVault';
import { providerRepo } from '../src/core/storage/repositories/provider.repo';
import { modelRepo } from '../src/core/storage/repositories/model.repo';
import { ConversationStorageClient } from './conversation-storage-client';
import { ProviderRegistry } from '../src/core/providers/registry';
import { FreeAdapter, FREE_PROVIDER, FREE_PROVIDER_ID } from '../src/core/providers/free.adapter';
import { applyRecordedUsage, applyServerResetTo, hydrateRecords } from '../src/core/providers/freeUsage';
import { terminalShell, TerminalTextStream } from './terminal';
import { configureStorageDirectory, readJSON, writeJSON } from '../src/core/storage/database';
import { FileMemory2Store } from './memory2.store';
import { DriveMemoryStore } from './memory-drive';
import { mcpManager, type McpServerConfig } from '../src/core/mcp/client';
import {
  resolveAgentCommand, looksLikeSandboxDenial, SANDBOX_DENIAL_HINT,
  type SandboxMode,
} from '../src/core/exec/sandbox';
import { parseSkill, isSafeSkillId, SKILL_FILE } from '../src/core/skills/skills';
import { readSkillPackage } from './skillPackage';
import { searchFiles, findFiles } from './fssearch';
import {
  normalizeWebUrl, htmlToText, formatCompactResults,
  looksLikeJsShell, createTtlCache, parseResultRef, resolveSearchRef,
  saveSearchRefs, MAX_SEARCH_RESULTS,
} from '../src/core/browser/policy';
import {
  browserSearch, browserRead, browserNavigate, browserSnapshot,
  browserClick, browserFill, browserEval, browserHistory,
  hasBrowserSession, closeBrowserUse,
} from '../src/core/browser/use';
import { remoteServer } from './remote/server';
import { startTunnel, stopTunnel } from './remote/tunnel';
import { previewManager, detectPreview } from './preview/devserver';
import { computerController } from './computer/controller';
import { ComputerPreviewWindow } from './computer/preview-window';
import { requestScreenRecordingAccess } from './screen-recording';
import { migrateStaleMacPermissionsOnce } from './tcc-migration';
import type { ProviderConfig } from '../src/types';

// The official relay follows the desktop system proxy and PAC settings.
const providerRegistry = new ProviderRegistry((url, init) =>
  net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
);

let mainWindow: BrowserWindow | null = null;
let accountAuthServer: http.Server | null = null;
let accountAuthTimer: ReturnType<typeof setTimeout> | null = null;

async function beginAccountAuth(): Promise<{ ok: boolean; token?: string; user?: unknown; error?: string }> {
  if (accountAuthServer) return { ok: false, error: '账号授权已经在进行中，请先完成浏览器登录' };
  const state = crypto.randomBytes(18).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const baseUrl = 'https://account.agibase.dev';
  return await new Promise((resolve) => {
    const finish = (result: { ok: boolean; token?: string; user?: unknown; error?: string }) => {
      if (accountAuthTimer) clearTimeout(accountAuthTimer);
      accountAuthTimer = null;
      const server = accountAuthServer;
      accountAuthServer = null;
      server?.close();
      resolve(result);
    };
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname !== '/callback') { res.writeHead(404); res.end('Not found'); return; }
        if (url.searchParams.get('state') !== state) { res.writeHead(400); res.end('Invalid state'); finish({ ok: false, error: '桌面授权状态无效' }); return; }
        const code = url.searchParams.get('code') || '';
        if (!code) { res.writeHead(400); res.end('Missing code'); finish({ ok: false, error: '没有收到授权码' }); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>ConeCode</title><p>授权已收到，请返回 ConeCode 桌面软件。</p>');
        const response = await fetch(`${baseUrl}/api/auth/exchange`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ code, code_verifier: codeVerifier }), signal: AbortSignal.timeout(30_000) });
        const data = await response.json().catch(() => ({}));
        finish(response.ok && data?.ok && typeof data.token === 'string' ? { ok: true, token: data.token, user: data.user } : { ok: false, error: data?.error || '桌面端授权失败' });
      } catch (error) {
        try { res.writeHead(500); res.end('Authorization failed'); } catch {}
        finish({ ok: false, error: error instanceof Error ? error.message : '桌面端授权失败' });
      }
    });
    accountAuthServer = server;
    server.once('error', (error) => finish({ ok: false, error: error instanceof Error ? error.message : '无法启动授权回调' }));
    server.listen(0, '127.0.0.1', async () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      if (!port) { finish({ ok: false, error: '无法创建授权回调地址' }); return; }
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const authUrl = new URL(`${baseUrl}/`);
      authUrl.searchParams.set('authorize', '1');
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      try {
        await shell.openExternal(authUrl.toString());
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : '无法打开 account.agibase.dev' });
      }
    });
    accountAuthTimer = setTimeout(() => finish({ ok: false, error: '桌面端授权超时，请重试' }), 5 * 60_000);
  });
}
let enterpriseCloseInFlight = false;
let allowEnterpriseWindowClose = false;
let enterpriseCloseTimer: ReturnType<typeof setTimeout> | null = null;
let historyStorage: ConversationStorageClient | undefined;
let waitingForHistory = false;
const computerPreview = new ComputerPreviewWindow({
  createWindow: (options) => new BrowserWindow(options),
  getMainWindow: () => mainWindow,
  getStatus: () => computerController.status(),
  act: (req) => computerController.act(req),
  screenshot: (revision) => computerController.screenshot(revision),
  getWorkArea: () => screen.getDisplayMatching(mainWindow?.getBounds() ?? screen.getPrimaryDisplay().bounds).workArea,
  preloadPath: path.join(__dirname, 'computer-preview-preload.js'),
  indexFile: path.join(__dirname, '../dist/index.html'),
  devServerUrl: process.env.VITE_DEV_SERVER_URL,
});
let dshMarketService: DshMarketService | null = null;
/** Currently registered global screenshot hotkey (main-side, so it outlives renderer reloads). */
let screenshotAccelerator: string | null = null;

// Memory 2.0: created lazily because `app.getPath('userData')` is only valid
// after the app is ready. Legacy memory.json lives one directory above this.
let memory2Disk: FileMemory2Store | null = null;
let memoryDriveDisk: DriveMemoryStore | null = null;
let memory2RootPath: string | null = null;

function memorySecretCodec() {
  return safeStorage.isEncryptionAvailable()
    ? {
        encrypt: (plain: string) => safeStorage.encryptString(plain).toString('base64'),
        decrypt: (cipher: string) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
      }
    : undefined;
}

/**
 * Read only the public Desktop OAuth client ID from an approved package
 * resource. Client secrets are deliberately ignored here and must never be
 * shipped in the application bundle.
 */
function packagedGoogleDriveClientId(): string {
  const candidates = [
    path.join(process.resourcesPath, 'google-drive-client.json'),
  ];
  try { candidates.push(path.join(app.getAppPath(), 'resources', 'google-drive-client.json')); } catch { /* app not ready */ }
  for (const filename of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (typeof raw?.clientId === 'string' && raw.clientId.trim()) return raw.clientId.trim();
    } catch { /* optional resource is absent or malformed */ }
  }
  return '';
}

function memory2Store(): FileMemory2Store {
  if (!memory2Disk) {
    memory2Disk = new FileMemory2Store(
      path.join(app.getPath('userData'), 'data', 'memory2'),
      os.homedir(),
      memorySecretCodec(),
    );
  }
  return memory2Disk;
}

function memoryDriveStore(): DriveMemoryStore {
  if (!memoryDriveDisk) {
    memoryDriveDisk = new DriveMemoryStore({
      dataDir: path.join(app.getPath('userData'), 'data', 'memory2'),
      secrets: memorySecretCodec(),
      openExternal: (url) => shell.openExternal(url),
      redirectPort: Number(process.env.GOOGLE_DRIVE_REDIRECT_PORT) || 0,
      publicClientId: packagedGoogleDriveClientId(),
    });
  }
  return memoryDriveDisk;
}

function getDshMarketService(): DshMarketService {
  if (!dshMarketService) {
    dshMarketService = new DshMarketService({
      rootDir: path.join(app.getPath('userData'), 'dsh-market'),
      appPath: app.getAppPath(),
      versions: {
        app: app.getVersion(),
        electron: process.versions.electron || 'unknown',
        chrome: process.versions.chrome,
      },
      emit: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('dsh-market:event', event);
      },
    });
  }
  return dshMarketService;
}

function getScreenshotDisplay(): Electron.Display {
  try {
    const point = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(point) || screen.getPrimaryDisplay();
  } catch {
    return screen.getPrimaryDisplay();
  }
}

const ENTERPRISE_ACCOUNT_TOKEN_FILE = 'enterprise-account-token.json';
const ENTERPRISE_E2E_PASSPHRASE_FILE = 'enterprise-e2e-passphrase.json';

function secureAccountStorageAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
    && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
}

function readEnterpriseAccountToken(): string {
  const cipher = readJSON(ENTERPRISE_ACCOUNT_TOKEN_FILE, '');
  if (!cipher || typeof cipher !== 'string' || !secureAccountStorageAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
  } catch {
    return '';
  }
}

function writeEnterpriseAccountToken(token: string): boolean {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (cleanToken && !secureAccountStorageAvailable()) return false;
  writeJSON(
    ENTERPRISE_ACCOUNT_TOKEN_FILE,
    cleanToken ? safeStorage.encryptString(cleanToken).toString('base64') : '',
  );
  return true;
}

function readEnterpriseE2EPassphrase(): string {
  const cipher = readJSON(ENTERPRISE_E2E_PASSPHRASE_FILE, '');
  if (!cipher || typeof cipher !== 'string' || !secureAccountStorageAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
  } catch {
    return '';
  }
}

function writeEnterpriseE2EPassphrase(passphrase: string): boolean {
  const clean = typeof passphrase === 'string' ? passphrase : '';
  if (clean && (clean.length < 12 || !secureAccountStorageAvailable())) return false;
  writeJSON(
    ENTERPRISE_E2E_PASSPHRASE_FILE,
    clean ? safeStorage.encryptString(clean).toString('base64') : '',
  );
  return true;
}

type ScreenCapture = { dataUrl: string; width: number; height: number };
type ScreenCaptureError = { error: string; needsPermission?: string };

/**
 * Chromium's capture path. Tries full-res first, then progressively smaller:
 * oversized thumbnails are a known cause of empty captures on some GPUs.
 */
async function captureDisplayThumbnail(display: Electron.Display): Promise<ScreenCapture | null> {
  const scale = display.scaleFactor || 1;
  const fullW = Math.round(display.bounds.width * scale);
  const fullH = Math.round(display.bounds.height * scale);
  const attempts = [
    { width: fullW, height: fullH },
    { width: 1920, height: Math.max(1, Math.round((1920 * fullH) / Math.max(1, fullW))) },
    { width: display.bounds.width, height: display.bounds.height },
  ];
  for (const thumbnailSize of attempts) {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
      const matched = sources.find((s) => s.display_id === String(display.id));
      const ordered = matched ? [matched, ...sources.filter((s) => s !== matched)] : sources;
      for (const source of ordered) {
        if (source.thumbnail.isEmpty()) continue;
        const size = source.thumbnail.getSize();
        if (size.width === 0 || size.height === 0) continue;
        return { dataUrl: source.thumbnail.toDataURL(), width: size.width, height: size.height };
      }
    } catch (err) {
      console.error('screenshot:capture attempt failed', thumbnailSize, err);
    }
  }
  return null;
}

function captureFailure(): ScreenCaptureError {
  let granted = true;
  try {
    granted = process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted';
  } catch {}
  return granted ? { error: 'empty' } : { error: 'permission', needsPermission: 'screenRecording' };
}

/** First non-empty result wins; failures and late losers are absorbed. */
function firstCapture(...attempts: Promise<ScreenCapture | null>[]): Promise<ScreenCapture | null> {
  return new Promise((resolve) => {
    let pending = attempts.length;
    let settled = false;
    const miss = () => {
      if (settled) return;
      pending -= 1;
      if (pending === 0) resolve(null);
    };
    for (const attempt of attempts) {
      attempt.then((result) => {
        if (settled) return;
        if (result) {
          settled = true;
          resolve(result);
          return;
        }
        miss();
      }, miss);
    }
  });
}

/**
 * Capture pixels from the active display.
 * Returns pixels, or { error } — pixels (not the media-status string) are
 * the ground truth, because the status API can stay stale after a grant.
 * On macOS the Chromium and native paths run in parallel so the overlay can
 * open as soon as either one produces usable pixels.
 */
async function captureScreenOnce(targetDisplay?: Electron.Display): Promise<ScreenCapture | ScreenCaptureError> {
  const display = targetDisplay || getScreenshotDisplay();
  const chromium = captureDisplayThumbnail(display);
  // A granted macOS TCC permission is not always reflected immediately in
  // desktopCapturer. The native tool uses the same system permission and is
  // usually much faster on Retina displays, so race both instead of waiting
  // for Chromium to fail first.
  const native = process.platform === 'darwin' ? captureMacScreenFallback(display) : Promise.resolve(null);
  const cap = await firstCapture(chromium, native);
  if (cap) return cap;
  return captureFailure();
}

// ---- WeChat-style system overlay -------------------------------------------
// The annotation UI lives in its own fullscreen transparent window covering
// the whole display — NOT inside the app window. The window is created and
// warmed up in the background at launch, then reused for every shot: no
// BrowserWindow construction or page-load wait in the hot path.
let shotOverlay: BrowserWindow | null = null;
let shotImage: ScreenCapture | null = null;
let shotSession = 0;
/** True when begin() hid the main window (so finish/cancel know to reshow). */
let shotHidMain = false;
let shotOverlayLoaded = false;
let shotOverlayLoading: Promise<void> | null = null;
/** A capture is between hotkey and overlay reveal; ignore repeat triggers. */
let shotStarting = false;
/** Renderer handshake: show the window only after the image has decoded. */
let shotReady: { session: number; resolve: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function reshowMainAfterShot(): void {
  if (shotHidMain) {
    shotHidMain = false;
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
  }
}

// Keep the macOS input method's candidate window above the annotation editor.
const shotWindowLevel = process.platform === 'darwin' ? 'floating' : 'screen-saver';

function ensureShotOverlay(): BrowserWindow {
  if (shotOverlay && !shotOverlay.isDestroyed()) return shotOverlay;
  const display = screen.getPrimaryDisplay();
  const b = display.bounds;
  const win = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    enableLargerThanScreen: true,
    roundedCorners: false,
    // macOS: the first drag must select, not just raise the app.
    acceptFirstMouse: true,
    title: 'ConeCode Screenshot',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      // The window is hidden while it decodes the capture and paints the
      // first frame; throttling would delay that until after show().
      backgroundThrottling: false,
    },
  });
  shotOverlay = win;
  win.setBounds(b);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setAlwaysOnTop(true, shotWindowLevel);
  shotOverlayLoaded = false;
  shotOverlayLoading = new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      shotOverlayLoaded = true;
      resolve();
    };
    win.webContents.once('did-finish-load', finish);
    win.webContents.once('did-fail-load', finish);
    setTimeout(finish, 3000);
  });
  const distPath = path.join(__dirname, '../dist/index.html');
  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(`${process.env.VITE_DEV_SERVER_URL}#screenshot`);
  } else if (fs.existsSync(distPath)) {
    void win.loadFile(distPath, { hash: 'screenshot' });
  } else {
    void win.loadURL('http://localhost:5173/#screenshot');
  }
  win.on('closed', () => {
    if (shotOverlay === win) shotOverlay = null;
    shotOverlayLoaded = false;
    shotOverlayLoading = null;
    shotImage = null;
    if (shotReady) {
      clearTimeout(shotReady.timer);
      shotReady = null;
    }
    reshowMainAfterShot();
  });
  // A renderer crash (GPU reset, etc.) must not leave a permanently blank
  // pre-warmed window: drop it and recreate on the next shot.
  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed()) win.destroy();
  });
  return win;
}

async function prepareShotOverlay(display: Electron.Display): Promise<BrowserWindow> {
  const win = ensureShotOverlay();
  if (!shotOverlayLoaded && shotOverlayLoading) {
    // A cold first trigger (prewarm still loading) should still open quickly;
    // the renderer also pulls the image on mount, so a late load is fine.
    await Promise.race([shotOverlayLoading, delay(1500)]);
  }
  if (win.isDestroyed()) throw new Error('screenshot overlay was destroyed');
  win.setBounds(display.bounds);
  win.setAlwaysOnTop(true, shotWindowLevel);
  return win;
}

function resolveShotReady(session: number): void {
  if (!shotReady || shotReady.session !== session) return;
  clearTimeout(shotReady.timer);
  const resolve = shotReady.resolve;
  shotReady = null;
  resolve();
}

async function showShotOverlay(win: BrowserWindow, capture: ScreenCapture): Promise<void> {
  shotImage = capture;
  shotSession += 1;
  const session = shotSession;
  const ready = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (shotReady?.session === session) shotReady = null;
      resolve();
    }, 900);
    shotReady = { session, resolve, timer };
  });
  if (win.isDestroyed()) {
    if (shotReady?.session === session) {
      clearTimeout(shotReady.timer);
      shotReady = null;
    }
    return;
  }
  win.webContents.send('screenshot:image', { ...capture, session });
  await ready;
  if (win.isDestroyed()) return;
  // The image is already decoded and painted while hidden, so this is one
  // compositor frame — visually the overlay appears together with the shot.
  win.show();
  win.focus();
}

function hideShotOverlay(): void {
  const win = shotOverlay;
  shotImage = null;
  shotSession += 1;
  if (shotReady) {
    clearTimeout(shotReady.timer);
    shotReady = null;
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send('screenshot:reset');
    if (win.isVisible()) win.hide();
  }
  reshowMainAfterShot();
}

/**
 * desktopCapturer can occasionally return empty thumbnails on macOS even
 * after Screen Recording has been granted (notably after an in-place TCC
 * permission change). The OS capture path is also usually the fastest route
 * on Retina displays, so `captureScreenOnce` races it against Chromium.
 */
async function captureMacScreenFallback(targetDisplay?: Electron.Display): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (process.platform !== 'darwin') return null;

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-screenshot-'));
  const output = path.join(directory, 'capture.png');
  try {
    await new Promise<void>((resolve, reject) => {
      const args = ['-x', '-t', 'png'];
      if (targetDisplay?.bounds) {
        const { x, y, width, height } = targetDisplay.bounds;
        args.push(`-R${x},${y},${width},${height}`);
      }
      args.push(output);
      const child = spawn('/usr/sbin/screencapture', args, { stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`screencapture exited with code ${code}`)));
    });
    const data = fs.readFileSync(output);
    // `screencapture -t png` already produced a PNG. Pass its bytes through
    // instead of decoding + re-encoding with nativeImage (the biggest cost on
    // Retina displays); read the dimensions straight from the IHDR chunk.
    const isPng = data.length >= 24 &&
      data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
    if (!isPng) {
      const image = nativeImage.createFromBuffer(data);
      if (image.isEmpty()) return null;
      const size = image.getSize();
      return { dataUrl: image.toDataURL(), width: size.width, height: size.height };
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (!width || !height) return null;
    return {
      dataUrl: `data:image/png;base64,${data.toString('base64')}`,
      width,
      height,
    };
  } catch (error) {
    console.error('macOS screenshot fallback failed', error);
    return null;
  } finally {
    try { fs.rmSync(directory, { recursive: true, force: true }); } catch {}
  }
}
// One abort controller per concurrently running conversation. Keyed by the
// conversation id the renderer passes with each chat:stream call, so several
// chats (even on the same model) can stream at the same time without
// cancelling each other.
const mainStreamControllers = new Map<string, AbortController>();

function stopMainStreams(): void {
  for (const controller of mainStreamControllers.values()) controller.abort();
  mainStreamControllers.clear();
}
let powerSaveBlockerId: number | null = null;
const terminals = new Map<string, import('child_process').ChildProcess>();

// Remote-control (phone) state. The tunnel URL (if any) already carries the
// pairing token so it is shareable as-is.
let remoteTunnelUrl: string | null = null;
let remoteWired = false;
// Preview streams (status/log/reload) are forwarded to the renderer once.
let previewWired = false;

// Non-internal IPv4 addresses, for the "scan to connect on Wi-Fi" URLs.
function lanAddresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

function remoteStatus() {
  const running = remoteServer.isRunning();
  const port = remoteServer.port;
  const token = remoteServer.token;
  // The password rides in the QR/URL (so scanning auto-connects); it's URL-encoded.
  const pw = remoteServer.getPassword();
  const pwq = pw ? `&p=${encodeURIComponent(pw)}` : '';
  // Pairing URL carries this install's TLS fingerprint so the phone can pin it.
  const fp = remoteServer.fingerprint;
  const fpq = fp ? `&fp=${fp}` : '';
  const lanUrls = running && port && token
    ? lanAddresses().map((ip) => `https://${ip}:${port}/?t=${token}${pwq}${fpq}`)
    : [];
  return {
    running,
    port,
    token,
    lanUrls,
    // A tunnel terminates TLS with its public CA certificate; only LAN URLs pin the desktop certificate.
    tunnelUrl: running && remoteTunnelUrl ? remoteTunnelUrl + pwq : null,
    clients: remoteServer.clientCount(),
    devices: remoteServer.clientList(),
    hasPassword: remoteServer.hasPassword(),
    fingerprint: remoteServer.fingerprint,
  };
}

// When launched from Finder/Dock, a GUI app only inherits a minimal PATH, so
// tools installed via Homebrew, nvm, etc. ("node", "npm", "git") aren't found.
// Resolve the user's real login-shell environment once and reuse it for exec.
let cachedShellEnv: NodeJS.ProcessEnv | null = null;
function getShellEnv(): NodeJS.ProcessEnv {
  if (cachedShellEnv) return cachedShellEnv;
  cachedShellEnv = { ...process.env };
  if (process.platform !== 'win32') {
    try {
      const shell = process.env.SHELL || '/bin/zsh';
      const out = execSync(`${shell} -lic 'echo __CONECODE_PATH__:$PATH'`, {
        timeout: 5000,
        encoding: 'utf-8',
      });
      const m = out.match(/__CONECODE_PATH__:(.*)/);
      if (m && m[1].trim()) cachedShellEnv.PATH = m[1].trim();
    } catch {
      // Fall back to the inherited PATH if the probe fails.
    }
  }
  return cachedShellEnv;
}

const githubAuth = createGithubAuth({
  env: getShellEnv,
  configDir: () => path.join(app.getPath('userData'), 'github-account'),
  openExternal: (url) => shell.openExternal(url),
});

async function githubToken(fallback?: string): Promise<string> {
  return await githubAuth.token() || (typeof fallback === 'string' ? fallback : '');
}

// Use the user's login-shell PATH so Finder-launched builds find Git.
function runGit(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      const proc = spawn('git', args, { cwd, env: { ...getShellEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
      proc.on('error', (err) => resolve({ code: 1, stdout: '', stderr: err.message }));
    } catch (err: any) {
      resolve({ code: 1, stdout: '', stderr: err?.message || String(err) });
    }
  });
}

function validGitRevision(value: string): boolean {
  return !!value && value.length <= 240 && !value.startsWith('-') && !value.includes('\0');
}

function parseWorktreeList(raw: string, mainPath: string, managedRoot: string) {
  return raw.trim().split(/\n\s*\n/).filter(Boolean).map((block) => {
    const lines = block.split('\n');
    const value = (prefix: string) => lines.find((line) => line.startsWith(prefix))?.slice(prefix.length) || '';
    const worktreePath = value('worktree ');
    const branchRef = value('branch ');
    const relative = path.relative(managedRoot, worktreePath);
    return {
      path: worktreePath,
      head: value('HEAD '),
      branch: branchRef.replace(/^refs\/heads\//, '') || null,
      detached: lines.includes('detached'),
      locked: lines.some((line) => line.startsWith('locked')),
      prunable: lines.some((line) => line.startsWith('prunable')),
      isMain: path.resolve(worktreePath) === path.resolve(mainPath),
      managed: !!worktreePath && relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative),
    };
  });
}

// ---- Command sandboxing ----------------------------------------------------
interface SandboxRequest {
  mode: SandboxMode;
  allowNetwork?: boolean;
  workspaceRoots?: string[];
  allowDiskImages?: boolean;
  allowTempWrites?: boolean;
}

function resolveSandbox(
  command: string,
  req: SandboxRequest | undefined,
) {
  return resolveAgentCommand({
    command,
    request: req
      ? {
          ...req,
          // Keep workspaceWrite confinement while allowing packaging toolchains
          // (hdiutil disk devices and makensis's hardcoded /tmp temp files).
          allowDiskImages: req.allowDiskImages ?? true,
          allowTempWrites: req.allowTempWrites ?? true,
        }
      : { workspaceRoots: [], allowDiskImages: true, allowTempWrites: true },
    profileDir: app.getPath('userData'),
  });
}

// ---- Web tools -------------------------------------------------------------
// ---- Web tools: fast fetch first, built-in Chromium (BrowserUse) fallback -
// Search and fetch results are cached for 5 minutes, so repeated asks cost
// nothing. External URLs are https-only (plain http is upgraded); only local
// dev servers may stay on http.
const searchCache = createTtlCache<{ text: string; refs: { title: string; link: string }[] }>(50, 5 * 60 * 1000);
const fetchCache = createTtlCache<string>(50, 5 * 60 * 1000);

async function netFetch(url: string, scope?: string): Promise<string> {
  let target = (url || '').trim();
  // "#N" opens the Nth hit of this conversation's latest search — no long URL
  // pasted through the transcript in either direction.
  const ref = parseResultRef(target);
  if (ref !== null) {
    const resolved = resolveSearchRef(scope, ref);
    if (!resolved.ok) return `Error: ${resolved.error}`;
    target = resolved.url;
  }
  const normalized = normalizeWebUrl(target);
  if (!normalized.ok) return `Error: ${normalized.error}`;
  target = normalized.url;
  const cached = fetchCache.get(target);
  if (cached !== undefined) return cached;
  const done = (body: string): string => {
    fetchCache.set(target, body);
    return body;
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let res: Response;
    try {
      res = await fetch(target, { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 (ConeCode)' } });
    } finally {
      clearTimeout(timer);
    }
    const ct = res.headers.get('content-type') || '';
    // Bound the regex work: 3 MB of HTML is plenty for a 15k-char excerpt.
    const raw = (await res.text()).slice(0, 3_000_000);
    const body = (ct.includes('html') || /<html/i.test(raw.slice(0, 500))) ? htmlToText(raw) : raw;
    // A 200 with no real content is a shell only a real browser can fill in —
    // re-render it in the built-in Chromium instead of handing back crumbs.
    if (res.ok && looksLikeJsShell(body, raw)) {
      try {
        const rendered = await browserRead(target);
        if (rendered.text.trim()) {
          return done(`URL: ${rendered.url}\nRendered in the built-in browser${rendered.title ? `: ${rendered.title}` : ''}\n\n${rendered.text.slice(0, 15000)}`);
        }
      } catch {
        // Fall through to whatever the fetch got.
      }
    }
    return done(`URL: ${target}\nStatus: ${res.status} ${res.statusText}\n\n${body.slice(0, 15000)}`);
  } catch (e: any) {
    // No HTTP response at all (blocked host, DNS, timeout): one last chance
    // via the built-in browser before giving up.
    try {
      const rendered = await browserRead(target);
      if (rendered.text.trim()) {
        return done(`URL: ${rendered.url}\nRendered in the built-in browser${rendered.title ? `: ${rendered.title}` : ''}\n\n${rendered.text.slice(0, 15000)}`);
      }
    } catch {
      // Report the original fetch failure below.
    }
    return `Error fetching ${target}: ${e?.message || String(e)}`;
  }
}

let lookupDomain = createDomainLookup(fetch);
function savedAegisKey() {
  const cipher = readJSON('aegis-vt.json', '');
  return cipher ? safeStorage.decryptString(Buffer.from(cipher, 'base64')) : '';
}
function aegisScan(urls: string[]) {
  return reviewSearch(urls, savedAegisKey(), lookupDomain);
}

async function netSearch(query: string, scope?: string, protectedSearch = true): Promise<string> {
  const q = (query || '').trim();
  // A failed/empty search must not leave #N pointing at an older query.
  saveSearchRefs(scope, []);
  if (!q) return 'No web results for "".';
  const cacheKey = q.toLowerCase();
  const cached = protectedSearch ? undefined : searchCache.get(cacheKey);
  // A cached hit still belongs to this conversation's ref table — the numbers
  // in it must open the same pages.
  if (cached !== undefined) {
    saveSearchRefs(scope, cached.refs);
    return cached.text;
  }
  const done = (text: string, refs: { title: string; link: string }[]): string => {
    saveSearchRefs(scope, refs);
    // Do not cache empty/blocked results for five minutes.
    if (!protectedSearch && refs.length) searchCache.set(cacheKey, { text, refs });
    return text;
  };
  // Bing serves inconsistent results to plain HTTP clients in this environment.
  // Use the normal Chromium session for both Chinese and English searches.
  try {
    const results = await browserSearch(q, MAX_SEARCH_RESULTS);
    if (protectedSearch && results.length) {
      const report = await aegisScan(results.map(item => item.link));
      const allowed = results.filter((_, i) => report.results[i].decision === 'allow');
      const withheld = results.length - allowed.length;
      const note = withheld ? `\nAegis withheld ${withheld} result(s) requiring review or blocked by policy.` : '';
      return done(formatCompactResults(q, allowed) + note, allowed);
    }
    return done(formatCompactResults(q, results), results);
  } catch (e: any) {
    return `Search error: ${e?.message || String(e)}`;
  }
}

// Download a file from a URL to an absolute path (the agent's `download` action).
async function netDownload(url: string, dest: string): Promise<string> {
  const normalized = normalizeWebUrl(url);
  if (!normalized.ok) return `Error: ${normalized.error}`;
  const target = normalized.url;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    const res = await fetch(target, { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 (ConeCode)' } });
    clearTimeout(timer);
    if (!res.ok) return `Error: HTTP ${res.status} ${res.statusText} downloading ${target}`;
    const buf = Buffer.from(await res.arrayBuffer());
    const resolved = path.isAbsolute(dest) ? dest : path.join(process.cwd(), dest);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, buf);
    return `Downloaded ${buf.length} bytes from ${target} to ${resolved}`;
  } catch (e: any) {
    return `Error downloading ${target}: ${e?.message || String(e)}`;
  }
}


// Download the official cloudflared for THIS platform/arch into <userData>/bin
// so tunnels work without a pre-bundled binary. Mac gets the darwin build,
// Windows the .exe, Linux the tgz. Returns the binary path or an error.
async function installCloudflared(): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';
    const osName = isMac ? 'darwin' : isWin ? 'windows' : 'linux';
    // Official Cloudflare release asset names (mac=*.tgz, win=*.exe, linux=*.tgz).
    const asset = isWin
      ? `cloudflared-windows-${arch}.exe`
      : `cloudflared-${osName}-${arch}.tgz`;
    const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
    const binDir = path.join(app.getPath('userData'), 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const bin = path.join(binDir, isWin ? 'cloudflared.exe' : 'cloudflared');
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (ConeCode)' } });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} downloading cloudflared` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (isWin) {
      fs.writeFileSync(bin, buf);
    } else {
      const archive = path.join(binDir, 'cloudflared-download.tgz');
      fs.writeFileSync(archive, buf);
      const q = (s: string) => JSON.stringify(s);
      execSync(`tar -xzf ${q(archive)} -C ${q(binDir)}`, { env: getShellEnv() });
      try { fs.unlinkSync(archive); } catch {}
      // tgz contains a `cloudflared` file at the root.
      const extracted = path.join(binDir, 'cloudflared');
      if (!fs.existsSync(extracted)) return { ok: false, error: 'extraction did not produce cloudflared' };
    }
    try { fs.chmodSync(bin, 0o755); } catch {}
    return { ok: true, path: bin };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// Download + extract the official ngrok agent into <userData>/bin so the public
// tunnel can use it without the user installing anything (one-click from the
// remote panel). Returns the binary path or an error.
async function installNgrok(): Promise<{ ok: boolean; path?: string; error?: string }> {
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const osName = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'windows' : 'linux';
    const ext = osName === 'linux' ? 'tgz' : 'zip';
    const url = `https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-${osName}-${arch}.${ext}`;
    const binDir = path.join(app.getPath('userData'), 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const archive = path.join(binDir, `ngrok-download.${ext}`);
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (ConeCode)' } });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} downloading ngrok` };
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    // Extract with the OS's own tools (no extra deps): unzip on macOS, tar -xf on
    // Windows (bsdtar reads zip), tar -xzf for the Linux .tgz.
    const q = (s: string) => JSON.stringify(s);
    const cmd = ext === 'tgz'
      ? `tar -xzf ${q(archive)} -C ${q(binDir)}`
      : osName === 'windows'
        ? `tar -xf ${q(archive)} -C ${q(binDir)}`
        : `unzip -o ${q(archive)} -d ${q(binDir)}`;
    execSync(cmd, { env: getShellEnv() });
    try { fs.unlinkSync(archive); } catch {}
    const bin = path.join(binDir, osName === 'windows' ? 'ngrok.exe' : 'ngrok');
    if (!fs.existsSync(bin)) return { ok: false, error: 'extraction did not produce the ngrok binary' };
    try { fs.chmodSync(bin, 0o755); } catch {}
    return { ok: true, path: bin };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// ---- MCP config (global app data + per-workspace .conecode/mcp.json) --------
function readMcpConfig(rootPath?: string): Record<string, McpServerConfig> {
  const merged: Record<string, McpServerConfig> = {};
  const global = readJSON<any>('mcp.json', {});
  Object.assign(merged, global.mcpServers || global.servers || {});
  if (rootPath) {
    try {
      const p = path.join(rootPath, '.conecode', 'mcp.json');
      if (fs.existsSync(p)) {
        const ws = JSON.parse(fs.readFileSync(p, 'utf-8'));
        Object.assign(merged, ws.mcpServers || ws.servers || {});
      }
    } catch {}
  }
  return merged;
}

function createWindow() {
  // On macOS a cold start (unsigned build + Gatekeeper scan = slow ready) can
  // deliver `activate` before `ready`. Creating a BrowserWindow that early
  // throws "Cannot create BrowserWindow before app is ready" and kills the
  // app with the main-process error dialog — so defer instead of crashing.
  if (!app.isReady()) {
    app.once('ready', createWindow);
    return;
  }
  if (mainWindow) return;
  mainWindow = new BrowserWindow({
    show: false,
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 12 },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      // Lets the preview panel embed the user's running app in a <webview>,
      // sandboxed away from the app's own renderer (see will-attach-webview).
      webviewTag: true,
    },
  });
  const window = mainWindow;
  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (allowEnterpriseWindowClose) return;
    if (enterpriseCloseInFlight) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    enterpriseCloseInFlight = true;
    const finish = () => {
      if (enterpriseCloseTimer) clearTimeout(enterpriseCloseTimer);
      enterpriseCloseTimer = null;
      enterpriseCloseInFlight = false;
      allowEnterpriseWindowClose = true;
      if (!window.isDestroyed()) window.close();
      allowEnterpriseWindowClose = false;
    };
    // Install the fallback before notifying the renderer. Sending to a
    // destroyed renderer can throw synchronously, and leaving the close state
    // in flight without a timer makes every later close request get blocked.
    enterpriseCloseTimer = setTimeout(finish, 12_000);
    try {
      if (window.isDestroyed() || window.webContents.isDestroyed()) finish();
      else window.webContents.send('enterprise:auto-save-before-close');
    } catch {
      finish();
    }
  });
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  let lastRendererLoad = Date.now();
  let consecutiveCrashes = 0;
  window.webContents.on('did-finish-load', () => { lastRendererLoad = Date.now(); });
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) stopMainStreams();
  });
  window.webContents.on('render-process-gone', (_event, { reason }) => {
    stopMainStreams();
    if (reason === 'clean-exit' || reason === 'integrity-failure') return;
    if (Date.now() - lastRendererLoad > 60_000) consecutiveCrashes = 0;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(consecutiveCrashes++, 5));
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (!window.isDestroyed()) window.webContents.reload();
    }, delay);
  });

  const distPath = path.join(__dirname, '../dist/index.html');
  // vite-plugin-electron sets this in dev: the dev server always wins when it
  // is up, otherwise a stale dist/ would shadow live source edits.
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (fs.existsSync(distPath)) {
    mainWindow.loadFile(distPath);
  } else {
    mainWindow.loadURL('http://localhost:5173');
  }

  if (process.platform === 'darwin') {
    mainWindow.on('focus', () => computerPreview.statusChanged());
  }
  mainWindow.on('closed', () => {
    clearTimeout(reloadTimer);
    if (enterpriseCloseTimer) clearTimeout(enterpriseCloseTimer);
    enterpriseCloseTimer = null;
    enterpriseCloseInFlight = false;
    allowEnterpriseWindowClose = false;
    stopMainStreams();
    computerPreview.destroy();
    mainWindow = null;
    // The hidden, pre-warmed screenshot window must not keep the app alive on
    // platforms where closing the last real window quits.
    if (process.platform !== 'darwin' && shotOverlay && !shotOverlay.isDestroyed()) {
      shotOverlay.destroy();
      shotOverlay = null;
    }
  });

  // Keep the privileged application renderer on its own document. A project
  // preview or a model-generated link must not navigate it to remote content.
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('context-menu', (_, params) => {
    const menu = Menu.buildFromTemplate([
      { label: 'Cut', role: 'cut', enabled: params.isEditable },
      { label: 'Copy', role: 'copy', enabled: params.selectionText.length > 0 },
      { label: 'Paste', role: 'paste', enabled: params.isEditable },
      { type: 'separator' },
      { label: 'Select All', role: 'selectAll' },
      { type: 'separator' },
      { label: 'Reload', role: 'reload' },
      { label: 'Force Reload', role: 'forceReload' },
    ]);
    menu.popup();
  });

  // The preview <webview> renders whatever the user's project serves, so treat
  // it as untrusted: no Node, no preload, isolated context — it only gets to be
  // a browser tab.
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete (webPreferences as any).preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });
}

// Links inside the preview that ask for a new window (target=_blank, window.open)
// would otherwise pop a chrome-less Electron window. Send them to the real
// browser instead — that's what the user expects from an embedded preview.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

app.whenReady().then(() => {
  try { migrateStaleMacPermissionsOnce(); } catch (error) { console.error('TCC migration skipped:', error); }
  configureStorageDirectory(path.join(app.getPath('userData'), 'data'));
  createWindow();
  // Pre-warm the screenshot overlay while the app idles: the window and its
  // renderer are ready before the user ever presses the shortcut.
  setTimeout(() => {
    try {
      const display = screen.getPrimaryDisplay();
      void prepareShotOverlay(display).catch(() => {});
    } catch {}
  }, 1200);
  const market = getDshMarketService();
  registerDshMarketIpc({ service: market, getWindow: () => mainWindow });
  void market.initialize().catch((error) => {
    console.error('dsh-market initialization failed', error);
  });
  registerIPC();
  registerUpdateIpc();
  registerEnterpriseRemoteIpc();
  initProviders();
  // Connect any globally-configured MCP servers in the background.
  mcpManager.reload(readMcpConfig(), getShellEnv()).catch(() => {});
});

app.on('before-quit', () => {
  githubAuth.dispose();
  computerPreview.destroy();
  stopTunnel();
  remoteServer.stop();
  previewManager.stop();
  void closeBrowserUse();
  // Never leave a mouse button held down by a quit mid-drag.
  computerController.panic();
  if (powerSaveBlockerId != null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
    powerSaveBlocker.stop(powerSaveBlockerId);
  }
  powerSaveBlockerId = null;
});
app.on('window-all-closed', () => {
  // On macOS the app keeps running when its window is closed, so DON'T tear down
  // the remote server / tunnel here — doing so killed an active phone session
  // (Cloudflare "error 1033") just because the user closed the window. Cleanup
  // happens in before-quit. On Windows/Linux closing all windows quits the app.
  if (process.platform !== 'darwin') {
    stopTunnel();
    remoteServer.stop();
    app.quit();
  }
});
app.on('before-quit', () => {
  void dshMarketService?.runtime.shutdown();
  dshMarketService?.web.stop();
});

app.on('will-quit', (event) => {
  if (historyStorage?.hasPending) {
    event.preventDefault();
    if (!waitingForHistory) {
      waitingForHistory = true;
      void historyStorage.whenIdle().then(() => { waitingForHistory = false; app.quit(); });
    }
  } else {
    historyStorage?.close();
  }
});

app.on('activate', () => {
  // A visible screenshot overlay covers the screen while main hides: a
  // dock-click then means "come back to the shot", not "build another window".
  if (shotOverlay && !shotOverlay.isDestroyed() && shotOverlay.isVisible()) {
    shotOverlay.focus();
    return;
  }
  // May fire before `ready` on a slow macOS cold start; createWindow() itself
  // defers in that case, so this stays safe to call unconditionally.
  if (!mainWindow) createWindow();
});

function initProviders() {
  providerRegistry.register(FREE_PROVIDER);
  const providers = providerRepo.findAll().filter((p) => p.id !== FREE_PROVIDER_ID && p.type !== 'conecode-free');
  for (const p of providers) {
    if (p.enabled) {
      // Local endpoints (Ollama / LM Studio / vLLM…) need no key. Skipping
      // registration when the key is empty leaves a saved, enabled provider
      // with no adapter — model:list falls back to cache so models still show,
      // then chat:stream throws "Provider not found" ("模型连接不上").
      // Always register; the adapters send an empty bearer which those servers ignore.
      const apiKey = readJSON<Record<string, string>>('apikeys.json', {})[p.id] || '';
      providerRegistry.register({ ...p, apiKey });
    }
  }
}

let credentialVault: CredentialVault | null = null;
function getCredentialVault(): CredentialVault {
  if (!credentialVault) {
    credentialVault = new CredentialVault(
      path.join(app.getPath('userData'), 'data', 'credentials.vault.json'),
      memorySecretCodec(),
    );
  }
  return credentialVault;
}

function registerIPC() {
  // Saved passwords / server credentials: every handler asserts the main
  // window's top frame so overlay or preview windows can never pull secrets.
  ipcMain.handle('credentials:list', (event) => {
    computerPreview.assertMain(event);
    return getCredentialVault().list();
  });
  ipcMain.handle('credentials:get', (event, id: string) => {
    computerPreview.assertMain(event);
    return getCredentialVault().get(String(id || ''));
  });
  ipcMain.handle('credentials:save', (event, input: CredentialInput) => {
    computerPreview.assertMain(event);
    return getCredentialVault().save(input || {});
  });
  ipcMain.handle('credentials:remove', (event, id: string) => {
    computerPreview.assertMain(event);
    return getCredentialVault().remove(String(id || ''));
  });
  ipcMain.handle('credentials:list-for-ai', (event, query?: string) => {
    computerPreview.assertMain(event);
    return getCredentialVault().listForAi(query);
  });
  ipcMain.handle('credentials:get-for-ai', (event, id: string) => {
    computerPreview.assertMain(event);
    return getCredentialVault().getForAi(String(id || ''));
  });

  ipcMain.handle('aegis:scan', (_, urls: string[]) => aegisScan(urls));
  ipcMain.handle('aegis:test-key', (_, key: string) => testVirusTotalKey(key || savedAegisKey()));
  ipcMain.handle('aegis:has-key', () => Boolean(readJSON('aegis-vt.json', '')));
  ipcMain.handle('aegis:set-key', (_, value: string) => {
    const key = value.trim();
    if (key && (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))) {
      throw new Error('Secure credential storage is unavailable.');
    }
    writeJSON('aegis-vt.json', key ? safeStorage.encryptString(key).toString('base64') : '');
    lookupDomain = createDomainLookup(fetch);
  });
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.on('enterprise:auto-save-complete', () => {
    if (!enterpriseCloseInFlight || !mainWindow || mainWindow.isDestroyed()) return;
    if (enterpriseCloseTimer) clearTimeout(enterpriseCloseTimer);
    enterpriseCloseTimer = null;
    enterpriseCloseInFlight = false;
    allowEnterpriseWindowClose = true;
    mainWindow.close();
    allowEnterpriseWindowClose = false;
  });

  ipcMain.handle('notification:show', (_, options: {
    title: string;
    body: string;
    mode: 'never' | 'background' | 'always';
  }) => {
    if (!Notification.isSupported() || options?.mode === 'never') return false;
    if (options?.mode === 'background' && mainWindow?.isFocused()) return false;
    const notification = new Notification({
      title: String(options?.title || 'ConeCode').slice(0, 120),
      body: String(options?.body || '').slice(0, 500),
    });
    notification.on('click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
    notification.show();
    return true;
  });

  ipcMain.handle('power:setPreventSleep', (_, on: boolean) => {
    if (on && powerSaveBlockerId == null) {
      powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!on && powerSaveBlockerId != null) {
      if (powerSaveBlocker.isStarted(powerSaveBlockerId)) powerSaveBlocker.stop(powerSaveBlockerId);
      powerSaveBlockerId = null;
    }
    return powerSaveBlockerId != null;
  });

  ipcMain.handle('provider:list', () => [FREE_PROVIDER, ...providerRepo.findAll().filter((p) => p.id !== FREE_PROVIDER_ID && p.type !== 'conecode-free')]);
  ipcMain.handle('free:status', () => {
    const adapter = providerRegistry.getAdapter(FREE_PROVIDER_ID) as FreeAdapter;
    return adapter.loadCatalog();
  });

  // Durable free-usage store (userData/data/freeUsage.json). The weekly gifted
  // quota must survive restarts — renderer localStorage (leveldb) loses
  // buffered writes on unclean exits (common on Windows) and a corrupted
  // leveldb is discarded wholesale, which read back as a silently reset quota.
  ipcMain.handle('free:usage:get', () => readJSON('freeUsage.json', null));
  ipcMain.handle('free:usage:record', (_, tokens: number) => {
    const record = applyRecordedUsage(readJSON('freeUsage.json', null), tokens);
    writeJSON('freeUsage.json', record);
    return record;
  });
  // Server-driven reset: only when the server's reset marker is newer than the
  // one already recorded in the file.
  ipcMain.handle('free:usage:sync', (_, serverResetAt: string | null) => {
    const { record, changed } = applyServerResetTo(readJSON('freeUsage.json', null), serverResetAt);
    writeJSON('freeUsage.json', record);
    return { record, changed };
  });
  // serverResetAt === null → force-zero (manual reset button).
  ipcMain.handle('free:usage:reset', (_, serverResetAt: string | null) => {
    const record = serverResetAt == null
      ? applyRecordedUsage(readJSON('freeUsage.json', null), 0)
      : applyServerResetTo(readJSON('freeUsage.json', null), serverResetAt).record;
    writeJSON('freeUsage.json', record);
    return record;
  });
  // One-time migration: adopt the legacy renderer localStorage counter.
  ipcMain.handle('free:usage:hydrate', (_, legacy: { weekStart: number; used: number } | null) => {
    const record = hydrateRecords(readJSON('freeUsage.json', null), legacy);
    writeJSON('freeUsage.json', record);
    return record;
  });
  ipcMain.handle('provider:create', (_, config) => {
    if (config?.type === 'conecode-free') return FREE_PROVIDER;
    const provider = providerRepo.create(config);
    // Always register the adapter, even with an empty key (local keyless
    // endpoints). Otherwise the new provider can list cached models but every
    // chat:stream fails with "Provider not found".
    if (config.apiKey) {
      const keys = readJSON<Record<string, string>>('apikeys.json', {});
      keys[provider.id] = config.apiKey;
      writeJSON('apikeys.json', keys);
    }
    providerRegistry.register({ ...provider, apiKey: config.apiKey || '' });
    return provider;
  });
  ipcMain.handle('provider:update', (_, id, config) => {
    if (id === FREE_PROVIDER_ID) return FREE_PROVIDER;
    if (config?.type === 'conecode-free') throw new Error('ConeCode Free is managed by the server');
    const provider = providerRepo.update(id, config);
    // Re-register on ANY update so baseUrl/type edits take effect even when
    // the key field was left blank. Previously only a non-empty apiKey
    // re-registered, leaving the adapter stuck on the old baseUrl ("连接不上"
    // after editing the endpoint).
    if (provider) {
      if (config && config.enabled === false) {
        // Disabled → no adapter, so its models can't be used by mistake.
        providerRegistry.unregister(id);
      } else if (config && typeof config.apiKey === 'string' && config.apiKey) {
        // A newly typed key replaces the stored one.
        const keys = readJSON<Record<string, string>>('apikeys.json', {});
        keys[id] = config.apiKey;
        writeJSON('apikeys.json', keys);
        providerRegistry.register({ ...provider, apiKey: config.apiKey });
      } else if (config?.sharedModelId && config.apiKey === '') {
        // Shared model synchronization uses an empty key to explicitly clear
        // a credential. Manual provider edits keep the historical blank-means
        // untouched behavior below.
        const keys = readJSON<Record<string, string>>('apikeys.json', {});
        delete keys[id];
        writeJSON('apikeys.json', keys);
        providerRegistry.register({ ...provider, apiKey: '' });
      } else {
        // Blank key field means "untouched" (the edit form always sends the
        // field): keep the stored key instead of wiping it, but still
        // re-register so baseUrl/type edits take effect immediately.
        const apiKey = readJSON<Record<string, string>>('apikeys.json', {})[id] || '';
        providerRegistry.register({ ...provider, apiKey });
      }
    }
    // Disabling a provider → drop its cached models so they stop showing up
    // (they'll be re-fetched fresh if it's re-enabled).
    if (config && config.enabled === false) modelRepo.deleteByProvider(id);
    return provider;
  });
  ipcMain.handle('provider:delete', (_, id) => {
    if (id === FREE_PROVIDER_ID) return false;
    providerRegistry.unregister(id);
    modelRepo.deleteByProvider(id); // purge cached models so they don't resurrect
    return providerRepo.delete(id);
  });

  ipcMain.handle('model:list', async (_, providerId?) => {
    // Free models are live server state, never an offline cache. Closing the
    // service or removing a model must not resurrect previously gifted models.
    if (providerId === FREE_PROVIDER_ID) {
      try { return await providerRegistry.getModelsForProvider(FREE_PROVIDER_ID); }
      catch { return []; }
    }
    if (providerId && providerRegistry.hasAdapter(providerId)) {
      try {
        const models = await providerRegistry.getModelsForProvider(providerId);
        // Replace (not merge) the cache so models removed upstream are pruned —
        // otherwise deleted models linger forever (and reach the phone picker).
        modelRepo.replaceForProvider(providerId, models);
        return models;
      } catch (error) {
        console.error(`Failed to fetch models for provider ${providerId}:`, error);
        // Fall through to return local models
      }
    }
    return modelRepo.findAll(providerId).filter((model) => model.providerId !== FREE_PROVIDER_ID);
  });

  // Probe a not-yet-saved provider config for its model list (auto-detect in the
  // add-provider form). Returns the API-derived models incl. context windows.
  ipcMain.handle('model:probe', async (_, cfg: any) => {
    try {
      const now = Date.now();
      const models = await providerRegistry.probeModels({
        id: 'probe-temp',
        name: cfg?.name || 'probe',
        type: (cfg?.type || 'custom') as ProviderConfig['type'],
        baseUrl: cfg?.baseUrl || '',
        apiKey: cfg?.apiKey || '',
        defaultModel: cfg?.defaultModel || '',
        timeout: cfg?.timeout || 30000,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
      return { ok: true, models };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  const appPath = app.getAppPath();
  const workerDir = appPath.endsWith('.asar') ? path.join(appPath + '.unpacked', 'dist-electron') : __dirname;
  const history = new ConversationStorageClient(path.join(workerDir, 'conversation-storage-worker.js'), path.join(app.getPath('userData'), 'data'));
  historyStorage = history;
  ipcMain.handle('conversation:list', () => history.request('conversation:list'));
  ipcMain.handle('conversation:create', (_, data) => history.request('conversation:create', data));
  ipcMain.handle('conversation:update', (_, id, data) => history.request('conversation:update', id, data));
  ipcMain.handle('conversation:setArchived', (_, id, archived) => history.request('conversation:setArchived', id, archived));
  ipcMain.handle('conversation:delete', (_, id) => history.request('conversation:delete', id));

  ipcMain.handle('message:list', (_, convId) => history.request('message:list', convId));
  ipcMain.handle('message:subAgentHistory', () => history.request('message:subAgentHistory'));
  ipcMain.handle('message:recordSubAgent', (_, parentMessageId, run) => history.request('message:recordSubAgent', parentMessageId, run));
  ipcMain.handle('message:counts', () => history.request('message:counts'));
  ipcMain.handle('message:create', (_, data) => history.request('message:create', data));
  ipcMain.handle('message:delete', (_, messageId) => history.request('message:delete', messageId));
  ipcMain.handle('message:editAndTruncate', (_, convId, messageId, content) => history.request('message:editAndTruncate', convId, messageId, content));

  ipcMain.handle('settings:get', () => readJSON('settings.json', {}));
  ipcMain.handle('settings:update', (_, data) => {
    const current = readJSON('settings.json', {});
    writeJSON('settings.json', { ...current, ...data });
    return data;
  });

  ipcMain.handle('favorite:list', () => readJSON<string[]>('favorites.json', []));
  ipcMain.handle('favorite:toggle', (_, modelId) => {
    const favs = readJSON<string[]>('favorites.json', []);
    const idx = favs.indexOf(modelId);
    if (idx >= 0) favs.splice(idx, 1);
    else favs.push(modelId);
    writeJSON('favorites.json', favs);
    return favs;
  });

  ipcMain.handle('recent:list', () => readJSON<string[]>('recent.json', []));
  ipcMain.handle('recent:add', (_, modelId) => {
    let recents = readJSON<string[]>('recent.json', []);
    recents = recents.filter((id) => id !== modelId);
    recents.unshift(modelId);
    recents = recents.slice(0, 10);
    writeJSON('recent.json', recents);
    return recents;
  });

  ipcMain.handle('chat:stream', async (event, { providerId, modelId, messages, computerFrameId, reasoningEffort, maxTokens, silent, emitChunks, runKey, tools, toolChoice, conversationId }) => {
    if (computerFrameId !== undefined) {
      computerPreview.assertMain(event);
      if (!computerController.isCurrentFrame(computerFrameId)) {
        throw new Error('The Computer Use frame changed before it could be sent. Request a new screenshot.');
      }
    }
    const adapter = providerRegistry.getAdapter(providerId);
    const controller = new AbortController();
    // Background calls such as memory extraction never replace the visible
    // run. A compaction call is different: it owns the conversation's abort
    // controller, but its chunks stay out of the normal answer buffer.
    // Streams are tracked PER CONVERSATION: starting a new chat must not
    // abort a run that is still streaming in another conversation.
    const ownsMainStream = !silent;
    // A stream without a conversation id (legacy callers) shares one slot so
    // stop still reaches it; two such callers would replace each other.
    // An explicit runKey separates the abort slot from the provider-facing
    // conversationId (prompt_cache_key / session_id shared context).
    const controllerKey = (ownsMainStream && (runKey || conversationId))
      ? String(runKey || conversationId)
      : '__unkeyed__';
    if (ownsMainStream) {
      mainStreamControllers.get(controllerKey)?.abort();
      mainStreamControllers.set(controllerKey, controller);
    }
    const onChunk = (!silent && emitChunks !== false)
      ? (chunk: any) => {
        if (mainStreamControllers.get(controllerKey) === controller && !event.sender.isDestroyed()) {
          event.sender.send('chat:chunk', { ...chunk, conversationId });
        }
      }
      : () => {};
    try {
      const result = await adapter.streamMessage(
        { model: modelId, messages, signal: controller.signal, reasoningEffort, maxTokens, tools, toolChoice,
          conversationId: typeof conversationId === 'string' && conversationId ? conversationId : undefined },
        onChunk,
        controller.signal
      );
      return result;
    } finally {
      if (mainStreamControllers.get(controllerKey) === controller) mainStreamControllers.delete(controllerKey);
    }
  });

  ipcMain.handle('chat:stop', (_, conversationId?: string) => {
    if (conversationId != null) {
      mainStreamControllers.get(String(conversationId))?.abort();
      mainStreamControllers.delete(String(conversationId));
    } else {
      stopMainStreams();
    }
    return true;
  });

  ipcMain.handle('dialog:openFolders', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:openFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('fs:readFile', async (_, filePath: string, maxBytes?: number) => {
    try {
      if (maxBytes != null && Number.isFinite(maxBytes) && maxBytes > 0) {
        // Bounded read for drag attachment classification: never pull a multi-GB
        // binary fully into UTF-8 strings just to decide whether it is text.
        const fd = fs.openSync(filePath, 'r');
        try {
          const size = Math.min(fs.fstatSync(fd).size, Math.floor(maxBytes));
          if (size <= 0) return '';
          const buffer = Buffer.alloc(size);
          const read = fs.readSync(fd, buffer, 0, size, 0);
          return buffer.subarray(0, read).toString('utf-8');
        } finally {
          fs.closeSync(fd);
        }
      }
      return fs.readFileSync(filePath, 'utf-8');
    } catch {
      return null;
    }
  });

  ipcMain.handle('fs:readFileBase64', async (_, filePath: string) => {
    try {
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase().slice(1);
      const mimeMap: Record<string, string> = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
        gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
        svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif',
      };
      const mime = sniffImageMime(buffer) || mimeMap[ext] || 'application/octet-stream';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  });

  ipcMain.handle('fs:writeFile', async (_, filePath: string, content: string, options?: { expected?: string; exclusive?: boolean }) => {
    try {
      if (options?.expected !== undefined && (fs.statSync(filePath).size !== Buffer.byteLength(options.expected, 'utf8') ||
        fs.readFileSync(filePath, 'utf-8') !== options.expected)) return false;
      fs.writeFileSync(filePath, content, { encoding: 'utf-8', flag: options?.exclusive ? 'wx' : 'w' });
      return true;
    } catch {
      return false;
    }
  });

  // Write binary content (base64) — used by the phone's "upload file" to save an
  // uploaded file to disk.
  ipcMain.handle('fs:writeFileBase64', async (_, filePath: string, base64: string) => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:readDir', async (_, dirPath: string) => {
    try {
      const items = fs.readdirSync(dirPath, { withFileTypes: true });
      return items
        .filter((item) => !item.name.startsWith('.'))
        .map((item) => ({
          name: item.name,
          path: path.join(dirPath, item.name),
          isDirectory: item.isDirectory(),
        }))
        .sort((a, b) => {
          if (a.isDirectory && !b.isDirectory) return -1;
          if (!a.isDirectory && b.isDirectory) return 1;
          return a.name.localeCompare(b.name);
        });
    } catch {
      return [];
    }
  });

  ipcMain.handle('fs:exists', async (_, filePath: string) => {
    return fs.existsSync(filePath);
  });

  ipcMain.handle('fs:realpath', async (_, filePath: string) => {
    try { return await fs.promises.realpath(filePath); }
    catch { return null; }
  });

  // New file operations
  ipcMain.handle('fs:createDir', async (_, dirPath: string) => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:deleteFile', async (_, filePath: string) => {
    try {
      fs.unlinkSync(filePath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:deleteDir', async (_, dirPath: string) => {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:rename', async (_, oldPath: string, newPath: string) => {
    try {
      fs.renameSync(oldPath, newPath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:move', async (_, srcPath: string, destPath: string) => {
    try {
      fs.renameSync(srcPath, destPath);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:copy', async (_, srcPath: string, destPath: string) => {
    try {
      const stat = fs.statSync(srcPath);
      if (stat.isDirectory()) {
        fs.cpSync(srcPath, destPath, { recursive: true });
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('fs:stat', async (_, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      return {
        size: stat.size,
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile(),
        createdAt: stat.birthtime.toISOString(),
        modifiedAt: stat.mtime.toISOString(),
      };
    } catch {
      return null;
    }
  });

  // Code search (grep-like) and the glob finder share electron/fssearch: they
  // skip dependency/build/cache trees and nested checkouts (git worktrees,
  // vendored copies) so stale duplicates of the project cannot crowd out real
  // hits, and they report when a list was capped. Argument problems reject with
  // a message meant for the model, rather than returning a false "no matches".
  ipcMain.handle('fs:search', async (_, opts: { query: string; dir?: string; isRegex?: boolean; maxResults?: number }) =>
    searchFiles({ root: opts?.dir || '', query: opts?.query || '', isRegex: opts?.isRegex, maxResults: opts?.maxResults }));

  ipcMain.handle('fs:glob', async (_, opts: { pattern: string; dir?: string; maxResults?: number }) =>
    findFiles({ root: opts?.dir || '', pattern: opts?.pattern || '', maxResults: opts?.maxResults }));

  // Dialog operations
  ipcMain.handle('dialog:openFile', async (_, options?: { filters?: { name: string; extensions: string[] }[] }) => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      ...(options?.filters ? { filters: options.filters } : {}),
    });
    if (result.canceled) return [];
    return result.filePaths;
  });

  ipcMain.handle('dialog:saveFile', async (_, defaultPath?: string) => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath,
    });
    if (result.canceled || !result.filePath) return null;
    return result.filePath;
  });

  // Command execution. Bounded by a hard timeout: a command that never exits
  // (dev server, watch mode, an interactive prompt waiting for input) would
  // otherwise never resolve this invoke and freeze the whole agent loop — the
  // "executing a command hangs/interrupts the conversation" bug.
  const EXEC_TIMEOUT_MS = 5 * 60 * 1000;
  ipcMain.handle('exec:run', async (_, command: string, cwd?: string, sandbox?: SandboxRequest) => {
    const confinement = resolveSandbox(command, sandbox);
    if (!confinement) {
      return { success: false, stdout: '', stderr: 'Command blocked: workspace sandbox unavailable.', exitCode: 126, sandboxed: false };
    }
    return new Promise((resolve) => {
      let timedOut = false;
      let timer: NodeJS.Timeout | null = null;
      // detached → own process group on POSIX, so the timeout can kill the whole
      // tree (e.g. the node server an npm script spawns), not just the shell.
      const child = exec(
        confinement.command,
        // `detached` is forwarded to spawn at runtime but missing from exec's
        // @types/node options, hence the cast. `encoding` pins the string
        // overload so stdout/stderr are typed as text.
        {
          cwd: cwd || process.cwd(),
          maxBuffer: 1024 * 1024 * 50,
          env: getShellEnv(),
          encoding: 'utf-8',
          detached: process.platform !== 'win32',
        } as import('child_process').ExecOptionsWithStringEncoding,
        (error: any, stdout: string, stderr: string) => {
          if (timer) clearTimeout(timer);
          const timeoutNote = timedOut
            ? `[Command killed after ${EXEC_TIMEOUT_MS / 1000}s timeout. If it starts a server/watcher or waits for input, it must not be run through exec — use non-interactive flags or a finite check.]`
            : '';
          // A seatbelt denial reads like a broken command; name it so the agent
          // reports a policy decision instead of flailing at a "permissions bug".
          const denial =
            confinement.sandboxed && !!error && looksLikeSandboxDenial(`${stderr}\n${stdout}`)
              ? `[${SANDBOX_DENIAL_HINT}]`
              : '';
          resolve({
            success: !error && !timedOut,
            stdout: stdout || '',
            // Surface the failure cause even when the shell wrote nothing to
            // stderr (timeout, maxBuffer exceeded, spawn ENOENT, …).
            stderr: [stderr || '', timeoutNote || (error && !stderr ? error.message : ''), denial]
              .filter(Boolean).join('\n'),
            exitCode: timedOut ? 124 : (error?.code ?? 0),
            sandboxed: confinement.sandboxed,
          });
        }
      );
      // Close stdin so interactive prompts fail fast with EOF instead of
      // blocking until the timeout.
      child.stdin?.end();
      timer = setTimeout(() => {
        timedOut = true;
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          try { child.kill('SIGKILL'); } catch {}
        }
      }, EXEC_TIMEOUT_MS);
    });
  });

  // App operations
  ipcMain.handle('app:open', async (_, appName: string) => {
    try {
      await shell.openExternal(appName);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('app:openPath', async (_, path: string) => {
    try {
      await shell.openPath(path);
      return true;
    } catch {
      return false;
    }
  });

  // Renderer needs a user-visible folder for handoff files (drag out of the
  // Finder). Allow-listed: no arbitrary path reads, just OS known folders.
  ipcMain.handle('app:getPath', async (_, name: string) => {
    if (!['downloads', 'temp', 'desktop', 'documents'].includes(name)) {
      throw new Error('blocked path');
    }
    return app.getPath(name as 'downloads' | 'temp' | 'desktop' | 'documents');
  });

  ipcMain.handle('app:getSystemInfo', async () => {
    return {
      platform: os.platform(),
      arch: os.arch(),
      hostname: os.hostname(),
      cpus: os.cpus().length,
      totalMemory: os.totalmem(),
      freeMemory: os.freemem(),
      uptime: os.uptime(),
      // Where autopilot creates new projects without asking for a folder.
      homedir: os.homedir(),
    };
  });
  // Live process metrics for the RSI performance monitor (per-process CPU /
  // memory straight from Electron, plus host pressure). Polled, never pushed.
  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('account:begin-auth', () => beginAccountAuth());
  ipcMain.handle('account:get-token', () => readEnterpriseAccountToken());
  ipcMain.handle('account:set-token', (_, token: string) => writeEnterpriseAccountToken(token));
  ipcMain.handle('account:clear-token', () => writeEnterpriseAccountToken(''));
  ipcMain.handle('account:get-e2e-passphrase', () => readEnterpriseE2EPassphrase());
  ipcMain.handle('account:set-e2e-passphrase', (_, passphrase: string) => writeEnterpriseE2EPassphrase(passphrase));
  ipcMain.handle('account:clear-e2e-passphrase', () => writeEnterpriseE2EPassphrase(''));
  ipcMain.handle('app:getAppMetrics', async () => {
    let processes: { pid: number; type: string; cpu: number; memory: number }[] = [];
    try {
      processes = app.getAppMetrics().map((m) => ({
        pid: m.pid,
        type: String(m.type || ''),
        cpu: Number(m.cpu?.percentCPUUsage || 0),
        memory: Number(m.memory?.workingSetSize || 0),
      }));
    } catch {}
    return {
      processes,
      mainMemory: process.memoryUsage(),
      load: os.loadavg(),
      freeMemory: os.freemem(),
      totalMemory: os.totalmem(),
      cpus: os.cpus().length,
    };
  });

  // ---- Git -------------------------------------------------------------
  ipcMain.handle('git:info', async (_, cwd?: string) => {
    const dir = cwd || process.cwd();
    const isRepo = (await runGit(['rev-parse', '--is-inside-work-tree'], dir)).stdout.trim() === 'true';
    if (!isRepo) return { isRepo: false, branch: null, dirty: 0 };
    let branch = (await runGit(['branch', '--show-current'], dir)).stdout.trim();
    if (!branch) branch = (await runGit(['rev-parse', '--short', 'HEAD'], dir)).stdout.trim() || 'HEAD';
    const status = await runGit(['status', '--porcelain'], dir);
    const dirty = status.stdout.split('\n').filter((l) => l.trim()).length;
    return { isRepo: true, branch, dirty };
  });

  ipcMain.handle('git:status', async (_, cwd?: string) => {
    const r = await runGit(['status'], cwd || process.cwd());
    return r.code === 0 ? r.stdout : (r.stderr || `git status failed (exit ${r.code})`);
  });

  ipcMain.handle('git:diff', async (_, cwd?: string, file?: string) => {
    const args = ['diff'];
    if (file) args.push('--', file);
    const r = await runGit(args, cwd || process.cwd());
    return r.code === 0 ? r.stdout : (r.stderr || `git diff failed (exit ${r.code})`);
  });

  ipcMain.handle('github-account:status', () => githubAuth.status());
  ipcMain.handle('github-account:begin', () => githubAuth.login());
  ipcMain.handle('github-account:cancel', () => githubAuth.cancel());
  ipcMain.handle('github-account:logout', () => githubAuth.logout());

  ipcMain.handle('git:publishRelease', async (event, options: Omit<ReleaseOptions, 'token'> & { token?: string }) =>
    publishGithubRelease({ ...options, token: await githubToken(options?.token) }, undefined, getShellEnv(), (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('github-release:progress', progress);
    }));

  // GitHub plugin reply assistant: main-process requests avoid renderer CORS and
  // keep the token out of any browser-level network layer.
  ipcMain.handle('github-reply:list', async (_, options) => listReplyThreads({ ...options, token: await githubToken(options?.token) }));
  ipcMain.handle('github-reply:context', async (_, options) => getReplyThread({ ...options, token: await githubToken(options?.token) }));
  ipcMain.handle('github-reply:post', async (_, options) => postReply({ ...options, token: await githubToken(options?.token) }));
  ipcMain.handle('github-reply:check-prs', async (_, options) => checkPullRequests({ ...options, token: await githubToken(options?.token) }));
  ipcMain.handle('github-reply:merge-pr', async (_, options) => mergePullRequest({ ...options, token: await githubToken(options?.token) }));
  ipcMain.handle('github-reply:pull-tasks', async (_, options) => pullBotTasks({ ...options, token: await githubToken(options?.token) }));

  ipcMain.handle('git:branches', async (_, cwd?: string) => {
    const dir = cwd || process.cwd();
    const result = await runGit(
      ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'],
      dir,
    );
    if (result.code !== 0) return [];
    return Array.from(new Set(result.stdout.split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.endsWith('/HEAD'))));
  });

  ipcMain.handle('git:localBranches', (_, cwd: string) => listGithubBranches(runGit, cwd));
  ipcMain.handle('git:remoteBranches', async (_, opts: GithubRemoteOptions) =>
    listGithubRemoteBranches(runGit, { ...opts, token: await githubToken(opts?.token) }));
  ipcMain.handle('git:createBranch', (_, opts: GithubCreateBranchOptions) => createGithubBranch(runGit, opts));
  ipcMain.handle('git:commitLocal', (_, opts: GithubCommitLocalOptions) =>
    commitLocalGithubProject(runGit, opts));
  ipcMain.handle('git:pushProject', async (_, opts: GithubPushOptions) =>
    pushGithubProject(runGit, { ...opts, token: await githubToken(opts?.token) }));
  ipcMain.handle('git:pullProject', async (_, opts: GithubPullOptions) =>
    pullGithubProject(runGit, { ...opts, token: await githubToken(opts?.token) }));

  ipcMain.handle('git:review', async (_event, cwd: string, options: {
    scope: 'uncommitted' | 'base' | 'commit';
    target?: string;
  }) => {
    const info = await runGit(['rev-parse', '--is-inside-work-tree'], cwd);
    if (info.code !== 0 || info.stdout.trim() !== 'true') {
      return { ok: false, error: 'The selected project is not a Git repository.' };
    }

    const status = await runGit(['status', '--short'], cwd);
    const target = options?.target?.trim() || '';
    if (target.startsWith('-') || target.includes('\0') || target.length > 240) {
      return { ok: false, error: 'Invalid Git revision.' };
    }

    let diff: { code: number; stdout: string; stderr: string };
    if (options.scope === 'base') {
      if (!target) return { ok: false, error: 'Choose a base branch.' };
      const mergeBase = await runGit(['merge-base', 'HEAD', target], cwd);
      if (mergeBase.code !== 0) return { ok: false, error: mergeBase.stderr || `Could not compare with ${target}.` };
      diff = await runGit(['diff', '--no-ext-diff', `${mergeBase.stdout.trim()}..HEAD`], cwd);
    } else if (options.scope === 'commit') {
      if (!target) return { ok: false, error: 'Enter a commit revision.' };
      diff = await runGit(['show', '--format=fuller', '--no-ext-diff', target], cwd);
    } else {
      // HEAD includes staged and unstaged changes. Untracked paths are present in
      // status; the read-only reviewer can inspect their contents through tools.
      diff = await runGit(['diff', '--no-ext-diff', 'HEAD'], cwd);
    }

    if (diff.code !== 0) return { ok: false, error: diff.stderr || 'Could not read the Git diff.' };
    return {
      ok: true,
      status: status.stdout,
      diff: diff.stdout,
      scope: options.scope,
      target: target || null,
    };
  });

  ipcMain.handle('worktree:list', async (_, cwd: string) => {
    const rootResult = await runGit(['rev-parse', '--show-toplevel'], cwd);
    if (rootResult.code !== 0) return { ok: false, error: 'The selected project is not a Git repository.', worktrees: [] };
    const currentPath = rootResult.stdout.trim();
    const result = await runGit(['worktree', 'list', '--porcelain'], currentPath);
    if (result.code !== 0) return { ok: false, error: result.stderr || 'Could not list worktrees.', worktrees: [] };
    const managedRoot = path.join(app.getPath('userData'), 'worktrees');
    // Git lists the primary checkout first. rev-parse only returns the current
    // checkout, which would incorrectly label a managed worktree as "main".
    const mainPath = result.stdout.match(/^worktree (.+)$/m)?.[1]?.trim() || currentPath;
    const worktrees = parseWorktreeList(result.stdout, mainPath, managedRoot);
    for (const item of worktrees) {
      const status = await runGit(['status', '--porcelain'], item.path);
      (item as any).dirty = status.code === 0
        ? status.stdout.split('\n').filter((line) => line.trim()).length
        : 0;
    }
    return { ok: true, mainPath, currentPath, managedRoot, worktrees };
  });

  ipcMain.handle('worktree:create', async (_, cwd: string, options: { ref?: string; name?: string }) => {
    const rootResult = await runGit(['rev-parse', '--show-toplevel'], cwd);
    if (rootResult.code !== 0) return { ok: false, error: 'The selected project is not a Git repository.' };
    const repoRoot = rootResult.stdout.trim();
    const ref = options?.ref?.trim() || 'HEAD';
    if (!validGitRevision(ref)) return { ok: false, error: 'Invalid starting branch or revision.' };

    const requestedName = (options?.name || path.basename(repoRoot))
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'task';
    const managedRoot = path.join(app.getPath('userData'), 'worktrees');
    fs.mkdirSync(managedRoot, { recursive: true });
    const destination = path.join(managedRoot, `${requestedName}-${Date.now().toString(36)}`);
    const result = await runGit(['worktree', 'add', '--detach', destination, ref], repoRoot);
    if (result.code !== 0) {
      try { if (fs.existsSync(destination)) fs.rmSync(destination, { recursive: true, force: true }); } catch {}
      return { ok: false, error: result.stderr || `Could not create a worktree from ${ref}.` };
    }
    return { ok: true, path: destination, ref };
  });

  ipcMain.handle('worktree:remove', async (_, cwd: string, worktreePath: string) => {
    const rootResult = await runGit(['rev-parse', '--show-toplevel'], cwd);
    if (rootResult.code !== 0) return { ok: false, error: 'The selected project is not a Git repository.' };
    const repoRoot = rootResult.stdout.trim();
    const managedRoot = path.join(app.getPath('userData'), 'worktrees');
    const resolved = path.resolve(worktreePath);
    const relative = path.relative(managedRoot, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return { ok: false, error: 'Only ConeCode-managed worktrees can be removed here.' };
    }
    const status = await runGit(['status', '--porcelain'], resolved);
    if (status.code === 0 && status.stdout.trim()) {
      return { ok: false, error: 'This worktree has uncommitted changes. Commit or move them before removing it.' };
    }
    const result = await runGit(['worktree', 'remove', resolved], repoRoot);
    if (result.code !== 0) return { ok: false, error: result.stderr || 'Could not remove the worktree.' };
    await runGit(['worktree', 'prune'], repoRoot);
    return { ok: true };
  });

  // ---- Web tools -------------------------------------------------------
  ipcMain.handle('net:fetch', (_, url: string, scope?: string) => netFetch(url, scope));
  ipcMain.handle('net:search', (_, query: string, scope?: string, protectedSearch?: boolean) => netSearch(query, scope, protectedSearch));
  ipcMain.handle('net:download', (_, url: string, dest: string) => netDownload(url, dest));

  // ---- Built-in browser (headless BrowserUse for the open web) ------------
  // Same ref-annotated driving as the preview panel's page_* tools, but for
  // any https URL with no project or panel needed. The window is created lazily
  // and reused; navigating the preview panel releases it (see chat.store).
  ipcMain.handle('browser:navigate', (_, url: string, scope?: string) => browserNavigate(url, scope));
  ipcMain.handle('browser:snapshot', () => browserSnapshot());
  ipcMain.handle('browser:click', (_, ref: string) => browserClick(ref));
  ipcMain.handle('browser:fill', (_, ref: string, text: string, submit: boolean) => browserFill(ref, text ?? '', !!submit));
  ipcMain.handle('browser:eval', (_, expression: string) => browserEval(expression));
  ipcMain.handle('browser:history', (_, action: 'reload' | 'back') =>
    action === 'back' ? browserHistory('back') : browserHistory('reload'));
  ipcMain.handle('browser:status', () => ({ active: hasBrowserSession() }));
  ipcMain.handle('browser:close', () => closeBrowserUse());

  // ---- Skills (the plugin library) -------------------------------------
  // Global skills live in ~/.conecode/skills; project skills in
  // <root>/.conecode/skills and shadow a global one of the same id.
  const globalSkillsDir = () => path.join(os.homedir(), '.conecode', 'skills');
  const projectSkillsDir = (root: string) => path.join(root, '.conecode', 'skills');

  function readSkillsFrom(dir: string, scope: 'global' | 'project') {
    const out: any[] = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out; // not created yet — an empty library, not an error
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(dir, entry.name, SKILL_FILE);
      try {
        const raw = fs.readFileSync(file, 'utf-8');
        const skill = parseSkill(raw, { id: entry.name, scope, path: path.join(dir, entry.name) });
        if (skill) out.push(skill);
      } catch {
        // A malformed or unreadable skill is skipped, never fatal.
      }
    }
    return out;
  }

  ipcMain.handle('skill:list', (_, rootPath?: string) => ({
    global: readSkillsFrom(globalSkillsDir(), 'global'),
    project: rootPath ? readSkillsFrom(projectSkillsDir(rootPath), 'project') : [],
  }));

  // Inspect a dropped .skill archive without executing or unpacking anything
  // from it. Only its SKILL.md is returned to the renderer for confirmation.
  ipcMain.handle('skill:readPackage', (_, filePath: string) => {
    try {
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
        return { ok: false, error: 'Choose a local .skill package.' };
      }
      const result = readSkillPackage(filePath);
      return { ok: true, draft: result.draft, files: result.files };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle('skill:install', (_, opts: { id: string; content: string; scope: 'global' | 'project'; rootPath?: string }) => {
    try {
      // The id becomes a directory name, so it must never escape the library.
      if (!isSafeSkillId(opts.id)) return { ok: false, error: 'invalid skill id' };
      const base = opts.scope === 'project'
        ? (opts.rootPath ? projectSkillsDir(opts.rootPath) : null)
        : globalSkillsDir();
      if (!base) return { ok: false, error: 'no project open' };
      const dir = path.join(base, opts.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, SKILL_FILE), opts.content, 'utf-8');
      return { ok: true, path: dir };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle('skill:remove', (_, opts: { id: string; scope: 'global' | 'project'; rootPath?: string }) => {
    try {
      if (!isSafeSkillId(opts.id)) return { ok: false, error: 'invalid skill id' };
      const base = opts.scope === 'project'
        ? (opts.rootPath ? projectSkillsDir(opts.rootPath) : null)
        : globalSkillsDir();
      if (!base) return { ok: false, error: 'no project open' };
      fs.rmSync(path.join(base, opts.id), { recursive: true, force: true });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // ---- Legacy long-term memory (kept intact for migration / rollback) ----
  ipcMain.handle('memory:list', () => readJSON<any[]>('memory.json', []));
  ipcMain.handle('memory:save', (_, entries: any[]) => {
    writeJSON('memory.json', Array.isArray(entries) ? entries : []);
    return true;
  });

  // ---- Memory 2.0 -------------------------------------------------------
  // Atomic per-state writes, backup/restore, object storage, stable project
  // ids and a read-only view of the legacy data. Nothing here deletes old data.
  ipcMain.handle('memory2:setRoot', (_, rootPath: string | null) => {
    memory2RootPath = rootPath ?? null;
    return true;
  });
  ipcMain.handle('memory2:load', () => {
    try { return memory2Store().load(); } catch { return null; }
  });
  ipcMain.handle('memory2:save', (_, state: any) => {
    try { return memory2Store().save(state); } catch { return false; }
  });
  ipcMain.handle('memory2:backup', () => {
    try { return memory2Store().backup(); } catch (e: any) { return { ok: false, error: e?.message }; }
  });
  ipcMain.handle('memory2:restore', () => {
    try { return memory2Store().restore(); } catch (e: any) { return { ok: false, error: e?.message }; }
  });
  ipcMain.handle('memory2:putObject', (_, key: string, content: string) => {
    try { return memory2Store().putObject(key, content); } catch { return false; }
  });
  ipcMain.handle('memory2:listObjects', (_, prefix: string) => {
    try { return memory2Store().listObjects(prefix); } catch { return []; }
  });
  ipcMain.handle('memory2:deleteObject', (_, key: string) => {
    try { return memory2Store().deleteObject(key); } catch { return false; }
  });
  ipcMain.handle('memory2:getObject', (_, key: string) => {
    try { return memory2Store().getObject(key); } catch { return null; }
  });
  ipcMain.handle('memory2:deviceId', () => {
    try { return memory2Store().deviceId(); } catch { return ''; }
  });
  ipcMain.handle('memory2:legacySnapshot', () => {
    try { return memory2Store().legacySnapshot(memory2RootPath); } catch { return { entries: [], files: [] }; }
  });
  ipcMain.handle('memory2:projectId', (_, rootPath: string) => {
    try { return memory2Store().projectId(rootPath); } catch { return ''; }
  });

  // ---- Google Drive memory ------------------------------------------------
  ipcMain.handle('memory-drive:status', () => {
    try { return memoryDriveStore().status(); } catch (e: any) { return { configured: false, connected: false, clientIdSet: false, source: 'none', error: e?.message }; }
  });
  ipcMain.handle('memory-drive:configure', (_, opts: any) => {
    try { return memoryDriveStore().configure(opts ?? {}); } catch (e: any) { return { configured: false, connected: false, clientIdSet: false, source: 'none', error: e?.message }; }
  });
  ipcMain.handle('memory-drive:connect', (_, opts?: any) => {
    return memoryDriveStore().connect(opts ?? {}).catch((e: any) => ({ ok: false, error: e?.message ?? String(e) }));
  });
  ipcMain.handle('memory-drive:disconnect', () => memoryDriveStore().disconnect());
  ipcMain.handle('memory-drive:health', () => memoryDriveStore().health());
  ipcMain.handle('memory-drive:search', (_, tenantId: string, query: any) => memoryDriveStore().search(tenantId, query));
  ipcMain.handle('memory-drive:remoteChanges', (_, tenantId: string, since: number, limit?: number) => memoryDriveStore().remoteChanges(tenantId, since, limit));
  ipcMain.handle('memory-drive:pushChanges', (_, tenantId: string, changes: any[]) => memoryDriveStore().pushChanges(tenantId, changes));
  ipcMain.handle('memory-drive:backup', (_, tenantId: string) => memoryDriveStore().backup(tenantId));
  ipcMain.handle('memory-drive:restore', (_, tenantId: string) => memoryDriveStore().restore(tenantId));
  ipcMain.handle('memory-drive:restoreSnapshot', (_, tenantId: string) => memoryDriveStore().restoreSnapshot(tenantId));
  ipcMain.handle('memory-drive:putObject', (_, tenantId: string, key: string, content: string) => memoryDriveStore().putObject(tenantId, key, content));
  ipcMain.handle('memory-drive:getObject', (_, tenantId: string, key: string) => memoryDriveStore().getObject(tenantId, key));
  ipcMain.handle('memory-drive:usage', (_, tenantId: string) => memoryDriveStore().usage(tenantId));
  ipcMain.handle('memory-drive:devices', (_, tenantId: string) => memoryDriveStore().devices(tenantId));
  ipcMain.handle('memory-drive:revokeDevice', (_, tenantId: string, deviceId: string) => memoryDriveStore().revokeDevice(tenantId, deviceId));
  ipcMain.handle('memory-drive:deleteTenantData', (_, tenantId: string) => memoryDriveStore().deleteTenantData(tenantId));

  // ---- MCP -------------------------------------------------------------
  ipcMain.handle('mcp:list', async () => {
    const marketTools = await getDshMarketService().listChatTools().catch(() => []);
    return [...mcpManager.listTools(), ...marketTools];
  });
  ipcMain.handle('mcp:call', (_, server: string, tool: string, args: any) =>
    isDshChatServer(server)
      ? getDshMarketService().callChatTool(server, tool, args || {})
      : mcpManager.callTool(server, tool, args));
  ipcMain.handle('mcp:reload', async (_, rootPath?: string) => {
    await mcpManager.reload(readMcpConfig(rootPath), getShellEnv());
    const marketTools = await getDshMarketService().listChatTools().catch(() => []);
    return [...mcpManager.listTools(), ...marketTools];
  });
  ipcMain.handle('mcp:getConfig', () => readJSON('mcp.json', { mcpServers: {} }));
  ipcMain.handle('mcp:setConfig', async (_, cfg: any) => {
    writeJSON('mcp.json', cfg);
    await mcpManager.reload(readMcpConfig(), getShellEnv());
    const marketTools = await getDshMarketService().listChatTools().catch(() => []);
    return [...mcpManager.listTools(), ...marketTools];
  });

  // ---- Terminal (interactive shells, keyed by tab id) ---------------------
  ipcMain.handle('terminal:spawn', (_, id: string, cwd?: string) => {
    const existing = terminals.get(id);
    if (existing) {
      existing.kill();
      terminals.delete(id);
    }
    // Windows: the shell session starts with `chcp 65001` so cmd and every
    // program it runs emit UTF-8 — the OEM code page (GBK on Chinese Windows)
    // piped through a UTF-8 decode is the terminal-area mojibake.
    const { bin, args } = terminalShell(process.platform);
    // Non-interactive: an interactive (-i) shell on a non-TTY pipe drives the
    // line editor (ZLE), which spews carriage returns and redrawn prompts and
    // buries real output. A plain piped shell reads stdin line-by-line and runs
    // each command cleanly; the resolved login PATH is supplied via getShellEnv.
    // TERM=xterm-256color + FORCE_COLOR/CLICOLOR_FORCE make CLI tools (ls, grep,
    // git, npm…) emit ANSI color even though stdout is a pipe (not a TTY); the
    // renderer parses those escape codes into colored spans.
    const proc = spawn(bin, args, {
      cwd: cwd || os.homedir(),
      env: {
        ...getShellEnv(),
        TERM: 'xterm-256color',
        FORCE_COLOR: '1',
        CLICOLOR: '1',
        CLICOLOR_FORCE: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Chunk-safe decode: a multi-byte sequence split across two pipe chunks
    // would otherwise render as U+FFFD garbage.
    const outStream = new TerminalTextStream();
    const errStream = new TerminalTextStream();
    proc.stdout?.on('data', (data: Buffer) => {
      mainWindow?.webContents.send('terminal:data', { id, data: outStream.write(data) });
    });
    proc.stderr?.on('data', (data: Buffer) => {
      mainWindow?.webContents.send('terminal:data', { id, data: errStream.write(data) });
    });
    proc.on('close', (code: number | null) => {
      const tail = outStream.end() + errStream.end();
      if (tail) mainWindow?.webContents.send('terminal:data', { id, data: tail });
      mainWindow?.webContents.send('terminal:exit', { id, code: code ?? 0 });
      terminals.delete(id);
    });
    terminals.set(id, proc);
    return true;
  });

  ipcMain.handle('terminal:write', (_, id: string, data: string) => {
    terminals.get(id)?.stdin?.write(data);
    return true;
  });

  ipcMain.handle('terminal:kill', (_, id: string) => {
    const proc = terminals.get(id);
    proc?.kill();
    terminals.delete(id);
    return true;
  });

  // ---- Remote control (phone) ------------------------------------------
  ipcMain.handle('remote:start', async (_, opts?: { tunnel?: boolean; tunnelConfig?: any }) => {
    const { port, token } = await remoteServer.start(app.getPath('userData'));
    // Forward phone commands + connection-count changes to the renderer once.
    if (!remoteWired) {
      remoteWired = true;
      remoteServer.on('command', (cmd) => mainWindow?.webContents.send('remote:command', cmd));
      remoteServer.on('clients', (n) => mainWindow?.webContents.send('remote:clients', n));
    }
    if (opts?.tunnel && !remoteTunnelUrl) {
      // Platform-adaptive: fetch the matching cloudflared (mac/win) on demand
      // when nothing is bundled or already installed.
      const cfg = opts.tunnelConfig || {};
      if ((cfg.method || 'cloudflared') === 'cloudflared') {
        // No-op when already present; downloads the matching darwin/windows binary once.
        await installCloudflared().catch(() => {});
      }
      const r = await startTunnel(port, getShellEnv(), opts.tunnelConfig || {});
      if (r.url) remoteTunnelUrl = `${r.url}/?t=${token}`;
      else return { ...remoteStatus(), tunnelError: r.error || 'failed', tunnelDetail: r.detail };
    }
    return remoteStatus();
  });

  ipcMain.handle('remote:stop', () => {
    stopTunnel();
    remoteTunnelUrl = null;
    remoteServer.stop();
    return remoteStatus();
  });

  ipcMain.handle('remote:status', () => remoteStatus());

  // Renderer (source of truth) pushes a state frame → fan out to every phone.
  ipcMain.handle('remote:publish', (_, frame: any) => {
    remoteServer.publish(frame);
    return true;
  });

  // Optional connection password (extra login factor). Persisted by the renderer.
  ipcMain.handle('remote:setPassword', (_, pw: string | null) => {
    remoteServer.setPassword(pw);
    return remoteStatus();
  });

  // One-click ngrok install (downloads the official agent into userData/bin).
  ipcMain.handle('remote:installNgrok', () => installNgrok());
  ipcMain.handle('remote:installCloudflared', () => installCloudflared());

  // Forcibly disconnect a connected phone.
  ipcMain.handle('remote:kick', (_, id: string) => {
    remoteServer.kick(id);
    return remoteStatus();
  });

  // ---- Live preview (built-in browser) ---------------------------------
  // Wire the manager's streams to the renderer once; the panel subscribes on
  // mount and can come and go without the dev server noticing.
  previewManager.setEnv(getShellEnv());
  if (!previewWired) {
    previewWired = true;
    previewManager.on('status', (st) => mainWindow?.webContents.send('preview:status', st));
    previewManager.on('log', (entry) => mainWindow?.webContents.send('preview:log', entry));
    previewManager.on('reload', () => mainWindow?.webContents.send('preview:reload'));
  }

  ipcMain.handle('preview:detect', (_, cwd: string) => detectPreview(cwd));
  ipcMain.handle('preview:start', (_, opts: { cwd: string; command?: string | null }) => previewManager.start(opts));
  ipcMain.handle('preview:stop', () => previewManager.stop());
  ipcMain.handle('preview:status', () => previewManager.getStatus());
  ipcMain.handle('preview:openExternal', async (_, url: string) => {
    if (!/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  // ---- Computer control (one selected app window) ----------------------
  // Every one of these is a no-op until the user flips the master switch in the
  // panel; the controller itself refuses otherwise, so a compromised renderer
  // can't turn it on by calling `act` directly.
  computerPreview.register(ipcMain);
  ipcMain.handle('computer:status', (event) => { computerPreview.assertMain(event); return computerController.status(); });
  ipcMain.handle('computer:setEnabled', (event, on: boolean) => {
    computerPreview.assertMain(event);
    computerController.setEnabled(!!on);
    computerPreview.statusChanged(!on);
    return computerController.status();
  });
  ipcMain.handle('computer:requestPermissions', (event) => {
    computerPreview.assertMain(event);
    const status = computerController.requestPermissions();
    computerPreview.statusChanged();
    return status;
  });
  ipcMain.handle('computer:openScreenSettings', async (event) => {
    computerPreview.assertMain(event);
    await requestScreenRecordingAccess();
    computerPreview.statusChanged();
  });
  ipcMain.handle('computer:screenshot', async (event, expectedRevision?: number) => {
    computerPreview.assertMain(event);
    return computerPreview.capture(expectedRevision);
  });
  ipcMain.handle('computer:act', (event, req) => {
    computerPreview.assertMain(event);
    return computerPreview.runAction(req);
  });
  ipcMain.handle('computer:panic', async (event) => {
    computerPreview.assertMain(event);
    computerPreview.clearShot();
    const stopping = computerController.panic();
    computerPreview.statusChanged(true);
    await stopping;
    computerPreview.statusChanged(true);
    return computerController.status();
  });

  // ---- Screenshot (user region capture + annotate) ------------------------
  // Unlike computer:screenshot (agent eyes, downscaled), this returns the full
  // native-resolution screen so the region crop stays sharp.
  ipcMain.handle('screenshot:capture', () => captureScreenOnce());
  // WeChat-style flow: hide the app when it would appear in its own shot, grab
  // clean pixels, then reveal the already-warmed overlay with the image. When
  // the app is in the background, capture starts immediately (no hide wait).
  ipcMain.handle('screenshot:begin', async () => {
    if (shotOverlay && !shotOverlay.isDestroyed() && shotOverlay.isVisible()) {
      shotOverlay.focus();
      return { ok: true };
    }
    if (shotStarting) return { ok: true };
    shotStarting = true;
    try {
      const targetDisplay = getScreenshotDisplay();
      const mainVisible = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
      const mainFocused = mainVisible && !!mainWindow?.isFocused();
      shotHidMain = mainFocused;
      if (mainFocused) {
        // Let the compositor drop our window before grabbing pixels. This is
        // the only deliberate wait in the hot path; fullscreen spaces animate,
        // so they get a little longer.
        const wait = mainWindow?.isFullScreen() ? 380 : 70;
        mainWindow?.hide();
        await delay(wait);
      }
      const cap = await captureScreenOnce(targetDisplay);
      if ('error' in cap) {
        reshowMainAfterShot();
        // The failure card lives in the main window; bring it forward so the
        // user actually sees the permission/error explanation.
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
        return { ok: false, error: cap.error, needsPermission: cap.needsPermission };
      }
      try {
        const overlay = await prepareShotOverlay(targetDisplay);
        await showShotOverlay(overlay, cap);
        return { ok: true };
      } catch (err) {
        console.error('screenshot overlay failed', err);
        shotImage = null;
        reshowMainAfterShot();
        return { ok: false, error: 'empty' };
      }
    } catch (err) {
      console.error('screenshot failed', err);
      reshowMainAfterShot();
      return { ok: false, error: 'empty' };
    } finally {
      shotStarting = false;
    }
  });
  // The overlay window pulls the pixels on mount (cold-start safety) and is
  // pushed the latest session on every new shot.
  ipcMain.handle('screenshot:get-image', () =>
    shotImage ? { ...shotImage, session: shotSession } : { error: 'empty' });
  ipcMain.handle('screenshot:ready', (event, session: number) => {
    if (shotOverlay && !shotOverlay.isDestroyed() && event.sender === shotOverlay.webContents) {
      resolveShotReady(Number(session));
    }
    return { ok: true };
  });
  ipcMain.handle('screenshot:finish', (_, dataUrl: string) => {
    const url = String(dataUrl || '');
    hideShotOverlay();
    if (url.startsWith('data:image/')) {
      mainWindow?.webContents.send('screenshot:result', url);
      // Copy natively so it also works when the app is in the background
      // (renderer clipboard writes require a focused document).
      try {
        clipboard.writeImage(nativeImage.createFromDataURL(url));
      } catch {}
    }
    return { ok: true };
  });
  ipcMain.handle('screenshot:cancel', () => {
    hideShotOverlay();
    return { ok: true };
  });
  ipcMain.handle('screenshot:save', async (_, dataUrl: string) => {
    // The overlay stays above ordinary windows: drop it below the save dialog
    // while the dialog is up, otherwise the dialog opens underneath it.
    const lowered = !!shotOverlay && !shotOverlay.isDestroyed();
    if (lowered) shotOverlay?.setAlwaysOnTop(false);
    try {
      const { filePath, canceled } = await dialog.showSaveDialog({
        defaultPath: `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
        filters: [{ name: 'PNG', extensions: ['png'] }],
      });
      if (canceled || !filePath) return { ok: false };
      const base64 = String(dataUrl).split(',')[1] || '';
      fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
      return { ok: true, path: filePath };
    } finally {
      if (lowered && shotOverlay && !shotOverlay.isDestroyed()) {
        shotOverlay.setAlwaysOnTop(true, shotWindowLevel);
        shotOverlay.focus();
      }
    }
  });
  ipcMain.handle('screenshot:open-settings', async (event) => {
    computerPreview.assertMain(event);
    await requestScreenRecordingAccess();
    computerPreview.statusChanged();
    return { ok: true };
  });
  ipcMain.handle('screenshot:relaunch', () => {
    app.relaunch();
    app.quit();
    return { ok: true };
  });
  // Customizable global hotkey. Registration lives here (main) so it works
  // while the app is in the background; the renderer only stores the string.
  ipcMain.handle('screenshot:set-shortcut', (_, accelerator: string | null) => {
    if (screenshotAccelerator) {
      try { globalShortcut.unregister(screenshotAccelerator); } catch {}
      screenshotAccelerator = null;
    }
    if (!accelerator) return { ok: true };
    try {
      const ok = globalShortcut.register(accelerator, () => {
        mainWindow?.webContents.send('screenshot:trigger');
      });
      if (ok) screenshotAccelerator = accelerator;
      return { ok };
    } catch {
      return { ok: false };
    }
  });

  // ---- Official Auto-Screenshot Plugin ------------------------------------
  // Captures the ConeCode app window, active preview webview, or full display
  // so the agent can visually inspect all modified UI locations right after edits.
  ipcMain.handle('auto-screenshot:capture', async (_event, opts?: {
    target?: 'auto' | 'window' | 'preview' | 'screen';
    delayMs?: number;
    saveToDisk?: boolean;
    label?: string;
  }) => {
    const requestedTarget = opts?.target || 'auto';
    const delayMs = Math.max(0, Math.min(3000, Number(opts?.delayMs ?? 0)));
    if (delayMs > 0) await delay(delayMs);

    let capture: ScreenCapture | null = null;
    let resolvedTarget: 'window' | 'preview' | 'screen' = 'window';

    const captureWebContents = async (wc: Electron.WebContents): Promise<ScreenCapture | null> => {
      try {
        const image = await wc.capturePage();
        if (image.isEmpty()) return null;
        const size = image.getSize();
        if (!size.width || !size.height) return null;
        return { dataUrl: image.toDataURL(), width: size.width, height: size.height };
      } catch {
        return null;
      }
    };

    if (requestedTarget === 'preview') {
      const { webContents } = await import('electron');
      const webview = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview' && !wc.isDestroyed());
      if (webview) {
        capture = await captureWebContents(webview);
        resolvedTarget = 'preview';
      }
    }

    if (!capture && (requestedTarget === 'window' || requestedTarget === 'auto' || requestedTarget === 'preview')) {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        capture = await captureWebContents(mainWindow.webContents);
        resolvedTarget = 'window';
      }
    }

    if (!capture && (requestedTarget === 'screen' || requestedTarget === 'auto')) {
      const screenCap = await captureScreenOnce();
      if ('error' in screenCap) {
        return { ok: false, error: screenCap.error, needsPermission: screenCap.needsPermission };
      }
      capture = screenCap;
      resolvedTarget = 'screen';
    }

    if (!capture) {
      return { ok: false, error: 'Unable to capture screenshot for target: ' + requestedTarget };
    }

    const timestamp = Date.now();
    let savedPath: string | undefined;
    if (opts?.saveToDisk) {
      try {
        const dir = path.join(app.getPath('userData'), 'auto-screenshots');
        fs.mkdirSync(dir, { recursive: true });
        const safeLabel = (opts.label || resolvedTarget)
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'shot';
        savedPath = path.join(dir, `${timestamp}-${safeLabel}.png`);
        const base64 = capture.dataUrl.split(',')[1] || '';
        fs.writeFileSync(savedPath, Buffer.from(base64, 'base64'));
      } catch {
        savedPath = undefined;
      }
    }

    return {
      ok: true,
      dataUrl: capture.dataUrl,
      width: capture.width,
      height: capture.height,
      target: resolvedTarget,
      timestamp,
      ...(savedPath ? { savedPath } : {}),
    };
  });
}
