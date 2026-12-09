// Replaces the <nav> header on every root HTML page that uses the shared shell with
// partials/site-header.html, so the header stays identical across the site.
// Usage: node scripts/sync-site-header.mjs
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const header = (await readFile(path.join(root, 'partials', 'site-header.html'), 'utf8')).trim();
let updated = 0;
for (const filename of await readdir(root)) {
  if (!filename.endsWith('.html')) continue;
  const filePath = path.join(root, filename);
  const html = await readFile(filePath, 'utf8');
  if (!/id=["']hamburgerBtn["']/.test(html)) continue;
  const next = html.replace(/<nav>[\s\S]*?<\/nav>/, () => header);
  if (next !== html) {
    await writeFile(filePath, next, 'utf8');
    updated += 1;
  }
}
console.log(`Synced the site header on ${updated} HTML files.`);
