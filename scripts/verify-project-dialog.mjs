// Run after npm run build. Use the production UI with only native folder operations stubbed.
import { chromium } from '../cua/node_modules/playwright/index.mjs';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';

const dir = process.env.PROJECT_EVIDENCE || 'coverage/project-dialog';
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, chromiumSandbox: true });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1080, height: 720 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://renderer.test' || !/^\/(index.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: path.resolve('dist', url.pathname.slice(1)) });
    });
    await page.addInitScript(value => {
      localStorage.setItem('locale', 'zh');
      localStorage.setItem('theme', value);
      localStorage.setItem('conecode.viewMode', 'work');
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
    await page.evaluate(bad => { window.electronAPI.fs.stat = async p => p === bad ? null : { isDirectory: true }; }, missing);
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
    await dialog.getByRole('textbox').fill('接口服务');
    await pick([api, web]);
    await dialog.getByRole('textbox').nth(1).fill('网站');
    await pick([]);
    await pick([web, demo, missing]);
    assert.equal(await dialog.getByRole('textbox').count(), 4);
    await button('创建').click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await saved(), null);
    await button(`从列表移除 ${missing}`).and(page.locator(':focus')).waitFor();
    await shot('invalid');
    await button(`从列表移除 ${missing}`).click();
    await shot('selected');
    await button('创建').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await saved(), { [api]: '接口服务', [web]: '网站', [demo]: 'web' });
    await page.reload();
    await open();
    await dialog.getByRole('combobox').selectOption(api);
    assert.equal(await dialog.getByRole('textbox').inputValue(), '接口服务');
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
    assert.equal(Object.keys(await saved()).length, 3);
    await page.setViewportSize({ width: 1080, height: 720 });
    await open();
    await pick([api]);
    await pick([]);
    await button('添加文件夹').and(page.locator(':focus')).waitFor();
    assert.equal(await dialog.getByRole('textbox').inputValue(), '接口服务');
    await button(`从列表移除 ${api}`).click();
    await button('添加文件夹').and(page.locator(':focus')).waitFor();
    await button('取消').click();
    assert.deepEqual(errors, []);
    console.log(theme, 'batch, rename, cancel, deduplication, retry, persistence, narrow window OK');
    await page.close();
  }
} finally {
  await browser.close();
}
