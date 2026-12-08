#!/usr/bin/env node
// Tell Bing (and other IndexNow engines) which public pages changed, so they
// re-crawl them quickly. IndexNow is free; the key file at the site root
// proves we own the domain.
//
// Usage:
//   node scripts/indexnow-submit.mjs --changed-since <git-sha>   # pages changed since a commit
//   node scripts/indexnow-submit.mjs --all                       # every sitemap URL
//   add --dry-run to print the URLs without sending anything

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = 'www.decodemyitem.com';
export const INDEXNOW_KEY = 'b3005a4afe5bb1cf56b4054a20a11c50';

export function sitemapUrls(xml) {
  return [...String(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
}

// Only URLs already in the sitemap are sent, so noindex/internal pages never are.
export function urlsForChangedFiles(files, allowed) {
  const allowedSet = new Set(allowed);
  const urls = files
    .filter((f) => /^[^/]+\.html$/.test(f))
    .map((f) => f.replace(/\.html$/, ''))
    .map((slug) => (slug === 'index' ? `https://${HOST}/` : `https://${HOST}/${slug}`))
    .filter((u) => allowedSet.has(u));
  return [...new Set(urls)];
}

export function buildPayload(urls) {
  return { host: HOST, key: INDEXNOW_KEY, keyLocation: `https://${HOST}/${INDEXNOW_KEY}.txt`, urlList: urls.slice(0, 10000) };
}

async function main(args) {
  const allowed = sitemapUrls(fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8'));
  let urls;
  if (args.includes('--all')) urls = allowed;
  else {
    const i = args.indexOf('--changed-since');
    const since = i >= 0 ? args[i + 1] : '';
    if (!/^[0-9a-f]{7,40}$/.test(since || '')) {
      console.error('Usage: --changed-since <git-sha> | --all  [--dry-run]');
      process.exit(1);
    }
    const files = execFileSync('git', ['diff', '--name-only', since, 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
    urls = urlsForChangedFiles(files, allowed);
  }
  if (!urls.length) { console.log('No public pages changed; nothing to submit.'); return; }
  if (args.includes('--dry-run')) { console.log(urls.join('\n')); return; }
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(buildPayload(urls)),
  });
  console.log(`IndexNow responded ${res.status} for ${urls.length} URL(s).`);
  if (res.status >= 400) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
