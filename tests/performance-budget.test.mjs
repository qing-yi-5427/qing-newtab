import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);

test('new-tab runtime stays within the lightweight asset budget', async () => {
  // Count every module required to execute the first page, including shared chunks.
  const [graph, bootstrap, theme, styles, manifest] = await Promise.all([
    build({
      absWorkingDir: fileURLToPath(root), entryPoints: ['newtab.js'], format: 'esm', splitting: true,
      bundle: true, metafile: true, write: false, outdir: 'budget-check', logLevel: 'silent',
    }),
    stat(new URL('bootstrap.js', root)),
    stat(new URL('theme-init.js', root)),
    stat(new URL('newtab.css', root)),
    readFile(new URL('manifest.json', root), 'utf8').then(JSON.parse),
  ]);

  const inputs = graph.metafile.inputs;
  const loaded = new Set();
  function followStaticImports(path) {
    if (loaded.has(path)) return;
    loaded.add(path);
    for (const dependency of inputs[path].imports) {
      if (dependency.kind === 'import-statement' && !dependency.external) followStaticImports(dependency.path);
    }
  }
  followStaticImports('newtab.js');
  const bytes = [...loaded].reduce((total, path) => total + inputs[path].bytes, bootstrap.size + theme.size);
  assert.ok(bytes < 100 * 1024, `initial new-tab scripts total ${bytes} bytes`);
  assert.ok(![...loaded].some(path => path.includes('search-pinyin')), 'load the dictionary on demand');
  assert.ok(styles.size < 70 * 1024, `newtab.css is ${styles.size} bytes`);
  assert.equal(manifest.background.service_worker, 'background.js');
  const worker = await readFile(new URL('background.js', root), 'utf8');
  assert.ok(Buffer.byteLength(worker) < 8 * 1024, 'event-driven worker stays small');
  assert.doesNotMatch(worker, /setInterval|setTimeout/, 'worker has no keep-alive polling');
});

test('extension runtime has no application framework dependency', async () => {
  const packageJson = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.deepEqual(packageJson.dependencies || {}, {});
});
