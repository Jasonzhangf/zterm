import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

export const webDirectory = fileURLToPath(new URL('../entry/src/main/resources/rawfile/web/', import.meta.url));

// Check the emitted resource graph, including lazy chunks and embedded WASM.
// This is packaging evidence; ArkWeb execution remains a separate device gate.
export async function verifyWeb(directory = webDirectory) {
  const root = resolve(directory);
  const files = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = resolve(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  await walk(root);
  let references = 0;
  let wterm = false;
  let workspace = false;
  async function checkReference(source, reference) {
    if (/^(data:|#)/.test(reference)) return;
    assert(!/^(\/|[a-z][a-z\d+.-]*:)/i.test(reference), `Non-local asset in ${relative(root, source)}: ${reference}`);
    const target = resolve(dirname(source), decodeURIComponent(reference.split(/[?#]/)[0]));
    assert(!relative(root, target).startsWith('..'), `Asset escapes web directory: ${reference}`);
    assert((await stat(target)).isFile(), `Missing asset: ${reference}`);
    references++;
  }
  const index = resolve(root, 'index.html');
  const dom = new JSDOM(await readFile(index, 'utf8'));
  try {
    assert(dom.window.document.querySelector('#root'), 'Missing React root');
    assert(dom.window.document.querySelector('script[type="module"][src]'), 'Missing production module');
    for (const element of dom.window.document.querySelectorAll('[src], link[href]')) {
      await checkReference(index, element.getAttribute('src') ?? element.getAttribute('href'));
    }
  } finally {
    dom.window.close();
  }
  for (const file of files) {
    const extension = extname(file);
    if (!['.html', '.css', '.js', '.wasm'].includes(extension)) continue;
    const bytes = await readFile(file);
    const text = bytes.toString('utf8');
    if (extension === '.html' || extension === '.css') {
      for (const match of text.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/g)) {
        await checkReference(file, match[1]);
      }
    }
    if (extension === '.js') {
      // Vite's relative imports, preload dependencies and emitted asset URLs.
      const references = new Set([
        ...[...text.matchAll(/["']((?:\.\.?\/|\/)[^"'\n]+\.(?:js|css|wasm|png|svg|woff2?)(?:\?[^"']*)?)["']/g)].map(match => match[1]),
        ...[...text.matchAll(/new URL\(["']([^"']+)["'],import\.meta\.url\)/g)].map(match => match[1]),
      ]);
      for (const reference of references) await checkReference(file, reference);
    }
    const wasmBytes = extension === '.wasm' ? [bytes] :
      [...text.matchAll(/["'](AGFzbQ[A-Za-z0-9+/=]+)["']/g)].map(match => Buffer.from(match[1], 'base64'));
    for (const wasm of wasmBytes) {
      const module = await WebAssembly.compile(wasm);
      const exports = new Set(WebAssembly.Module.exports(module).map(entry => entry.name));
      if (exports.has('getGridPtr') && exports.has('writeBytes')) {
        const instance = await WebAssembly.instantiate(module);
        const core = instance.exports;
        core.init(80, 24);
        new Uint8Array(core.memory.buffer)[core.getWriteBuffer()] = 65;
        core.writeBytes(1);
        assert.equal(new DataView(core.memory.buffer).getUint32(core.getGridPtr(), true), 65, 'Embedded wterm failed text rendering smoke');
        wterm = true;
      }
      if (exports.has('resolve_workspace_focus')) workspace = true;
    }
  }
  assert(wterm, 'Missing executable wterm WASM in production assets');
  assert(workspace, 'Missing workspace WASM in production assets');
  return { references, wterm, workspace };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyWeb(process.argv[2]).then(result => console.log('Harmony Web assets verified:', result)).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
