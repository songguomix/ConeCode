import { describe, expect, it } from 'vitest';
import { MacDesktopDriver } from '../src/drivers/desktop/macos-driver.js';
import { newId } from '../src/protocol/ids.js';
import type { Observation, ScreenshotMeta } from '../src/protocol/schemas.js';

const WINDOW = {
  windowId: 42,
  pid: 100,
  appName: 'TextEdit',
  bundleId: 'com.apple.TextEdit',
  title: 'Doc',
  bounds: { x: 100, y: 50, width: 800, height: 600 },
  scale: 2,
};

function screenshotMeta(): ScreenshotMeta {
  return {
    artifactId: newId('art'),
    path: '/tmp/mock.jpg',
    width: 800,
    height: 600,
    viewportWidth: 800,
    viewportHeight: 600,
    scaleX: 1,
    scaleY: 1,
    scrollX: 0,
    scrollY: 0,
    offsetX: 0,
    offsetY: 0,
    devicePixelRatio: 1,
    fullPage: false,
  };
}

/**
 * All helper IPC is mocked in-memory: no native process is spawned and no
 * synthetic mouse event ever reaches the user's desktop.
 */
function mockDriver(options: { frontmostPid?: number } = {}) {
  const ops: string[] = [];
  const clickParams: Array<Record<string, unknown>> = [];
  const driver = new MacDesktopDriver(
    { taskId: newId('task'), runId: newId('run'), sessionId: newId('ses') },
    { kind: 'desktop', scope: 'app', appName: 'TextEdit' },
    { save: async () => ({}) } as never,
  );
  const internal = driver as unknown as {
    started: boolean;
    statusCache: Record<string, unknown>;
    observedWindow: typeof WINDOW;
    helper: { call: (op: string, params?: Record<string, unknown>) => Promise<unknown> };
  };
  internal.started = true;
  internal.observedWindow = WINDOW;
  internal.statusCache = { eventAccess: true, screenRecording: true };
  internal.helper = {
    async call(op: string, params: Record<string, unknown> = {}) {
      ops.push(op);
      if (op === 'windows') {
        return {
          windows: [WINDOW],
          frontmost: { appName: 'TextEdit', bundleId: WINDOW.bundleId, pid: options.frontmostPid ?? 100, windowId: 42 },
        };
      }
      if (op === 'status') {
        return {
          platform: 'darwin',
          accessibility: true,
          eventAccess: true,
          screenRecording: true,
          screens: [],
          frontmost: { appName: 'TextEdit', bundleId: WINDOW.bundleId, pid: 100, windowId: 42 },
        };
      }
      if (op === 'activate') return { frontmost: true, pid: WINDOW.pid };
      if (op === 'click') {
        clickParams.push(params);
        return { x: params.x, y: params.y, count: 1 };
      }
      return {};
    },
  };
  return { driver, ops, clickParams };
}

function observation(): Observation {
  return {
    schemaVersion: 1,
    id: newId('obs'),
    taskId: 'task_00000000-0000-0000-0000-000000000001',
    runId: 'run_00000000-0000-0000-0000-000000000001',
    sessionId: 'ses_00000000-0000-0000-0000-000000000001',
    surfaceId: 'desktop_app:textedit:42',
    generation: 1,
    at: new Date().toISOString(),
    interface: { kind: 'desktop', appName: 'TextEdit', windowId: 42 },
    screenshot: screenshotMeta(),
    visibleText: '',
    targets: [],
    frames: [],
    coverage: { textTruncated: false, targetsTruncated: false, hiddenTargets: 0, offscreenTargets: 0, crossOriginFrames: 0, shadowRoots: 0, openDialogs: 0, coverageNotes: [], unreadableRegions: [] },
    redactions: [],
  };
}

describe('desktop click pipeline (mocked helper, no real input)', () => {
  it('runs freshness + scoped click with 2 window queries and 0 redundant status IPC calls', async () => {
    const { driver, ops, clickParams } = mockDriver();
    await driver.freshness();
    await driver.execute({
      id: newId('act'),
      sessionId: 'ses_00000000-0000-0000-0000-000000000001',
      taskId: 'task_00000000-0000-0000-0000-000000000001',
      action: { tool: 'desktop.click', x: 200, y: 100, button: 'left', clickCount: 1 },
      reason: 'test',
      expected: [],
      observation: observation(),
    } as never);
    expect(ops).toEqual(['windows', 'windows', 'click']);
    expect(clickParams).toHaveLength(1);
  });

  it('activates the scoped app via mocked IPC when it is not frontmost, before clicking', async () => {
    const { driver, ops } = mockDriver({ frontmostPid: 999 });
    await driver.execute({
      id: newId('act'),
      sessionId: 'ses_00000000-0000-0000-0000-000000000001',
      taskId: 'task_00000000-0000-0000-0000-000000000001',
      action: { tool: 'desktop.click', x: 200, y: 100, button: 'left', clickCount: 1 },
      reason: 'test',
      expected: [],
      observation: observation(),
    } as never);
    expect(ops[0]).toBe('windows');
    expect(ops).toContain('activate');
    expect(ops.at(-1)).toBe('click');
    expect(ops).not.toContain('status');
  });
});
