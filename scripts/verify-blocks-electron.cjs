// Offline smoke test of the built Electron main, preload and renderer. No user profile.
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const dir = path.resolve(process.env.BLOCK_EVIDENCE || path.join(root, 'coverage', `blocks-${Date.now()}`));
  fs.mkdirSync(dir, { recursive: true });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cc-layout-')));
  const result = require('node:child_process').spawnSync(
    require('electron'),
    [__filename, `--user-data-dir=${home}`, '--disable-background-networking'],
    {
      cwd: home,
      timeout: 30000,
      stdio: 'inherit',
      env: {
        HOME: home,
        USERPROFILE: home,
        BLOCK_EVIDENCE: dir,
        PATH: process.env.PATH,
        SHELL: '/bin/sh',
        npm_config_offline: 'true',
        TMPDIR: home,
      },
    },
  );
  process.exitCode = result.status === 0 && fs.existsSync(path.join(home, 'smoke-ok')) ? 0 : 1;
} else {
  const { app, session } = require('electron');
  const home = process.env.HOME;
  assert(path.basename(home).startsWith('cc-layout-') && fs.realpathSync(home) === fs.realpathSync(process.cwd()));
  for (const key of ['home', 'appData', 'userData', 'sessionData']) app.setPath(key, home);
  const deny = () => {
    throw Error('Network disabled for local smoke test');
  };
  global.fetch = async () => deny();
  for (const proto of ['node:http', 'node:https']) require(proto).request = require(proto).get = deny;
  app
    .whenReady()
    .then(() =>
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (_, done) => done({ cancel: true }),
      ),
    );
  app.once('browser-window-created', (_, win) => {
    const web = win.webContents;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const evalUI = (code) => web.executeJavaScript(code);
    const until = async (code) => {
      for (let i = 0; i < 80; i++) {
        if (await evalUI(code)) return;
        await wait(50);
      }
      throw Error(`Missing ${code}`);
    };
    const shot = async (name) => {
      await wait(350);
      const image = await web.capturePage();
      assert(!image.isEmpty());
      fs.writeFileSync(path.join(process.env.BLOCK_EVIDENCE, `electron-${name}.png`), image.toPNG());
    };
    web.once('did-finish-load', async () => {
      try {
        assert(web.getURL().startsWith('file:'));
        assert(web.getLastWebPreferences().contextIsolation);
        await until('window.electronAPI?.model && document.querySelector(".sidebar-reveal-trigger") !== null');
        await shot('default');
        await evalUI(`document.querySelector('.sidebar-reveal-trigger').click()`);
        await until(`document.querySelector('.workbench-sidebar [aria-haspopup=menu]')!==null`);
        await evalUI(`document.querySelector('.workbench-sidebar [aria-haspopup=menu]').click()`);
        await until(`document.querySelectorAll('[role=menuitem]').length===10`);
        await evalUI(`Array.from(document.querySelectorAll('[role=menuitem]')).pop().click()`);
        await until(`document.querySelector('.cc-dialog[open]')!==null`);
        win.setSize(900, 600);
        web.setZoomFactor(1.25);
        await shot('editor');
        assert(await evalUI(`document.querySelector('.cc-dialog').contains(document.activeElement)`));
        fs.writeFileSync(path.join(home, 'smoke-ok'), 'ok');
        console.log('Electron smoke OK', process.versions.electron, win.getSize(), web.getZoomFactor());
        app.quit();
      } catch (e) {
        console.error(e.message);
        app.exit(1);
      }
    });
  });
  require(path.join(root, 'dist-electron', 'main.js'));
}
