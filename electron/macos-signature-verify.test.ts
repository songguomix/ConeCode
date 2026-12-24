import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const scriptPath = path.resolve(__dirname, '../scripts/verify-macos-signature.mjs');

const SELF_SIGNED_INFO = [
  'Executable=/tmp/ConeCode.app/Contents/MacOS/ConeCode',
  'Identifier=com.conecode.app',
  'CodeDirectory v=20400 size=617 flags=0x0(none) hashes=9+7 location=embedded',
  'Signature size=1686',
  'Authority=ConeCode',
  'TeamIdentifier=not set',
].join('\n');
const SELF_SIGNED_DR = 'designated => identifier "com.conecode.app" and certificate root = H"acd28ee5f24b9cd554b6de6bcad7ce365b56af4c"';

const ADHOC_INFO = [
  'Identifier=com.conecode.app',
  'CodeDirectory v=20400 size=617 flags=0x2(adhoc) hashes=9+7 location=embedded',
  'Signature=adhoc',
].join('\n');
const ADHOC_DR = 'designated => cdhash H"81e0402055bdd7ff283dac8ceef775fa24c8acbf"';

describe('verify-macos-signature.mjs', () => {
  let dir: string;
  let fakeCodesign: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-sig-verify-'));
    fakeCodesign = path.join(dir, 'codesign');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeFakeCodesign(info: string, dr: string, failVerify = false): void {
    const script = `#!/bin/sh
if [ "$1" = "--verify" ]; then
  ${failVerify ? 'echo "invalid signature" >&2; exit 1' : 'exit 0'}
fi
case "$1" in
  -dvv) cat >&2 <<'EOF'\n${info}\nEOF\nexit 0 ;;
  -d) cat <<'EOF'\n${dr}\nEOF\nexit 0 ;;
esac
exit 1
`;
    fs.writeFileSync(fakeCodesign, script, { mode: 0o755 });
  }

  function runCli(): { status: number | null; output: string } {
    const res = spawnSync(process.execPath, [scriptPath, '/fake/ConeCode.app', 'com.conecode.app'], {
      env: { ...process.env, CODESIGN_BIN: fakeCodesign },
      encoding: 'utf8',
    });
    return { status: res.status, output: `${res.stdout}${res.stderr}` };
  }

  it('accepts a certificate-root DR that is stable across builds', () => {
    writeFakeCodesign(SELF_SIGNED_INFO, SELF_SIGNED_DR);
    const res = runCli();
    expect(res.status, res.output).toBe(0);
    expect(res.output).toContain('certificate root = H"acd28ee5');
  });

  it('rejects ad-hoc builds whose DR only binds the build cdhash', () => {
    writeFakeCodesign(ADHOC_INFO, ADHOC_DR);
    const res = runCli();
    expect(res.status).not.toBe(0);
    expect(res.output).toContain('ad-hoc');
  });

  it('rejects cdhash-only DR even if info does not flag ad-hoc', () => {
    writeFakeCodesign(SELF_SIGNED_INFO, ADHOC_DR);
    expect(runCli().status).not.toBe(0);
  });

  it('rejects bundles whose signature fails deep verification', () => {
    writeFakeCodesign(SELF_SIGNED_INFO, SELF_SIGNED_DR, true);
    expect(runCli().status).not.toBe(0);
  });

  it('rejects a different signed bundle identifier', () => {
    writeFakeCodesign(SELF_SIGNED_INFO.replace('com.conecode.app', 'com.example.other'), SELF_SIGNED_DR);
    const res = runCli();
    expect(res.status).not.toBe(0);
    expect(res.output).toContain('com.example.other');
  });

  it('passes against the real self-signed ConeCode certificate on a fixture bundle', () => {
    if (process.platform !== 'darwin') return;
    // Skip if the developer keychain does not have the project's signing identity.
    try {
      execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { stdio: 'pipe' }).toString();
    } catch {
      return;
    }
    const identities = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    if (!identities.includes('"ConeCode"')) return;

    const appDir = path.join(dir, 'Fixture.app');
    fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.conecode.app</string><key>CFBundleExecutable</key><string>Fixture</string></dict></plist>`);
    fs.copyFileSync('/bin/echo', path.join(appDir, 'Contents', 'MacOS', 'Fixture'));
    execFileSync('/usr/bin/codesign', ['--force', '--sign', 'ConeCode', '--timestamp=none', appDir]);

    // Two builds with different bundle content have different cdhashes but share one DR.
    fs.mkdirSync(path.join(appDir, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'Contents', 'Resources', 'payload.txt'), 'build-1');
    execFileSync('/usr/bin/codesign', ['--force', '--sign', 'ConeCode', '--timestamp=none', appDir]);
    const infoStderr = () => {
      const out = spawnSync('/usr/bin/codesign', ['-dvvv', appDir], { encoding: 'utf8' });
      return out.stderr.match(/^CDHash=(.+)$/m)?.[1] || '';
    };
    const cdhash1 = infoStderr();
    const res1 = spawnSync(process.execPath, [scriptPath, appDir, 'com.conecode.app'], { encoding: 'utf8' });
    expect(res1.status, res1.stderr).toBe(0);

    fs.writeFileSync(path.join(appDir, 'Contents', 'Resources', 'payload.txt'), 'build-2-changed');
    execFileSync('/usr/bin/codesign', ['--force', '--sign', 'ConeCode', '--timestamp=none', appDir]);
    const res2 = spawnSync(process.execPath, [scriptPath, appDir, 'com.conecode.app'], { encoding: 'utf8' });
    expect(res2.status, res2.stderr).toBe(0);
    const cdhash2 = infoStderr();
    expect(cdhash1).not.toBe('');
    expect(cdhash2).not.toBe(cdhash1);
    expect(res1.stdout).toBe(res2.stdout);
    expect(res1.stdout).toContain('certificate root = H"acd28ee5');
  });
});
