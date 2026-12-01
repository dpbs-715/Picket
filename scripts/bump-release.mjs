import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import releaseIt from 'release-it';

const [version, option, ...extra] = process.argv.slice(2);
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')
  || (option !== undefined && option !== '--dry-run') || extra.length > 0) {
  console.error('Usage: pnpm release:bump X.Y.Z [--dry-run]');
  process.exit(1);
}

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dryRun = option === '--dry-run';
const checkArgs = ['scripts/package-dmg.mjs', '--check-version-only'];
execFileSync(process.execPath, checkArgs, { stdio: 'inherit' });
await releaseIt({ config: '.release-it.json', ci: true, increment: version, 'dry-run': dryRun });
if (!dryRun) {
  execFileSync(process.execPath, [...checkArgs, '--tag', `v${version}`], { stdio: 'inherit' });
}
