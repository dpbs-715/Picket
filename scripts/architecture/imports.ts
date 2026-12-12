import { isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

interface Dependency {
  from: string;
  line: number;
  to: string;
  dynamic: boolean;
  bindings?: string[];
}

const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const sourceRoots = ['src', 'shared', 'agent/src'];
const isTest = (file: string) => /(?:^|\/)(?:testing|__tests__|fixtures|agent\/test)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);

export function projectDependencies(root: string): Dependency[] {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const cache = ts.createModuleResolutionCache(root, (file) => file, options);
  const edges: Dependency[] = [];
  for (const dir of sourceRoots) {
    const files = ts.sys.readDirectory(resolve(root, dir), extensions);
    if (!files.length) throw new Error(`Missing architecture check sources: ${dir}`);
    for (const path of files) {
      const from = relative(root, path);
      if (isTest(from)) continue;
      const source = ts.createSourceFile(path, ts.sys.readFile(path)!, ts.ScriptTarget.Latest, true);
      const add = (specifier: ts.Node | undefined, dynamic = false, bindings?: string[]) => {
        if (!specifier) return;
        const line = source.getLineAndCharacterOfPosition(specifier.getStart(source)).line + 1;
        if (!ts.isStringLiteralLike(specifier)) {
          throw new Error(`${from}:${line}: use a literal module specifier so dependencies can be checked`);
        }
        // Vite suffixes do not change the owner. Preserve package imports like #alias.
        const name = specifier.text.split('?', 1)[0];
        const target = ts.resolveModuleName(name, path, options, ts.sys, cache).resolvedModule;
        // Resolve paths, aliases and directory barrels, but retain external package names.
        const to = target && !target.isExternalLibraryImport ? relative(root, target.resolvedFileName)
          : name.startsWith('.') ? relative(root, resolve(dirname(path), name)) : name;
        edges.push({ from, line, to, dynamic, bindings });
      };
      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node)) {
          const named = node.importClause?.namedBindings;
          add(node.moduleSpecifier, false, named && ts.isNamedImports(named) && !node.importClause?.name
            ? named.elements.map((binding) => (binding.propertyName ?? binding.name).text) : undefined);
        } else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier);
        else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression);
        else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
        else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0], true);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return edges;
}

const workbench = 'src/features/workbench/';
const isStateOrContract = (file: string) => file.startsWith(`${workbench}state/`)
  || file === `${workbench}commands.ts` || file === `${workbench}services.ts`;
const isReact = (name: string) => /^react(?:-dom)?(?:\/|$)/.test(name);
const isDiagnostic = (name: string) => name.startsWith('src/features/foundation/') || name === 'src/desktop/foundation.ts';
const windowEntries = new Set(['src/main.tsx', 'src/features/tools-window/main.tsx', 'src/features/tray/main.tsx']);

function violation({ from, to, dynamic, bindings }: Dependency): string | undefined {
  if (isTest(to)) return 'production modules cannot depend on tests or fixtures';
  if (to.startsWith('scripts/') || to.startsWith('src-tauri/') || to.startsWith('docs/')) return 'build and native sources are not runtime imports';
  if (from.startsWith('shared/')) {
    if (!to.startsWith('shared/') && to !== 'package.json') return 'shared wire contracts must be independent of runtime implementations';
    return;
  }
  if (from.startsWith('agent/')) {
    if (!to.startsWith('agent/src/') && !to.startsWith('shared/') && !to.startsWith('@earendil-works/pi-')
      && to !== 'virtual:picket-bundled-skills' && !(from === 'agent/src/main.ts' && to === 'node:readline')) {
      return 'the isolated sidecar must use host tools, shared protocols and the bundled Pi runtime';
    }
    return;
  }
  if (isBuiltin(to) || to.startsWith('node:') || to.startsWith('agent/') || to.startsWith('@earendil-works/')
    || to.startsWith('@tauri-apps/plugin-shell') || to.startsWith('@tauri-apps/plugin-fs')) {
    return 'WebView code cannot use Node, Pi, shell or filesystem APIs';
  }
  if (isDiagnostic(to) && !isDiagnostic(from)
    && !(from === 'src/main.tsx' && dynamic && to === 'src/features/foundation/ui-smoke.ts')) {
    return 'foundation probes are restricted to the smoke entry';
  }
  if (to.startsWith('@tauri-apps/') && !from.startsWith('src/desktop/') && !isDiagnostic(from)
    && from !== 'src/features/splash/main.ts'
    && !(windowEntries.has(from) && to === '@tauri-apps/api/core' && bindings?.length === 1 && bindings[0] === 'isTauri')) {
    return 'use a desktop adapter for native IPC';
  }
  // errors.ts also exports the low-level invokeDesktop transport. UI handlers
  // only need to distinguish error categories, never to invoke arbitrary IPC.
  if (!from.startsWith('src/desktop/') && to === 'src/desktop/errors.ts'
    && !bindings?.every((name) => name === 'isDesktopCommandError' || name === 'isModelCommandError')) {
    return 'only desktop adapters may call the IPC transport';
  }
  if (from.startsWith('src/desktop/') && to.startsWith('src/features/')
    && ![`${workbench}commands.ts`, `${workbench}services.ts`, `${workbench}state/workbench.ts`].includes(to)) {
    return 'desktop adapters may import workbench contracts, not feature implementations';
  }
  if (from.startsWith(workbench) && to.startsWith('src/desktop/')
    && !['src/desktop/window.ts', 'src/desktop/tray.ts', 'src/desktop/errors.ts'].includes(to)) {
    return 'inject workbench services instead of importing native business adapters';
  }
}

export function boundaryErrors(edges: Dependency[]): string[] {
  const errors: string[] = [];
  const pure = new Set<string>();
  const graph = new Map<string, Dependency[]>();
  for (const edge of edges) {
    const { from, line, to } = edge;
    const problem = violation(edge);
    if (problem) errors.push(`${from}:${line} -> ${to}: ${problem}`);
    if (isStateOrContract(from)) pure.add(from);
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from)!.push(edge);
  }
  // Follow re-exports and helpers as well: a barrel must not hide a UI dependency.
  for (const file of pure) {
    for (const { from, line, to } of graph.get(file) ?? []) {
      if (isReact(to) || to.startsWith('src/desktop/') || to.startsWith('src/ui/') || to.startsWith('@tauri-apps/')
        || (to.startsWith(workbench) && !isStateOrContract(to))) {
        errors.push(`${from}:${line} -> ${to}: workbench state and service contracts must stay independent of UI and native adapters`);
      } else if (graph.has(to)) pure.add(to);
    }
  }
  return errors.sort();
}
