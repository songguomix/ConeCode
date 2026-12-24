import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Verify that a macOS .app bundle is signed with a persistent certificate
 * identity rather than ad-hoc signing.
 *
 * Ad-hoc builds get `designated => cdhash H"..."`, which changes on every build.
 * macOS TCC then treats every update as a new app and revokes Screen Recording
 * and Accessibility grants. A certificate-signed DR keeps `identifier` and
 * `certificate root` / `anchor` stable across builds.
 */
export function checkMacSignature({ bundleId, info, requirement }) {
  const errors = [];
  if (/\bSignature=adhoc\b/.test(info) || /flags=0x[0-9a-f]+\(adhoc\)/.test(info)) {
    errors.push('App is ad-hoc signed; macOS permissions reset on every build.');
  }
  if (!/Signature size=[1-9]\d*/.test(info) && !/^Authority=/m.test(info)) {
    errors.push('App has no CMS code signature.');
  }
  const idMatch = info.match(/^Identifier=(.+)$/m);
  const signedIdentifier = idMatch ? idMatch[1].trim() : null;
  if (signedIdentifier !== bundleId) {
    errors.push(`Signed identifier is ${signedIdentifier || 'missing'}, expected ${bundleId}.`);
  }

  const drLine = requirement
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('designated =>'));
  const dr = drLine ? drLine.slice('designated =>'.length).trim() : '';
  if (!dr) {
    errors.push('Missing designated requirement in codesign output.');
  } else {
    if (!dr.includes(`identifier "${bundleId}"`)) {
      errors.push(`Designated requirement does not bind bundle identifier ${bundleId}: ${dr}`);
    }
    if (!/\b(certificate|anchor)\b/.test(dr)) {
      errors.push(`Designated requirement is not anchored to a signing certificate: ${dr}`);
    }
    if (/^cdhash\b/.test(dr)) {
      errors.push(`Designated requirement only matches this build's cdhash: ${dr}`);
    }
  }
  return { errors, designatedRequirement: dr, identifier: signedIdentifier };
}

const codesignBin = process.env.CODESIGN_BIN || '/usr/bin/codesign';

function runCodesignInfo(args) {
  // codesign writes -d diagnostics to stderr and exits 0.
  const res = spawnSync(codesignBin, args, { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`codesign ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return `${res.stdout}\n${res.stderr}`;
}

export function verifyMacApp(appPath, bundleId = 'com.conecode.app') {
  execFileSync(codesignBin, ['--verify', '--deep', '--strict', appPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  const info = runCodesignInfo(['-dvv', appPath]);
  const requirement = runCodesignInfo(['-d', '-r-', appPath]);
  const result = checkMacSignature({ bundleId, info, requirement });
  if (result.errors.length) {
    throw new Error(`macOS signature verification failed for ${appPath}:\n- ${result.errors.join('\n- ')}`);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [appPath, bundleId] = process.argv.slice(2);
  if (!appPath) {
    console.error('Usage: node scripts/verify-macos-signature.mjs <App.app> [bundleId]');
    process.exit(1);
  }
  try {
    const { designatedRequirement } = verifyMacApp(appPath, bundleId || 'com.conecode.app');
    console.log(`Verified stable macOS code signature: ${designatedRequirement}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
