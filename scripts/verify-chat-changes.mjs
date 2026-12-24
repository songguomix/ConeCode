// Visual & interaction verification for chat process blocks and bottom changes island.
import { chromium } from '../cua/node_modules/playwright/index.mjs';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const dir = process.env.CHAT_CHANGE_EVIDENCE || `coverage/chat-changes-${Date.now()}`;
mkdirSync(dir, { recursive: true });
const baseUrl = process.env.CHAT_PREVIEW_URL || 'http://127.0.0.1:5199/chat.html';
const browser = await chromium.launch({ chromiumSandbox: false });
const errors = [];

try {
  // 1. Applied changes + merged process block (light, zh)
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${baseUrl}`);
  await page.locator('.process-block').waitFor();
  await page.waitForTimeout(450);

  const processCount = await page.locator('.process-block').count();
  assert.equal(processCount, 1, 'consecutive read/edit/command batches should merge into one process block');
  assert.equal(await page.locator('dialog').count(), 0, 'no inline change dialogs or review cards in transcript');
  assert.equal(await page.getByText('5 步', { exact: true }).count(), 1, 'merged process block shows 5 steps');
  await page.screenshot({ path: `${dir}/01-collapsed.png` });

  // Expand the merged process block, then one step's tool output.
  await page.locator('.process-block button[aria-expanded]').first().click();
  await page.waitForTimeout(350);
  await page.locator('.process-step button:not([disabled])').first().click();
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.process-step pre').first().isVisible(), true, 'step output expands');
  await page.screenshot({ path: `${dir}/02-process-expanded.png` });

  // Open the bottom floating changes island.
  await page.locator('.changes-island button[aria-controls]').click();
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.changes-island-panel').isVisible(), true, 'island drawer opens');
  assert.equal(await page.locator('dialog').count(), 0, 'diff review happens inline inside the island, not a modal');
  await page.screenshot({ path: `${dir}/03-island-open.png` });

  // Inline undo confirmation on applied file change.
  await page.getByRole('button', { name: '撤销改动' }).click();
  await page.waitForTimeout(200);
  await page.getByText('只撤销这个工作区改动？').waitFor();
  await page.screenshot({ path: `${dir}/04-undo-confirm.png` });
  await page.getByRole('button', { name: '取消', exact: true }).click();

  // Switch to command records tab.
  await page.getByRole('tab', { name: /命令执行/ }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${dir}/05-commands-tab.png` });
  await page.close();

  // 2. Pending file + command approvals auto-open the island once.
  const pending = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  pending.on('pageerror', (error) => errors.push(error.message));
  await pending.goto(`${baseUrl}?pending=1`);
  await pending.locator('.changes-island-panel').waitFor({ state: 'visible' });
  await pending.waitForTimeout(450);
  await pending.locator('p[title="/preview/conecode/src/core/status.ts"]').first().waitFor();
  await pending.screenshot({ path: `${dir}/06-pending-island.png` });

  // Approve pending file via island button.
  await pending.getByRole('button', { name: '应用', exact: true }).click();
  await pending.getByText('已应用', { exact: true }).first().waitFor();

  // Review pending command individually.
  await pending.getByRole('tab', { name: /命令执行/ }).click();
  await pending.getByRole('button', { name: /npm run typecheck/ }).first().click();
  await pending.getByRole('button', { name: '执行', exact: true }).waitFor();
  await pending.screenshot({ path: `${dir}/07-pending-command.png` });
  await pending.close();

  // 3. Dark theme + narrow chat column.
  const narrow = await browser.newPage({ viewport: { width: 720, height: 860 }, locale: 'zh-CN', colorScheme: 'dark' });
  narrow.on('pageerror', (error) => errors.push(error.message));
  await narrow.goto(`${baseUrl}?theme=dark`);
  await narrow.locator('.changes-island button[aria-controls]').click();
  await narrow.waitForTimeout(400);
  const bounds = await narrow.locator('.changes-island-panel').boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 720, `panel fits viewport: ${JSON.stringify(bounds)}`);
  await narrow.screenshot({ path: `${dir}/08-dark-narrow.png` });
  await narrow.close();

  assert.deepEqual(errors, [], `no page errors: ${errors.join('; ')}`);
  console.log('PASS chat changes island verification. Evidence:', dir);
} finally {
  await browser.close();
}
