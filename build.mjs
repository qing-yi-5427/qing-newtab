import { build } from 'esbuild';
import { readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const common = { absWorkingDir: root, bundle: true, minify: true, target: ['chrome100'], logLevel: 'info' };
const [page] = await Promise.all([
  build({
    ...common,
    entryPoints: { newtab: 'src/main.js' },
    format: 'esm',
    splitting: true,
    chunkNames: 'runtime/[name]-[hash]',
    outdir: '.',
    metafile: true,
  }),
  // file:// previews cannot import ES modules across a null origin.
  build({ ...common, entryPoints: ['src/main.js'], format: 'iife', outfile: 'preview/newtab.js' }),
  build({ ...common, entryPoints: ['src/background.js'], format: 'esm', outfile: 'background.js' }),
  build({ ...common, entryPoints: ['src/web-chat-bridge.js'], format: 'iife', outfile: 'web-chat-bridge.js' }),
]);

const emitted = new Set(Object.keys(page.metafile.outputs));
const chunks = await readdir(path.join(root, 'runtime')).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
for (const name of chunks) {
  if (/^[\w.-]+-[A-Z0-9]{8}\.js$/.test(name) && !emitted.has('runtime/' + name)) {
    await unlink(path.join(root, 'runtime', name));
  }
}
