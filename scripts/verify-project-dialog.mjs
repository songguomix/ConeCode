// Run after npm run build. Use the production UI with native folder/IPC operations stubbed.
import { chromium } from '../cua/node_modules/playwright/index.mjs';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
import path from 'node:path';

const dir = process.env.PROJECT_EVIDENCE || 'coverage/project-dialog';
mkdirSync(dir, { recursive: true });
const executablePath = process.env.CHROMIUM
  || path.join(homedir(), 'Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const browser = await chromium.launch({ executablePath, chromiumSandbox: false });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1080, height: 720 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://renderer.test' || !/^\/(index.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: path.resolve(process.env.PROJECT_DIST || 'dist', url.pathname.slice(1)) });
    });
    await page.addInitScript(value => {
      localStorage.setItem('locale', 'zh');
      localStorage.setItem('theme', value);
      localStorage.setItem('conecode.viewMode', 'work');

      // In-memory Electron IPC fixture so creating a project really mounts a
      // conversation and workspace in the production renderer.
      const read = (key, fallback) => {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
      };
      const write = (key, val) => localStorage.setItem(key, JSON.stringify(val));
      let seq = 0;
      const api = {
        dialog: { openFolder: async () => null, openFolders: async () => [] },
        fs: {
          stat: async () => ({ isDirectory: true, isFile: false }),
          readDir: async () => [],
          readFile: async () => null,
          readFileBase64: async () => null,
          glob: async () => ({ files: [] }),
        },
        conversation: {
          list: async () => read('__dialogConvs', []),
          create: async data => {
            const conv = { title: 'New Chat', ...data, id: `conv-${++seq}`, createdAt: seq, updatedAt: seq };
            const list = read('__dialogConvs', []);
            list.unshift(conv);
            write('__dialogConvs', list);
            write('__dialogCreateLog', [...read('__dialogCreateLog', []), { rootPath: data.rootPath, extraRoots: data.extraRoots ?? [] }]);
            return conv;
          },
          update: async (id, patch) => {
            write('__dialogConvs', read('__dialogConvs', []).map(c => c.id === id ? { ...c, ...patch } : c));
          },
          setArchived: async () => null,
          delete: async () => true,
        },
        message: { list: async () => [], counts: async () => ({}), create: async m => m },
        mcp: { reload: async () => [] },
        app: { getSystemInfo: async () => ({ platform: 'darwin', homedir: '/Users/demo' }), getVersion: async () => 'test' },
        settings: { get: async () => null },
        provider: { list: async () => [] },
        model: { list: async () => [] },
        favorite: { list: async () => [] },
        recent: { list: async () => [], add: async () => [] },
        memory: { list: async () => [] },
        skill: { list: async () => ({ global: [], project: [] }) },
      };
      window.electronAPI = new Proxy(api, {
        get(target, ns) {
          if (typeof target[ns] === 'object' && target[ns] !== null) return target[ns];
          return new Proxy(target[ns] || {}, {
            get(methods, method) {
              if (method in methods) return methods[method];
              return String(method).startsWith('on') ? () => () => {} : async () => undefined;
            },
          });
        },
      });
    }, theme);
    const sidebar = page.locator('.workbench-sidebar');
    const dialog = page.getByRole('dialog', { name: '创建项目' });
    const button = name => dialog.getByRole('button', { name, exact: true });
    const open = async () => {
      await page.locator('.sidebar-reveal-trigger,.workbench-sidebar').first().waitFor();
      if (!await sidebar.isVisible()) await page.keyboard.press('Control+b');
      await sidebar.getByRole('button', { name: '创建项目' }).click();
      await dialog.waitFor();
    };
    const pick = async paths => {
      await page.evaluate(result => { window.electronAPI.dialog.openFolders = async () => result; }, paths);
      await button('添加文件夹').click();
    };
    const shot = async name => {
      assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.contains(document.activeElement)));
      for (const name of ['添加文件夹', '取消', '创建']) {
        assert(await button(name).evaluate(el => {
          const rect = el.getBoundingClientRect();
          return rect.height >= 32 && rect.top >= 0 && rect.bottom <= innerHeight
            && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), `${name} must remain visible and unobstructed`);
      }
      await dialog.screenshot({ path: `${dir}/${theme}-${name}.png`, animations: 'disabled' });
    };
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('conecode.workProjects')));
    const api = '/Users/demo/Code/Api 服务';
    const web = '/Users/demo/Code/web';
    const demo = '/Users/demo/Code/演示/web';
    const missing = '/Users/demo/归档/旧项目';
    await page.goto('https://renderer.test/index.html');
    await open();
    await page.evaluate(bad => { window.electronAPI.fs.stat = async p => p === bad ? null : { isDirectory: true, isFile: false }; }, missing);
    assert(await button('创建').isDisabled());
    await shot('empty');
    assert.equal(await dialog.evaluate(el => getComputedStyle(el, '::backdrop').backdropFilter), 'none');
    assert(await sidebar.isVisible());
    await page.setViewportSize({ width: 720, height: 790 });
    const scrim = page.locator('.sidebar-reveal-scrim');
    await scrim.waitFor({ state: 'attached' });
    await sidebar.waitFor({ state: 'hidden' });
    assert(await scrim.isHidden());
    await page.screenshot({ path: `${dir}/${theme}-overlay.png`, animations: 'disabled' });
    await button('取消').click();
    await sidebar.waitFor();
    await scrim.waitFor();
    await open();
    await shot('overlay-dialog');
    await page.setViewportSize({ width: 1080, height: 720 });
    await sidebar.waitFor();
    // One shared workspace name input, not one project name per folder.
    await dialog.getByRole('textbox').fill('联合工作区');
    await pick([api, web]);
    assert.equal(await dialog.getByRole('textbox').count(), 1);
    assert.equal(await dialog.getByRole('textbox').inputValue(), '联合工作区');
    await pick([]);
    await pick([web, demo, missing]);
    assert.equal(await dialog.locator('ul li').count(), 5);
    await button('创建').click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await saved(), null);
    await button(`从列表移除 ${missing}`).and(page.locator(':focus')).waitFor();
    await shot('invalid');
    await button(`从列表移除 ${missing}`).click();
    await shot('selected');
    await button('创建').click();
    await dialog.waitFor({ state: 'hidden' });

    // One multi-root workspace: primary = first folder, others = extraRoots.
    assert.deepEqual(await saved(), { [api]: '联合工作区' });
    const createLog = await page.evaluate(() => JSON.parse(localStorage.getItem('__dialogCreateLog') || '[]'));
    assert.equal(createLog.length, 1, 'must not create one conversation per folder');
    assert.deepEqual(createLog[0], { rootPath: api, extraRoots: [web, demo] });
    const convs = await page.evaluate(() => JSON.parse(localStorage.getItem('__dialogConvs') || '[]'));
    assert.equal(convs.length, 1);
    assert.equal(convs[0].rootPath, api);
    assert.deepEqual(convs[0].extraRoots, [web, demo]);
    const currentGroups = sidebar.locator('button[aria-current="true"]');
    assert.equal(await currentGroups.count(), 1, 'workspace must stay on one primary project without jumping');
    assert.equal(await currentGroups.getAttribute('title'), api);
    await page.screenshot({ path: `${dir}/${theme}-after-create.png`, animations: 'disabled' });
    assert.equal(await sidebar.locator(`button[title="${api}"]`).count(), 1);
    assert.equal(await sidebar.locator(`button[title="${web}"]`).count(), 0, 'extra root must not be a separate project group');
    assert.equal(await sidebar.locator(`button[title="${demo}"]`).count(), 0, 'extra root must not be a separate project group');
    assert((await sidebar.locator(`button[title="${api}"]`).textContent()).includes('联合工作区'));

    await page.reload();
    await open();
    await dialog.getByRole('combobox').selectOption(api);
    assert.equal(await dialog.getByRole('textbox').inputValue(), '联合工作区');
    await button(`从列表移除 ${api}`).click();
    assert(await button('创建').isDisabled());
    await page.setViewportSize({ width: 380, height: 480 });
    await pick(Array.from({ length: 24 }, (_, i) => `/Users/demo/${'long path/'.repeat(10)}app-${i}`));
    await shot('narrow');
    await page.setViewportSize({ width: 320, height: 260 });
    await shot('short');
    assert(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight));
    assert(await dialog.getByRole('list').evaluate(el => el.clientHeight >= 32));
    assert(await dialog.getByRole('list').evaluate(el => el.scrollHeight > el.clientHeight));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(Object.keys(await saved()).length, 1);
    await page.setViewportSize({ width: 1080, height: 720 });
    await open();
    await pick([api]);
    await pick([]);
    await button('添加文件夹').and(page.locator(':focus')).waitFor();
    assert.equal(await dialog.getByRole('textbox').inputValue(), '联合工作区');
    await button(`从列表移除 ${api}`).click();
    await button('添加文件夹').and(page.locator(':focus')).waitFor();
    await button('取消').click();
    assert.deepEqual(errors, []);
    console.log(theme, 'multi-root workspace (no folder jumping), validation, persistence, narrow window OK');
    await page.close();
  }
} finally {
  await browser.close();
}
