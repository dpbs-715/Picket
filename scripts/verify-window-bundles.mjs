import assert from 'node:assert/strict';

// A smaller named chunk is not an improvement if the same window still loads
// everything. Follow static imports, counting each shared chunk once per page.
export function verifyWindowBundles(chunks, chunkLimitKB) {
  const files = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const bytes = {};
  for (const chunk of chunks) {
    const size = Buffer.byteLength(chunk.code);
    assert(size <= chunkLimitKB * 1000, `${chunk.fileName} is ${size} bytes, above Vite's ${chunkLimitKB} kB limit`);
    if (!chunk.isEntry) continue;
    const loaded = new Set();
    const visiting = new Set();
    const visit = (name) => {
      const current = files.get(name);
      assert(current, `Missing bundled import: ${name}`);
      assert(!visiting.has(name), `Circular chunk import in ${chunk.name}: ${[...visiting, name].join(' -> ')}`);
      if (loaded.has(current)) return;
      visiting.add(name);
      current.imports.forEach(visit);
      visiting.delete(name);
      loaded.add(current);
    };
    visit(chunk.fileName);
    bytes[chunk.name] = [...loaded].reduce((sum, item) => sum + Buffer.byteLength(item.code), 0);
    const modules = [...loaded].flatMap((item) => item.moduleIds);
    const exclude = (pattern) => {
      const unexpected = modules.find((id) => pattern.test(id));
      assert(!unexpected, `${chunk.name} should not preload ${unexpected}`);
    };
    if (chunk.name !== 'main') exclude(/\/src\/(?:desktop\/window\.ts|features\/workbench\/|ui\/Overlay\.tsx)/);
    if (chunk.name === 'tray' || chunk.name === 'splash') exclude(/\/node_modules\/(?:framer-motion|motion-dom|motion)\//);
    if (chunk.name === 'splash') exclude(/\/node_modules\/(?:react|react-dom)\//);
  }
  for (const name of ['main', 'runLogs', 'splash', 'tray']) assert(bytes[name], `Missing ${name} entry`);
  return bytes;
}
