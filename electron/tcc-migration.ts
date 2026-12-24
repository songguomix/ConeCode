import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, systemPreferences } from 'electron';

const MARKER_FILE = 'tcc-stable-signing-migration.json';
const MARKER_CONTENT = JSON.stringify({ version: 1 }) + '\n';

export type TccService = 'ScreenCapture' | 'Accessibility';

export interface TccMigrationState {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  alreadyMigrated: boolean;
  nonAdhocSigned: boolean;
  screenGranted: boolean;
  accessibilityGranted: boolean;
}

/**
 * Older releases shipped ad-hoc signed (cdhash-only designated requirement).
 * After switching to a certificate-signed build, TCC can keep a stale row for
 * the bundle ID whose Settings toggle looks ON while csreq rejects the new binary.
 * Reset only the services that are currently not granted, at most once, and
 * never on an ad-hoc build itself.
 */
export function planStaleTccResets(state: TccMigrationState): TccService[] {
  if (state.platform !== 'darwin' || !state.isPackaged || state.alreadyMigrated || !state.nonAdhocSigned) {
    return [];
  }
  const services: TccService[] = [];
  if (!state.screenGranted) services.push('ScreenCapture');
  if (!state.accessibilityGranted) services.push('Accessibility');
  return services;
}

export function isNonAdhocSignatureInfo(info: string): boolean {
  if (/\bSignature=adhoc\b/.test(info) || /flags=0x[0-9a-f]+\(adhoc\)/.test(info)) return false;
  return /Signature size=[1-9]\d*/.test(info) || /^Authority=/m.test(info);
}

export interface TccMigrationRuntime {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  execPath: string;
  bundleId: string;
  markerPath: string;
  codesignInfo: (execPath: string) => string;
  resetService: (service: TccService, bundleId: string) => void;
  screenGranted: () => boolean;
  accessibilityGranted: () => boolean;
}

export function runTccMigrationOnce(rt: TccMigrationRuntime): TccService[] {
  if (rt.platform !== 'darwin' || !rt.isPackaged) return [];
  if (fs.existsSync(rt.markerPath)) return [];

  let nonAdhocSigned = false;
  try {
    nonAdhocSigned = isNonAdhocSignatureInfo(rt.codesignInfo(rt.execPath));
  } catch {
    nonAdhocSigned = false;
  }
  // Leave the marker unwritten for ad-hoc builds so a later signed update still migrates.
  if (!nonAdhocSigned) return [];

  const services = planStaleTccResets({
    platform: rt.platform,
    isPackaged: rt.isPackaged,
    alreadyMigrated: false,
    nonAdhocSigned,
    screenGranted: rt.screenGranted(),
    accessibilityGranted: rt.accessibilityGranted(),
  });

  for (const service of services) {
    try {
      rt.resetService(service, rt.bundleId);
    } catch {
      // Some services (e.g. Accessibility on newer macOS) may reject tccutil reset;
      // still continue and write the marker so we never wipe future user grants.
    }
  }

  try {
    fs.mkdirSync(path.dirname(rt.markerPath), { recursive: true });
    fs.writeFileSync(rt.markerPath, MARKER_CONTENT, { mode: 0o600 });
  } catch {}
  return services;
}

/** codesign writes -d diagnostics to stderr even on exit 0, so merge both streams. */
export function readCodesignInfo(execPath: string): string {
  const res = spawnSync('/usr/bin/codesign', ['-dvv', execPath], { encoding: 'utf8' });
  return `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
}

/** Production entry point: safe to fire-and-forget once on startup. */
export function migrateStaleMacPermissionsOnce(): void {
  const completed = runTccMigrationOnce({
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: app.getPath('exe'),
    bundleId: 'com.conecode.app',
    markerPath: path.join(app.getPath('userData'), MARKER_FILE),
    codesignInfo: readCodesignInfo,
    resetService: (service, bundleId) => {
      execFileSync('/usr/bin/tccutil', ['reset', service, bundleId], { stdio: 'ignore' });
    },
    screenGranted: () => systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibilityGranted: () => systemPreferences.isTrustedAccessibilityClient(false),
  });
  if (completed.length) {
    console.info('Cleared stale ad-hoc TCC entries once for:', completed.join(', '));
  }
}
