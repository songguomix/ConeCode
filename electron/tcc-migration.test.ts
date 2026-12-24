import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isNonAdhocSignatureInfo,
  planStaleTccResets,
  readCodesignInfo,
  runTccMigrationOnce,
  type TccMigrationRuntime,
  type TccService,
} from './tcc-migration';

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/tmp' },
  systemPreferences: { getMediaAccessStatus: () => 'granted', isTrustedAccessibilityClient: () => true },
}));

const CERT_SIGNED_INFO = [
  'Executable=/Applications/ConeCode.app/Contents/MacOS/ConeCode',
  'Identifier=com.conecode.app',
  'CodeDirectory v=20400 size=617 flags=0x0(none) hashes=9+7 location=embedded',
  'Signature size=1686',
  'Authority=ConeCode',
].join('\n');

const ADHOC_INFO = [
  'Identifier=com.conecode.app',
  'CodeDirectory v=20400 size=617 flags=0x2(adhoc) hashes=9+7 location=embedded',
  'Signature=adhoc',
].join('\n');

describe('macOS stale TCC migration', () => {
  let dir: string;
  let resetService: ReturnType<typeof vi.fn<(service: TccService, bundleId: string) => void>>;
  let codesignInfo: ReturnType<typeof vi.fn<(execPath: string) => string>>;
  let rt: TccMigrationRuntime;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-tcc-test-'));
    resetService = vi.fn<(service: TccService, bundleId: string) => void>();
    codesignInfo = vi.fn<(execPath: string) => string>(() => CERT_SIGNED_INFO);
    rt = {
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/ConeCode.app/Contents/MacOS/ConeCode',
      bundleId: 'com.conecode.app',
      markerPath: path.join(dir, 'tcc-migration.json'),
      codesignInfo,
      resetService: (service, bundleId) => resetService(service, bundleId),
      screenGranted: () => false,
      accessibilityGranted: () => false,
    };
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('detects ad-hoc vs certificate-backed signatures from codesign -dvv output', () => {
    expect(isNonAdhocSignatureInfo(ADHOC_INFO)).toBe(false);
    expect(isNonAdhocSignatureInfo(CERT_SIGNED_INFO)).toBe(true);
    expect(isNonAdhocSignatureInfo('Identifier=x\nflags=0x2(adhoc)')).toBe(false);
  });

  it('never plans resets on ad-hoc builds, dev builds, non-mac, or after migration', () => {
    const base = { platform: 'darwin' as const, isPackaged: true, alreadyMigrated: false, nonAdhocSigned: true, screenGranted: false, accessibilityGranted: false };
    expect(planStaleTccResets({ ...base, nonAdhocSigned: false })).toEqual([]);
    expect(planStaleTccResets({ ...base, isPackaged: false })).toEqual([]);
    expect(planStaleTccResets({ ...base, platform: 'win32' })).toEqual([]);
    expect(planStaleTccResets({ ...base, alreadyMigrated: true })).toEqual([]);
  });

  it('clears only ungranted stale services once and writes the marker', () => {
    rt.accessibilityGranted = () => true;
    const done = runTccMigrationOnce(rt);
    expect(done).toEqual(['ScreenCapture']);
    expect(resetService).toHaveBeenCalledExactlyOnceWith('ScreenCapture', 'com.conecode.app');
    expect(fs.existsSync(rt.markerPath)).toBe(true);

    resetService.mockClear();
    expect(runTccMigrationOnce(rt)).toEqual([]);
    expect(resetService).not.toHaveBeenCalled();
  });

  it('never resets permissions that are already granted and still records migration', () => {
    rt.screenGranted = () => true;
    rt.accessibilityGranted = () => true;
    expect(runTccMigrationOnce(rt)).toEqual([]);
    expect(resetService).not.toHaveBeenCalled();
    expect(fs.existsSync(rt.markerPath)).toBe(true);
  });

  it('skips ad-hoc builds without writing the marker, so a later signed build still migrates', () => {
    codesignInfo.mockReturnValue(ADHOC_INFO);
    expect(runTccMigrationOnce(rt)).toEqual([]);
    expect(resetService).not.toHaveBeenCalled();
    expect(fs.existsSync(rt.markerPath)).toBe(false);

    codesignInfo.mockReturnValue(CERT_SIGNED_INFO);
    expect(runTccMigrationOnce(rt)).toEqual(['ScreenCapture', 'Accessibility']);
    expect(resetService).toHaveBeenCalledTimes(2);
  });

  it('continues past a failing tccutil service and does not repeat resets later', () => {
    resetService.mockImplementation((service: TccService) => {
      if (service === 'Accessibility') throw new Error('tccutil refused');
    });
    expect(runTccMigrationOnce(rt)).toEqual(['ScreenCapture', 'Accessibility']);
    expect(fs.existsSync(rt.markerPath)).toBe(true);
    resetService.mockClear();
    runTccMigrationOnce(rt);
    expect(resetService).not.toHaveBeenCalled();
  });

  it('reads real codesign -dvv output from stderr on macOS binaries', () => {
    if (process.platform !== 'darwin') return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-codesign-probe-'));
    try {
      const bin = path.join(dir, 'probe');
      fs.copyFileSync('/bin/echo', bin);
      execSync(`codesign --force --sign - --timestamp=none "${bin}"`, { stdio: 'ignore' });
      expect(isNonAdhocSignatureInfo(readCodesignInfo(bin))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does nothing on non-mac platforms', () => {
    rt.platform = 'win32';
    expect(runTccMigrationOnce(rt)).toEqual([]);
    expect(codesignInfo).not.toHaveBeenCalled();
    expect(resetService).not.toHaveBeenCalled();
  });
});
