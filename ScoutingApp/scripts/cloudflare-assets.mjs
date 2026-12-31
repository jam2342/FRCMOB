// After `vite build`: make dist/ deployable as Cloudflare static assets (wrangler.jsonc).
// .assetsignore keeps files over Cloudflare's 25 MiB per-file limit out: the detector
// weights (frcmob.com/models/*) and onnxruntime's WebGPU engine
// (/assets/ort-wasm-simd-threaded.jsep-*.wasm). The API server serves both. The site's
// headers are public/_headers, which vite copies into dist/.
import { readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ASSET_LIMIT_BYTES = 25 * 1024 * 1024;
const SERVER_ASSETS = /^ort-wasm-simd-threaded\.jsep-[A-Za-z0-9_-]+\.wasm$/;

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = `${root}dist`;
if (!existsSync(`${dist}/index.html`)) throw new Error('Run vite build first: dist/index.html is missing');
if (!existsSync(`${dist}/_headers`)) throw new Error('dist/_headers is missing: the site would lose its security headers');
writeFileSync(`${dist}/.assetsignore`, 'models/\nassets/ort-wasm-simd-threaded.jsep-*.wasm\n.server-assets\n');
// Anything else this big would fail the upload; say which file and why.
const tooBig = readdirSync(`${dist}/assets`)
  .filter((name) => !SERVER_ASSETS.test(name) && statSync(`${dist}/assets/${name}`).size > ASSET_LIMIT_BYTES);
if (tooBig.length) throw new Error(`Over Cloudflare's 25 MiB asset limit: ${tooBig.join(', ')}`);
const fromServer = readdirSync(`${dist}/assets`).filter((name) => SERVER_ASSETS.test(name));
writeFileSync(`${dist}/.server-assets`, fromServer.map((name) => `/assets/${name}\n`).join(''));
console.log(`dist/.assetsignore written for Cloudflare; from the server: ${fromServer.join(', ') || 'none'}`);
