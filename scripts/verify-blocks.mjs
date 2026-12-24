// Exercise the production renderer with its built-in browser bridge, entirely offline.
import { chromium } from '../cua/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
const base = process.argv.includes('--baseline');
const dir = process.env.BLOCK_EVIDENCE || `coverage/blocks-${Date.now()}`;
mkdirSync(dir, { recursive: true });
const prefix = `${dir}/${base ? 'base' : 'current'}`;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://renderer.test' || !/^\/(index.html|assets\/[\w.-]+)$/.test(url.pathname))
      return route.abort();
    return route.fulfill({ path: path.resolve('dist', url.pathname.slice(1)) });
  });
  await page.addInitScript(() => {
    localStorage.setItem('locale', 'zh');
    if (!localStorage.theme) localStorage.theme = 'light';
  });
  const shot = async (name) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${prefix}-${name}.png` });
    const overflow = await page
      .locator('.cc-dialog,.cc-ui,.cc-block,.cc-dock,.cc-widget,.cc-scroll')
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.scrollWidth > n.clientWidth + 2)
          .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
      );
    console.log(name, overflow);
    assert.deepEqual(overflow, []);
  };
  const metrics = [];
  const cd = await page.context().newCDPSession(page);
  for (let i = 0; i < 3; i++) {
    await page.goto('https://renderer.test/index.html');
    await page.locator('.sidebar-reveal-trigger').waitFor();
    const mount = await page.evaluate(() => performance.now());
    await page.keyboard.press('Control+b');
    await page.locator('.workbench-sidebar').waitFor();
    const toggle = await page.evaluate(() => performance.now());
    await page.waitForTimeout(650);
    const handle = await page.getByRole('separator').first().boundingBox();
    await page.mouse.move(handle.x + 3, handle.y + 80);
    await page.mouse.down();
    const t = performance.now();
    await page.mouse.move(handle.x + 83, handle.y + 80, { steps: 24 });
    await page.mouse.up();
    const drag = performance.now() - t;
    const width = await page.locator('.workbench-sidebar').evaluate((el) => el.offsetWidth);
    assert(width >= 330);
    await page.getByRole('separator').first().press('Home');
    await page.getByRole('separator').first().dblclick();
    if (!base)
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem('conecode.blocks.v1'))?.layout.blocks.find((b) => b.id === 'sidebar')
            ?.size === 260,
      );
    await cd.send('HeapProfiler.collectGarbage');
    metrics.push({
      mount,
      toggle: toggle - mount,
      drag,
      width,
      heap: (await cd.send('Runtime.getHeapUsage')).usedSize,
    });
  }
  console.log(browser.version(), metrics, errors);
  writeFileSync(`${prefix}-metrics.json`, JSON.stringify(metrics));
  await shot('workbench');
  await page.locator('[aria-haspopup=menu]').first().click();
  await shot('menu');
  if (!base) {
    await page.getByRole('menuitem', { name: '终端' }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: '编辑布局' }).count(), 0);
  }
  const closeMenu = () => page.locator('.fixed.inset-0.z-40').first().click({ position: { x: 500, y: 300 } });
  await closeMenu();
  await page.locator('.workbench-sidebar button[title="设置"]').click();
  await shot('settings');

  if (!base) {
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
    const settings = async () => {
      await page.locator('.workbench-sidebar button[title="设置"]').click();
      await button('界面与个性化').click();
    };
    const closeSettings = () => button('关闭', page.getByRole('dialog')).click();
    const menu = () => page.locator('.workbench-sidebar [aria-haspopup=menu]').click();
    const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('conecode.blocks.v1')));
    const start = async () => {
      await page.reload();
      await page.locator('.sidebar-reveal-trigger').waitFor();
      await page.keyboard.press('Control+b');
      await page.locator('.workbench-sidebar').waitFor();
    };
    const draft = page.locator('.chat-composer textarea').first();
    await button('界面与个性化').click();
    await shot('adaptation');
    await closeSettings();
    await draft.fill('unsaved test draft');
    const node = await draft.elementHandle();
    await settings();
    await button('编辑布局').click();
    await shot('edit');
    const panel = page.locator('[data-block=background]');
    await panel.locator('.cc-grip').dragTo(page.locator('[data-region=top]'));
    await page.locator('[data-region=top] [data-block=background]').waitFor();
    await shot('drop');
    await button('撤销').click();
    await page.locator('[data-region=menu] [data-block=background]').waitFor();
    await button('终端隐藏').click();
    await button('取消').click();
    await menu();
    await page.getByRole('menuitem', { name: '终端' }).waitFor();
    await closeMenu();
    await settings();
    await button('编辑布局').click();
    await panel.locator('select').selectOption('top');
    await button('后台任务固定').click();
    await page.locator('[data-block=sidebar] input').press('ArrowRight');
    await button('完成').click();
    await page.locator('.cc-dock').waitFor();
    assert.equal(await node.evaluate((el) => el.isConnected && el.value), 'unsaved test draft');
    await start();
    await page.locator('.cc-dock').waitFor();
    const saved = await read();
    assert(saved.layout.blocks.find((b) => b.id === 'background').pinned);
    await settings();
    await button('区块管理').click();
    await shot('blocks');
    await page.locator('input[type=file][accept=".json"]').setInputFiles('examples/blocks/checklist.json');
    await button('授权并安装').waitFor();
    await shot('grant');
    await button('授权并安装').click();
    const widget = page.locator('.cc-dock [data-widget="sample.review"]');
    await widget.waitFor();
    await page.locator('[data-block="sample.review"] select').first().selectOption('top');
    await closeSettings();
    await button('已检查页面 +', widget).click();
    await widget.getByRole('checkbox').click();
    await widget.locator('input:checked').waitFor();
    await widget.getByRole('combobox').selectOption('2');
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem('conecode.blocks.v1')).layout.blocks.find((b) => b.id === 'sample.review')
          .values[2] === 2,
    );
    await start();
    await widget.waitFor();
    assert.equal(await widget.locator('output').innerText(), '1');
    assert(await widget.getByRole('checkbox').isChecked());
    assert.equal(await widget.getByRole('combobox').inputValue(), '2');
    await shot('widget');
    await settings();
    await button('区块管理').click();
    await page.locator('[data-block="sample.review"] summary').click();
    await button('卸载并保留位置').click();
    await page.getByText(/缺失，请重新安装/).waitFor();
    await closeSettings();
    await shot('missing');
    await settings();
    await button('恢复默认界面').click();
    await button('继续学习').waitFor();
    await shot('reset');
    await start();
    assert.equal(await page.locator('.cc-dock').count(), 0);
    await settings();
    await button('撤销恢复').click();
    await page.locator('.cc-dock').waitFor();
    await button('恢复默认界面').click();
    await button('继续学习').click();
    await closeSettings();
    await page.setViewportSize({ width: 640, height: 520 });
    await page.evaluate(() => (localStorage.theme = 'dark'));
    await start();
    await settings();
    await shot('small-dark');
    await button('编辑布局').click();
    await shot('small-edit');
    assert(
      await page.getByRole('dialog', { name: '编辑布局' }).evaluate((d) => d.contains(document.activeElement)),
    );
    await page.evaluate(() => {
      document.documentElement.style.zoom = '1.25';
    });
    await shot('zoom125');
    await page.evaluate(() => {
      document.documentElement.style.zoom = '';
    });
    await button('取消').click();
    await page.setViewportSize({ width: 1200, height: 800 });
    // Exercise real menu opens on three virtual dates, leaving the system clock alone.
    const today = Date.now();
    async function train() {
      for (let d = 2; d >= 0; d--) {
        await page.clock.setFixedTime(new Date(today - d * 86400000));
        for (let j = 0; j < (d ? 3 : 4); j++) {
          await menu();
          await page.getByRole('menuitem', { name: '后台任务' }).click();
          await button('关闭').first().click();
        }
        await page.waitForTimeout(550);
      }
    }
    await train();
    await button('忽略').click();
    await button('忽略').waitFor({ state: 'hidden' });
    assert.equal((await read()).learning.history[0].status, 'reject');
    await settings();
    await button('清除学习记录').click();
    await button('确认清除').click();
    await closeSettings();
    await train();
    await button('应用').waitFor();
    await shot('suggestion');
    await button('应用').click();
    await button('撤销').click();
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem('conecode.blocks.v1')).learning.history[0].status === 'undo',
    );
    assert.equal((await read()).learning.history[0].status, 'undo');
    await settings();
    await button('清除学习记录').click();
    await button('确认清除').click();
    await page.getByLabel('自适应模式').selectOption('auto');
    await closeSettings();
    await train();
    await menu();
    await shot('auto-before');
    await start();
    await button('撤销').waitFor();
    await menu();
    await shot('auto-after');
    assert.equal(await page.getByRole('menuitem').first().innerText(), '后台任务');
    await closeMenu();
    await button('撤销').click();
    await button('撤销').waitFor({ state: 'hidden' });
    await start();
    await menu();
    assert.equal(await page.getByRole('menuitem').first().innerText(), '终端');
    // The HTTP origin is fulfilled exclusively from dist. Stub only the desktop APIs
    // needed to create an isolated conversation with an offline model.
    await page.addInitScript(() => {
      localStorage.setItem('conecode.viewMode', 'work');
      let bridge;
      Object.defineProperty(window, 'electronAPI', {
        get: () => bridge,
        set: (api) => {
          bridge = api;
          api.provider.list = async () => [{ id: 'test', name: 'Offline', type: 'openai', enabled: true }];
          api.model.list = async () => [
            {
              id: 'offline',
              name: 'Offline',
              providerId: 'test',
              enabled: true,
              supportsText: true,
              supportsFunctionCalling: true,
              contextWindow: 128000,
              maxOutputTokens: 8192,
            },
          ];
          api.message.create = async (m) => m;
          api.conversation.create = async (data) => ({ ...data, id: 'local', createdAt: 1, updatedAt: 1 });
          api.conversation.update = async () => {};
          api.recent.add = async () => [];
          let i = 0;
          api.chat.stream = async (params) => {
            if (!params.tools?.some((t) => t.name === 'ui_propose'))
              return { choices: [{ message: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }] };
            const changes = JSON.stringify([
              { id: 'preview', zone: 'top' },
              {
                manifest: {
                  protocol: 1,
                  id: 'ai.focus',
                  version: '1.0.0',
                  name: '交付进度',
                  description: '本地记录',
                  zone: 'bottom',
                  permissions: [],
                  controls: [
                    { type: 'check', label: '类型检查' },
                    { type: 'counter', label: '验证次数' },
                  ],
                },
              },
            ]);
            const message =
              i++ % 2 === 0
                ? {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        id: 'proposal' + i,
                        type: 'function',
                        function: { name: 'ui_propose', arguments: JSON.stringify({ changes }) },
                      },
                    ],
                  }
                : { role: 'assistant', content: '任务结束' };
            return { choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] };
          };
        },
      });
    });
    await start();
    for (const action of ['拒绝', '应用变更']) {
      await draft.fill('请为 ConeCode 添加交付进度控件');
      await draft.press('Enter');
      try {
        await button(action).waitFor();
      } catch (e) {
        console.log(errors, (await page.locator('body').innerText()).slice(0, 600));
        throw e;
      }
      await shot('ai-' + (action === '拒绝' ? 'decline' : 'preview'));
      assert(!(await read()).layout.manifests.some((m) => m.id === 'ai.focus'));
      await button(action).click();
      await page
        .getByText('任务结束', { exact: true })
        .nth(action === '拒绝' ? 0 : 1)
        .waitFor();
    }
    const ai = page.locator('[data-widget="ai.focus"]');
    await ai.waitFor();
    await shot('ai-applied');
    await start();
    await ai.waitFor();
    await settings();
    await button('撤销布局变更').click();
    await ai.waitFor({ state: 'detached' });
    await closeSettings();
    await settings();
    await button('布局方案').click();
    await page.getByPlaceholder('布局名称').fill('测试方案');
    await button('保存方案').click();
    await button('切换').waitFor();
    const download = page.waitForEvent('download');
    await button('导出当前布局').click();
    const file = await (await download).path();
    await page.locator('input[type=file][accept=".json"]').setInputFiles(file);
    await button('应用布局').waitFor();
    await shot('profile');
    await button('应用布局').click();
    await closeSettings();
    await page.keyboard.press('Control+Shift+F10');
    await settings();
    await page.locator('.cc-ui input:checked').first().click();
    await button('自适应').waitFor();
    await closeSettings();
    // Mutate the isolated renderer's storage only to simulate corruption and a stale writer.
    await page.evaluate(() => localStorage.setItem('conecode.blocks.v1', '{'));
    await start();
    await page.getByText(/配置损坏/).waitFor();
    await shot('recovered');
    await button('恢复默认界面').click();
    await page.getByText(/学习已暂停/).waitFor();
    const peer = await page.context().newPage();
    await peer.route('**/*', (route) =>
      route.request().url() === 'https://renderer.test/peer'
        ? route.fulfill({ contentType: 'text/html', body: 'peer' })
        : route.abort(),
    );
    await peer.goto('https://renderer.test/peer');
    await peer.evaluate(() => {
      const k = 'conecode.blocks.v1';
      const d = JSON.parse(localStorage.getItem(k));
      d.revision += 10;
      localStorage.setItem(k, JSON.stringify(d));
    });
    await page.getByText(/其他窗口已更新/).waitFor();
    const latest = (await read()).revision;
    await button('恢复默认界面').click();
    await button('重新读取').click();
    assert.equal((await read()).revision, latest);
    await peer.close();
    assert.deepEqual(errors, []);
    console.log('BLOCK JOURNEY OK');
  }
} finally {
  await browser.close();
}
