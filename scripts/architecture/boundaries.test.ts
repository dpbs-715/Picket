import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boundaryErrors, projectDependencies } from './imports';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function checkExample(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'picket-boundaries-'));
  try {
    const sources = {
      'tsconfig.json': JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', paths: { '@/*': ['./src/*'] } } }),
      'src/desktop/workbench.ts': 'export const desktopServices = {};',
      'src/desktop/errors.ts': 'export const invokeDesktop = () => {}; export const isModelCommandError = () => false;',
      'agent/src/main.ts': `import { createInterface } from 'node:readline';`,
      'shared/types.ts': 'export type Id = string;',
      ...files,
    };
    for (const [file, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return boundaryErrors(projectDependencies(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

describe('Picket TypeScript architecture', () => {
  it('checks all production modules, not just files in a Git diff', () => {
    const edges = projectDependencies(project);
    for (const from of ['src/main.tsx', 'src/features/workbench/state/reducer.ts', 'agent/src/tasks/profiles.ts', 'shared/pi-protocol.ts']) {
      expect(edges.some((edge) => edge.from === from), from).toBe(true);
    }
    expect(boundaryErrors(edges)).toEqual([]);
  });

  it('resolves aliases, re-exports, import types, dynamic imports and Node builtins', () => {
    const errors = checkExample({
      'src/features/workbench/state/bad.ts': `import type { Helper } from '@/helper';`,
      'src/helper/index.ts': `export { helper } from '../desktop/window';`,
      'src/desktop/window.ts': 'export const helper = 1;',
      'src/features/workbench/use.ts': `const native = import('@/desktop/workbench');`,
      'src/features/workbench/hook.ts': `import { invokeDesktop as send } from '@/desktop/errors';`,
      'src/desktop/wrong.ts': `export * from '@/features/workbench/use';`,
      'src/feature.tsx': `import { invoke as send } from '@tauri-apps/api/core';`,
      'shared/wire.ts': `type Coupled = import('../src/desktop/workbench').Adapter;`,
      'agent/src/tool.ts': `export { execFile } from 'child_process';`,
      'agent/src/read.ts': `require('node:fs/promises');`,
      'src/component.ts': `import './testing/data';`,
      'src/testing/data.ts': 'export const fixtures = [];',
    }).join('\n');
    for (const path of ['src/helper/index.ts', 'src/features/workbench/use.ts', 'src/feature.tsx', 'shared/wire.ts',
      'src/features/workbench/hook.ts', 'src/desktop/wrong.ts', 'agent/src/tool.ts', 'agent/src/read.ts', 'src/component.ts']) {
      expect(errors).toContain(`${path}:1 ->`);
    }
  });

  it('does not treat comments, example strings, test-only adapters or the platform check as violations', () => {
    expect(checkExample({
      'src/main.tsx': `import { isTauri } from '@tauri-apps/api/core';`,
      'src/features/workbench/hook.ts': `import { isModelCommandError as classify } from '@/desktop/errors';`,
      'src/features/workbench/state/ok.ts': `// import '../testing/data';\nexport const example = "require('fs')";`,
      'src/features/workbench/testing/backend.ts': `import 'node:fs';`,
      'shared/contract.test.ts': `import '../src/features/workbench/testing/backend';`,
    })).toEqual([]);
    expect(() => checkExample({ 'src/bad.ts': 'import(variable);' })).toThrow(/src\/bad.ts:1/);
  });
});
