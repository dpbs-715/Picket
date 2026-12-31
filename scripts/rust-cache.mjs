import { lstatSync } from 'node:fs';
import { join } from 'node:path';

const cleanScopes = new Map([
  ['clean:picket', ['--profile', 'dev', '-p', 'picket']],
  ['clean:debug', ['--profile', 'dev']],
  ['clean:rust', []],
]);
const cachePaths = [
  'target', 'target/debug', 'target/debug/build', 'target/debug/build/picket',
  'target/debug/incremental', 'target/release', 'target-smoke',
];

export function runRustCache(action, extras, native, run) {
  const directory = (path) => lstatSync(join(native, path), { throwIfNoEntry: false });
  if (action === 'cache:status') {
    if (extras.length) throw new Error('Usage: pnpm cache:status');
    const paths = cachePaths.filter((path) => directory(path)?.isDirectory());
    if (paths.length) run('du', ['-sh', ...paths], native);
    else console.log('No Rust build directories found.');
    return;
  }

  const flags = cleanScopes.get(action);
  if (!flags || extras.length > 1 || (extras.length && extras[0] !== '--dry-run')) {
    throw new Error('Usage: pnpm <clean:picket|clean:debug|clean:rust> [--dry-run]');
  }
  // Cargo can traverse intermediate directories when cleaning a single package.
  for (const path of ['.', 'target', 'target/debug', 'target/debug/build', 'target/debug/build/picket', 'target/debug/incremental']) {
    if (directory(path)?.isSymbolicLink()) throw new Error(`Refusing to clean through a symlink at src-tauri/${path}`);
  }
  if (!directory('target')) return;
  // Cargo 1.100 can put intermediate files outside the target directory.
  const target = join(native, 'target');
  run('cargo', ['clean', '--frozen', '--target-dir', target, ...flags, ...extras], native, {
    CARGO_BUILD_BUILD_DIR: target,
  });
}
