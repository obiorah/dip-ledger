// pnpm --filter station apk: builds the station app as an APK that needs no Metro, in Expo's cloud (docs/station-device.md).
//
// The upload has no git folder, so the commit goes along in a file: error reports name it (NFR-13, app.config.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import console from 'node:console';
import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

const station = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: station, encoding: 'utf8' }).trim();

if (git('status', '--porcelain')) {
  console.error(
    'There are changes that are not committed, so no commit would describe this build. Commit or undo them.',
  );
  process.exit(1);
}
const commit = git('rev-parse', 'HEAD').slice(0, 12);
const note = resolve(station, 'build-commit.txt');
writeFileSync(note, `${commit}\n`);
console.log(`Building ${commit}`);
try {
  const { status } = spawnSync('eas', ['build', '-p', 'android', '--profile', 'phone-check'], {
    cwd: station,
    stdio: 'inherit',
    // Windows finds eas.cmd only through a shell.
    shell: process.platform === 'win32',
    env: { ...process.env, EAS_NO_VCS: '1', EAS_PROJECT_ROOT: resolve(station, '../..') },
  });
  process.exitCode = status ?? 1;
} finally {
  rmSync(note, { force: true });
}
