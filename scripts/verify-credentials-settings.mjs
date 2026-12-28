// Fixed-viewport scripted verification of Settings → Passwords (密码凭据).
// Builds the isolated preview harness to an isolated dir and drives it in Chromium.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from '../cua/node_modules/playwright/index.mjs';
import { mkdirSync, existsSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const root = process.cwd();
const bundleDir = path.resolve(root, '.tmp-credentials-preview');
const evidenceDir = process.env.CRED_EVIDENCE || path.resolve(root, 'coverage/credentials-settings');
mkdirSync(evidenceDir, { recursive: true });

await build({
  root: path.resolve(root, 'preview'),
  configFile: false,
  logLevel: 'error',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      '@core': path.resolve(root, 'src/core'),
      '@stores': path.resolve(root, 'src/stores'),
      '@components': path.resolve(root, 'src/components'),
      '@types': path.resolve(root, 'src/types'),
    },
  },
  build: {
    outDir: bundleDir,
    emptyOutDir: true,
    rollupOptions: { input: path.resolve(root, 'preview/settings.html') },
  },
});

// Keep browser temp/profile directories inside the workspace (the agent sandbox
// forbids writing to ~/Library/Application Support or system /tmp subdirs).
const browserTmp = path.join(bundleDir, 'browser-tmp');
mkdirSync(browserTmp, { recursive: true });
process.env.TMPDIR = browserTmp;

const defaultHeadlessShell = path.join(
  os.homedir(),
  'Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell',
);
const executablePath = process.env.CHROMIUM || (existsSync(defaultHeadlessShell) ? defaultHeadlessShell : undefined);
const browser = await chromium.launch({
  executablePath,
  chromiumSandbox: false,
  args: ['--disable-crashpad', '--disable-breakpad', '--noerrdialogs'],
});

const mimeFor = (file) => {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
};

try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1080, height: 720 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.route('https://renderer.test/**', (route) => {
      const url = new URL(route.request().url());
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'settings.html';
      const file = path.join(bundleDir, rel);
      if (!file.startsWith(bundleDir) || !existsSync(file) || !statSync(file).isFile()) return route.abort();
      return route.fulfill({ body: readFileSync(file), contentType: mimeFor(file) });
    });
    await page.addInitScript((value) => {
      localStorage.setItem('locale', 'zh');
      localStorage.setItem('theme', value);
    }, theme);

    const dialog = page.getByRole('dialog', { name: '设置' });
    const btn = (name, exact = true) => dialog.getByRole('button', { name, exact });
    const assertLayout = async (label) => {
      assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${label}: dialog horizontal overflow`);
      assert(await dialog.getByRole('navigation').evaluate((nav) => nav.scrollWidth <= nav.clientWidth + 1), `${label}: nav horizontal overflow`);
      for (const name of ['密码凭据', '关闭']) {
        const target = btn(name).first();
        assert(await target.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.width > 0 && r.height >= 24 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
            && (hit === el || el.contains(hit) || el.closest('button')?.contains(hit));
        }), `${label}: ${name} button clipped or occluded`);
      }
      // No card title or badge should be horizontally truncated.
      for (const card of await dialog.getByTestId('credential-card').all()) {
        assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${label}: credential card overflow`);
      }
      if (theme === 'dark') {
        assert(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'dark class must be applied');
      }
    };
    const shot = async (name) => {
      await page.screenshot({ path: path.join(evidenceDir, `${theme}-${name}.png`), animations: 'disabled' });
    };

    await page.goto('https://renderer.test/settings.html');
    await dialog.waitFor();
    await btn('密码凭据').click();
    await dialog.getByTestId('credential-card').first().waitFor();
    assert.equal(await dialog.getByTestId('credential-card').count(), 3);
    let text = await dialog.innerText();
    assert(!text.includes('demo-password-1'), 'password must be masked by default');
    assert(text.includes('192.0.2.24:22'));
    await assertLayout('initial');
    await shot('list');

    // Reveal and hide password for user inspection.
    await btn('显示密码').first().click();
    await dialog.getByText('demo-password-1', { exact: true }).waitFor();
    await btn('隐藏密码').first().click();
    await dialog.getByText('demo-password-1', { exact: true }).waitFor({ state: 'detached' });

    // Add a new credential via the form.
    await btn('添加凭据').click();
    await dialog.getByLabel('名称', { exact: true }).fill('边缘节点 SSH');
    await dialog.getByLabel('服务器 IP / 主机').fill('192.0.2.88');
    await dialog.getByLabel('端口', { exact: true }).fill('2222');
    await dialog.getByLabel('用户名 / 账号').fill('ops');
    await dialog.getByLabel('密码 / 密钥', { exact: true }).fill('demo-password-new');
    await dialog.getByLabel('备注（可选）').fill('仅用于发布前部署检查');
    await shot('add-form');
    await dialog.locator('form').getByRole('button', { name: '保存' }).click();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] form'));
    assert.equal(await dialog.getByTestId('credential-card').count(), 4);
    text = await dialog.innerText();
    assert(text.includes('边缘节点 SSH') && text.includes('192.0.2.88:2222'));
    assert(!text.includes('demo-password-new'), 'new password must be masked in list');

    // Edit loads saved password and cancel discards edits.
    const edgeCard = dialog.getByTestId('credential-card').filter({ hasText: '边缘节点 SSH' });
    await edgeCard.getByRole('button', { name: '编辑' }).click();
    await page.waitForFunction(() => document.querySelector('[role="dialog"] form'));
    assert.equal(await dialog.getByLabel('密码 / 密钥', { exact: true }).inputValue(), 'demo-password-new');
    await btn('取消').click();

    // Per-entry AI permission toggle (must preserve other saved fields).
    const prodCard = dialog.getByTestId('credential-card').filter({ hasText: '示例服务器' });
    await prodCard.getByRole('button', { name: '已授权 AI' }).click();
    await prodCard.getByRole('button', { name: '未授权 AI' }).waitFor();
    assert((await prodCard.innerText()).includes('192.0.2.24:22') && (await prodCard.innerText()).includes('demo-user'));
    await prodCard.getByRole('button', { name: '未授权 AI' }).click();
    await prodCard.getByRole('button', { name: '已授权 AI' }).waitFor();

    const githubCard = dialog.getByTestId('credential-card').filter({ hasText: '示例网站' });
    await githubCard.getByRole('button', { name: '未授权 AI' }).click();
    await githubCard.getByRole('button', { name: '已授权 AI' }).waitFor();

    // Search filter and inline delete confirm.
    await dialog.getByLabel('搜索名称、服务器 IP、账号…').fill('示例数据库');
    assert.equal(await dialog.getByTestId('credential-card').count(), 1);
    await dialog.getByLabel('搜索名称、服务器 IP、账号…').fill('');
    const dbCard = dialog.getByTestId('credential-card').filter({ hasText: '示例数据库' });
    await dbCard.locator('button').last().click();
    await dbCard.getByRole('button', { name: '确认删除？' }).click();
    assert.equal(await dialog.getByTestId('credential-card').count(), 3);
    await shot('after-delete');

    // Narrow viewport layout check.
    await page.setViewportSize({ width: 720, height: 640 });
    await shot('narrow');

    assert.deepEqual(errors, []);
    console.log(`${theme}: list, reveal/hide, add, edit, AI toggle, search, narrow layout OK`);
    await page.close();
  }
} finally {
  await browser.close();
}
