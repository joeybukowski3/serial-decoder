// Builds feed.xml (RSS 2.0) from the guide and reference pages listed in sitemap.xml.
// Tool, legal and contact pages are left out. Each item's date is the page's JSON-LD
// dateModified/datePublished; pages without one keep the date they first appeared in the
// feed (data/feed-dates.json), so site-wide template changes don't re-date every item.
// Usage: node scripts/build-feed.mjs
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE = 'https://www.decodemyitem.com';
export const EXCLUDED_PATHS = new Set([
  '/', '/about', '/assistant', '/brands', '/contact', '/decoder-tool', '/feedback', '/rcv-acv-calculator',
  '/appliance-parts-finder',
  '/sales-tax-decalculator', '/methodology', '/privacy-policy', '/security', '/smart-lookup', '/item-history-guides',
  '/large-loss-decoder', '/disclaimer',
]);

const escapeXml = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeEntities = (value) => String(value)
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

const DATES_FILE = path.join(root, 'data', 'feed-dates.json');

function jsonLdDate(html) {
  for (const key of ['dateModified', 'datePublished']) {
    const match = html.match(new RegExp(`"${key}"\\s*:\\s*"(\\d{4}-\\d{2}-\\d{2})`));
    if (match) return match[1];
  }
  return null;
}

export async function buildFeedItems() {
  const sitemap = await readFile(path.join(root, 'sitemap.xml'), 'utf8');
  const paths = [...sitemap.matchAll(/<loc>https:\/\/www\.decodemyitem\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
  let known = {};
  try { known = JSON.parse(await readFile(DATES_FILE, 'utf8')); } catch (_) { known = {}; }
  const today = new Date().toISOString().slice(0, 10);
  const dates = {};
  const items = [];
  for (const urlPath of paths) {
    if (EXCLUDED_PATHS.has(urlPath)) continue;
    const file = `${urlPath.replace(/^\//, '')}.html`;
    const html = await readFile(path.join(root, file), 'utf8');
    const title = decodeEntities((html.match(/<title>([^<]+)<\/title>/) || [])[1] || urlPath).replace(/\s*[|–—-]\s*Decode My Item\s*$/i, '').trim();
    const description = decodeEntities((html.match(/<meta\s+name="description"\s+content="([^"]*)"/i) || [])[1] || '');
    const day = jsonLdDate(html) || known[urlPath] || today;
    dates[urlPath] = known[urlPath] && !jsonLdDate(html) ? known[urlPath] : day;
    items.push({ url: `${SITE}${urlPath}`, title, description, date: new Date(`${day}T12:00:00Z`) });
  }
  items.sort((a, b) => b.date - a.date || a.url.localeCompare(b.url));
  return { items, dates };
}

export function renderFeed(items) {
  const lastBuild = items.length ? items[0].date : new Date();
  const body = items.map((item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${item.url}</link>
      <guid isPermaLink="true">${item.url}</guid>
      <pubDate>${item.date.toUTCString()}</pubDate>
      <description>${escapeXml(item.description)}</description>
    </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Decode My Item Guides</title>
    <link>${SITE}/</link>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Serial number, item age and item history guides for appliances, HVAC, water heaters and electronics.</description>
    <language>en-us</language>
    <lastBuildDate>${lastBuild.toUTCString()}</lastBuildDate>
${body}
  </channel>
</rss>
`;
}

// llms.txt (llmstxt.org): a plain-language map of the site for AI assistants and answer engines.
export function renderLlms(items) {
  const line = (item) => `- [${item.title}](${item.url}): ${item.description}`;
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  const history = items.filter((item) => item.url.endsWith('-history')).sort(byTitle);
  const guides = items.filter((item) => !item.url.endsWith('-history')).sort(byTitle);
  return `# Decode My Item

> Free tools and guides for finding when an appliance, HVAC unit, water heater or electronic device was made, by decoding its serial number. Built for homeowners, insurance adjusters, inspectors and contractors. Results show the manufacture month and year when the serial format supports it, and say plainly when it does not.

Key facts for citing this site:
- Most brands encode the build date in the serial number, not the model number. Formats differ by brand and era, and some year codes repeat, so the model number is often needed to pick the right decade.
- The site covers major appliance, HVAC, water heater and electronics brands, with a dedicated guide per brand.
- Decoding is free and needs no sign-up.

## Tools
- [Serial Number Decoder](${SITE}/): Enter a brand and serial number to get the manufacture date and age.
- [Smart Lookup](${SITE}/smart-lookup): Research an item from its model number or description when the serial cannot be decoded.
- [RCV/ACV Calculator](${SITE}/rcv-acv-calculator): Replacement cost and depreciation for insurance claims.
- [Appliance Repair Parts Finder](${SITE}/appliance-parts-finder): Safe checks and possible parts for common refrigerator, washer, dryer, dishwasher, range and oven problems.

## Serial number and age guides
${guides.map(line).join('\n')}

## Brand and item history guides
${history.map(line).join('\n')}

## About
- [About Decode My Item](${SITE}/about)
- [How results are researched](${SITE}/methodology)
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { items, dates } = await buildFeedItems();
  await writeFile(path.join(root, 'feed.xml'), renderFeed(items), 'utf8');
  await writeFile(path.join(root, 'llms.txt'), renderLlms(items), 'utf8');
  await writeFile(DATES_FILE, `${JSON.stringify(dates, null, 2)}\n`, 'utf8');
  console.log(`Wrote feed.xml with ${items.length} items.`);
}
