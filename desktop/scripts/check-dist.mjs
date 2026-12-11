/**
 * Static preview sanity check for the VITE_MOCK=1 build output:
 *   - dist/index.html exists
 *   - it contains the #root mount point and loads the app bundle
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(here, '..', 'dist');
const indexPath = resolve(distDir, 'index.html');

if (!existsSync(indexPath)) {
  console.error('FAIL: dist/index.html missing');
  process.exit(1);
}
const html = readFileSync(indexPath, 'utf8');
const checks = {
  'index.html exists': true,
  'contains <div id="root">': /<div id="root"><\/div>/.test(html),
  'loads module script': /<script type="module"[^>]*src="\/assets\/[^"]+\.js">/.test(html),
  'loads stylesheet': /<link rel="stylesheet"[^>]*href="\/assets\/[^"]+\.css">/.test(html),
};
const assets = existsSync(resolve(distDir, 'assets')) ? readdirSync(resolve(distDir, 'assets')) : [];
checks['assets present'] = assets.length > 0;

let ok = true;
for (const [name, pass] of Object.entries(checks)) {
  console.log(`${pass ? 'PASS' : 'FAIL'}: ${name}`);
  if (!pass) ok = false;
}
console.log('assets:', assets.join(', '));
console.log(ok ? 'DIST CHECK OK' : 'DIST CHECK FAILED');
process.exit(ok ? 0 : 1);
