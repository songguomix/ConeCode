import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthorizationScopeSchema, EnvironmentSchema } from '../src/protocol/schemas.js';
import { RuntimeService } from '../src/service/runtime-service.js';
import { screenshotToGlobal } from '../src/drivers/desktop/macos-driver.js';

describe('whole-computer scope', () => {
  it('is an explicit desktop scope and never the default', () => {
    const app = EnvironmentSchema.parse({ kind: 'desktop' });
    expect(app.scope).toBe('app');
    expect(EnvironmentSchema.parse({ kind: 'desktop', scope: 'computer' }).scope).toBe('computer');
    expect(EnvironmentSchema.safeParse({ kind: 'desktop', scope: 'everything' }).success).toBe(false);
    expect(AuthorizationScopeSchema.parse({}).allowComputer).toBe(false);
  });

  it('adds the multi-display origin back to screenshot-local points so left/top displays are not misclicked', () => {
    // Two 2x displays side by side: left display is 1440pt wide, so the union
    // starts at global x = -1440. A click in the left display's screenshot
    // must land at a negative global Quartz x.
    const meta = {
      path: '/tmp/x.png', width: 5760, height: 1920, viewportWidth: 2880, viewportHeight: 960,
      scaleX: 2, scaleY: 2, scrollX: 0, scrollY: 0, offsetX: 0, offsetY: 0, devicePixelRatio: 2, fullPage: false,
    };
    expect(screenshotToGlobal([200, 100], meta, { x: -1440, y: -40 })).toEqual({ x: -1340, y: 10 });
    // Main display only (origin 0,0) and legacy observations without screenOrigin behave as before.
    expect(screenshotToGlobal([200, 100], meta, { x: 0, y: 0 })).toEqual({ x: 100, y: 50 });
    expect(screenshotToGlobal([200, 100], meta, undefined)).toEqual({ x: 100, y: 50 });
  });

  describe('service authorization', () => {
    const dirs: string[] = [];
    afterEach(async () => {
      await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it('rejects a whole-computer task without allowComputer, before any driver starts', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'cua-computer-scope-'));
      dirs.push(dir);
      const service = new RuntimeService({ dataDir: dir, recoverOnStart: false, monitorIntervalMs: 0 });
      try {
        await service.start();
        const input = {
          goal: 'Read the whole computer',
          acceptance: [{ kind: 'custom' as const, description: 'never runs' }],
          environment: { kind: 'desktop' as const, scope: 'computer' as const },
          authorization: { allowDesktop: true },
          model: { provider: 'scripted' },
          script: [],
        };
        await expect(service.createTask(input)).rejects.toMatchObject({
          code: 'AUTHORIZATION_DENIED',
        });
      } finally {
        await service.close();
      }
    });
  });
});
