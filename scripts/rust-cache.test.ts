import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { scripts } from '../package.json';

let root: string;
let native: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'picket-cache-')));
  native = join(root, 'src-tauri');
  mkdirSync(native);
  cpSync('scripts', join(root, 'scripts'), { recursive: true });
  // The web suite can run without Rust. Record exactly what Cargo would receive.
  mkdirSync(join(root, '.cargo/bin'), { recursive: true });
  writeFileSync(join(root, '.cargo/bin/cargo'), `#!/usr/bin/env node
console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), build: process.env.CARGO_BUILD_BUILD_DIR }));
`, { mode: 0o755 });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function invoke(command: string, ...args: string[]) {
  const [node, ...script] = (scripts as Record<string, string>)[command]?.split(' ') ?? [];
  expect(node, command).toBe('node');
  return spawnSync(process.execPath, [...script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, HOME: root, CARGO_TARGET_DIR: root, CARGO_BUILD_BUILD_DIR: root },
  });
}

it('reports missing and populated targets without preparing the sidecar or creating caches', () => {
  const empty = invoke('cache:status');
  expect(empty.status, empty.stderr).toBe(0);
  expect(existsSync(join(native, 'target'))).toBe(false);
  const paths = ['target/debug/build/picket', 'target/debug/incremental', 'target/release', 'target-smoke'];
  for (const path of paths) mkdirSync(join(native, path), { recursive: true });
  const status = invoke('cache:status');
  expect(status.status, status.stderr).toBe(0);
  for (const path of paths) expect(status.stdout).toContain(path);
});

it.each([
  ['clean:picket', 'target', ['--profile', 'dev', '-p', 'picket']],
  ['clean:debug', 'target', ['--profile', 'dev']],
  ['clean:rust', 'target', []],
  ['clean:smoke', 'target-smoke', []],
] as const)('scopes %s to this checkout even with shared Cargo directories', (command, directory, flags) => {
  const target = join(native, directory);
  mkdirSync(target);
  const result = invoke(command, '--dry-run');
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    cwd: native, build: target, args: ['clean', '--frozen', '--target-dir', target, ...flags, '--dry-run'],
  });
});

it('never falls back to the main target when the smoke build is missing or redirected', () => {
  mkdirSync(join(native, 'target'));
  const missing = invoke('clean:smoke');
  expect(missing.status, missing.stderr).toBe(0);
  expect(missing.stdout).toBe('');
  symlinkSync(join(native, 'target'), join(native, 'target-smoke'));
  const linked = invoke('clean:smoke');
  expect(linked.status).not.toBe(0);
  expect(linked.stdout).toBe('');
});

it('rejects redirected or widened cleanup before invoking Cargo', () => {
  mkdirSync(join(native, 'target'));
  const extra = invoke('clean:debug', '--target-dir', root);
  expect(extra.status).not.toBe(0);
  expect(extra.stdout).toBe('');
  symlinkSync(root, join(native, 'target/debug'));
  const linked = invoke('clean:picket');
  expect(linked.status).not.toBe(0);
  expect(linked.stdout).toBe('');
});
