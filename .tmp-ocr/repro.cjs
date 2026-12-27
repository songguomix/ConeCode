const path = require('path');
const { createServer } = require('vite');
const pw = require(path.resolve("cua/node_modules/playwright-core"));
const CHROME = '/Users/pinecones/Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell';

// Build a synthetic desktop screenshot (light wallpaper + colored blocks)
function makeShotDataUrl(width, height) {
  // minimal valid PNG via canvas in page instead; here placeholder 1x1
  return null;
}

(async () => {
  const server = await createServer({ server: { port: 5207, host: '127.0.0.1' }, logLevel: 'error' });
  await server.listen();
  const browser = await pw.chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });

  await page.addInitScript(() => {
    const c = document.createElement('canvas');
    c.width = 1440; c.height = 900;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 1440, 900);
    g.addColorStop(0, '#7c5cff'); g.addColorStop(0.5, '#22c55e'); g.addColorStop(1, '#f59e0b');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1440, 900);
    ctx.fillStyle = '#ffffff'; ctx.font = '32px sans-serif';
    ctx.fillText('Wallpaper background for screenshot test', 120, 160);
    const dataUrl = c.toDataURL('image/png');
    window.electronAPI = {
      screenshot: {
        onImage: () => () => {},
        onReset: () => () => {},
        getImage: async () => ({ dataUrl, width: 1440, height: 900, session: 1 }),
        ready: async () => ({ ok: true }),
        cancel: async () => ({ ok: true }),
        finish: async () => ({ ok: true }),
        save: async () => ({ ok: true }),
      },
    };
  });

  await page.goto('http://127.0.0.1:5207/#screenshot', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('img[alt=""]', { timeout: 15000 });
  await page.waitForTimeout(500);

  // Drag a region
  await page.mouse.move(200, 150);
  await page.mouse.down();
  await page.mouse.move(1000, 650, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);

  const barInfo = await page.evaluate(() => {
    const bar = document.querySelector('[role="toolbar"]');
    const r = bar.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, bg: getComputedStyle(bar).backgroundColor };
  });
  console.log('BAR_INITIAL', JSON.stringify(barInfo));

  // Click text tool
  const textBtn = page.locator('button[aria-label="Text"], button[aria-label="文字"], button[aria-label="文本"]').first();
  console.log('TEXT_BTN_COUNT', await page.locator('button[aria-label]').allInnerTexts().catch(() => []));
  const labels = await page.locator('[role="toolbar"] button').evaluateAll(btns => btns.map(b => b.getAttribute('aria-label')));
  console.log('TOOLBAR_LABELS', JSON.stringify(labels));

  const textLabel = labels.find(l => /text|文字|文本/i.test(l));
  await page.click(`[role="toolbar"] button[aria-label="${textLabel}"]`);
  // Click on canvas to place text
  await page.mouse.click(350, 300);
  await page.waitForTimeout(150);
  const focusInfo = await page.evaluate(() => {
    const ta = document.querySelector('textarea');
    return {
      hasTextarea: !!ta,
      activeTag: document.activeElement && document.activeElement.tagName,
      activeIsTa: document.activeElement === ta,
      taRect: ta ? ta.getBoundingClientRect().toJSON() : null,
      taColor: ta ? getComputedStyle(ta).color : null,
      taFontSize: ta ? getComputedStyle(ta).fontSize : null,
    };
  });
  console.log('AFTER_PLACE_CLICK', JSON.stringify(focusInfo));

  await page.keyboard.type('Hello 测试', { delay: 30 });
  await page.waitForTimeout(150);
  const afterType = await page.evaluate(() => {
    const ta = document.querySelector('textarea');
    return { value: ta ? ta.value : null, activeIsTa: document.activeElement === ta };
  });
  console.log('AFTER_TYPE', JSON.stringify(afterType));
  await page.screenshot({ path: path.resolve('.tmp-ocr/repro-text-open.png') });

  // Commit via Ctrl+Enter (also test plain click on canvas behavior)
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(150);
  const afterCommit = await page.evaluate(() => ({ hasTa: !!document.querySelector('textarea') }));
  console.log('AFTER_COMMIT', JSON.stringify(afterCommit));

  // Open color palette
  const colorLabel = labels.find(l => /color|颜色|色彩/i.test(l));
  await page.click(`[role="toolbar"] button[aria-label="${colorLabel}"]`);
  await page.waitForTimeout(200);
  const paletteInfo = await page.evaluate(() => {
    const bar = document.querySelector('[role="toolbar"]');
    const swatches = Array.from(bar.querySelectorAll('button[title^="#"]'));
    return {
      count: swatches.length,
      rects: swatches.map(s => s.getBoundingClientRect().toJSON()),
      parentRect: swatches[0]?.parentElement.parentElement.getBoundingClientRect().toJSON(),
    };
  });
  console.log('PALETTE', JSON.stringify(paletteInfo));
  await page.screenshot({ path: path.resolve('.tmp-ocr/repro-palette.png') });

  // Pick red and see bar + active tool color change
  const redSwatch = page.locator(`[role="toolbar"] button[title="#ff3b30"]`);
  if (await redSwatch.count()) {
    await redSwatch.click();
    await page.waitForTimeout(200);
  }
  const barAfterColor = await page.evaluate(() => {
    const bar = document.querySelector('[role="toolbar"]');
    const active = bar.querySelector('button[aria-pressed="true"]');
    const dot = bar.querySelector('button[title] span.rounded-full');
    return {
      barBg: getComputedStyle(bar).backgroundColor,
      activeBg: active ? getComputedStyle(active).backgroundColor : null,
      dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
    };
  });
  console.log('BAR_AFTER_COLOR', JSON.stringify(barAfterColor));

  await browser.close();
  await server.close();
})().catch((e) => { console.error(e); process.exit(1); });
