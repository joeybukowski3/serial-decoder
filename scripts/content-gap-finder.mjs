#!/usr/bin/env node
// Content gap finder for Decode My Item.
//
// Reads a Google Search Console export (Queries.csv, and optionally Pages.csv)
// and compares it with the brands we can decode and the pages in sitemap.xml.
// It writes a report plus draft page briefs for human review. It never edits
// or publishes site pages.
//
// Usage:
//   node scripts/content-gap-finder.mjs --queries path/to/Queries.csv [--pages path/to/Pages.csv] [--min-impressions 50]
//
// Output:
//   reports/content-gaps-YYYY-MM-DD.md
//   drafts/seo-pages/<brand>-serial-number-lookup.md  (one brief per brand gap)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const METHOD_FILES = {
  appliances: 'decoding-methods-appliances.csv',
  electronics: 'decoding-methods-electronics.csv',
  hvac: 'decoding-methods-hvac.csv',
  waterHeaters: 'decoding-methods-waterHeaters.csv',
};

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

function toNumber(value) {
  const n = parseFloat(String(value || '').replace(/[%,]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

// Search Console exports: "Top queries|Top pages, Clicks, Impressions, CTR, Position"
export function parseSearchConsoleCsv(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map((r) => ({
    key: String(r[0] || '').trim(),
    clicks: toNumber(r[1]),
    impressions: toNumber(r[2]),
    ctr: toNumber(r[3]),
    position: toNumber(r[4]),
  })).filter((r) => r.key);
}

export function slugifyBrand(name) {
  return String(name || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function loadBrands(methodTexts) {
  const brands = new Map();
  for (const [category, text] of Object.entries(methodTexts)) {
    const [, ...rows] = parseCsv(text);
    for (const [rawName, method] of rows) {
      const name = String(rawName || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
      if (!name) continue;
      const slug = slugifyBrand(name);
      if (!brands.has(slug)) brands.set(slug, { name, slug, category, methods: [] });
      if (method) brands.get(slug).methods.push(String(method).trim());
    }
  }
  return [...brands.values()];
}

export function loadPageSlugs(sitemapXml) {
  return [...String(sitemapXml || '').matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1].replace(/^https?:\/\/[^/]+\/?/, '').replace(/\.html$/, ''))
    .filter(Boolean);
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchBrand(query, brands) {
  const q = ` ${String(query || '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ')} `;
  let best = null;
  for (const brand of brands) {
    const name = brand.name.toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
    if (!name) continue;
    if (new RegExp(` ${escapeRegex(name)} `).test(q) && (!best || name.length > best.name.length)) best = brand;
  }
  return best;
}

export function brandHasPage(brand, pageSlugs) {
  return pageSlugs.some((slug) => slug === brand.slug || slug.startsWith(`${brand.slug}-`));
}

export function findGaps({ queries, pages = [], brands, pageSlugs, minImpressions = 50 }) {
  const brandGaps = new Map();
  const topicGaps = [];
  for (const row of queries) {
    const brand = matchBrand(row.key, brands);
    if (brand) {
      if (brandHasPage(brand, pageSlugs)) continue;
      const gap = brandGaps.get(brand.slug) || { brand, impressions: 0, clicks: 0, queries: [] };
      gap.impressions += row.impressions;
      gap.clicks += row.clicks;
      gap.queries.push(row);
      brandGaps.set(brand.slug, gap);
    } else if (row.impressions >= minImpressions && row.position > 10) {
      topicGaps.push(row);
    }
  }
  const ctrCandidates = pages
    .filter((p) => p.impressions >= 500 && p.position <= 15 && p.ctr < 2)
    .sort((a, b) => b.impressions - a.impressions);
  return {
    brandGaps: [...brandGaps.values()].filter((g) => g.impressions >= minImpressions).sort((a, b) => b.impressions - a.impressions),
    topicGaps: topicGaps.sort((a, b) => b.impressions - a.impressions).slice(0, 25),
    ctrCandidates,
  };
}

export function renderDraftBrief(gap, today) {
  const { brand } = gap;
  const topQueries = gap.queries.sort((a, b) => b.impressions - a.impressions).slice(0, 10);
  return `# DRAFT brief: ${brand.name} serial number lookup

Status: DRAFT, not published. Generated ${today} by scripts/content-gap-finder.mjs.

- Proposed slug: \`${brand.slug}-serial-number-lookup\`
- Category: ${brand.category}
- Search demand (export window): ${gap.impressions} impressions, ${gap.clicks} clicks

## Proposed head
- Title: ${brand.name} Serial Number Lookup: Find the Age Free | Decode My Item
- Meta description: Enter a ${brand.name} serial number to see when it was made. Free, no signup, with notes when the date is uncertain.

## Decoding rule we already use
${brand.methods.map((m) => `- ${m}`).join('\n') || '- (none recorded; do not publish until a verified rule exists)'}

## Queries driving this
${topQueries.map((q) => `- "${q.key}": ${q.impressions} impressions, ${q.clicks} clicks, position ${q.position}`).join('\n')}

## Before this can be published (human review)
- [ ] Verify the decoding rule against at least one real ${brand.name} serial and label photo
- [ ] Write page-specific content: where the label is, format limits, cycle/ambiguity notes
- [ ] Add 3+ visible FAQs that answer the queries above
- [ ] Add the page to scripts/generate-seo-pages.js, run \`npm run build:seo\`, review the diff
`;
}

export function renderReport({ brandGaps, topicGaps, ctrCandidates }, today) {
  const lines = [`# Content gap report: ${today}`, '', 'Generated from a Search Console export. Nothing here has been published.', ''];
  lines.push('## Brands people search for that have no page', '');
  if (!brandGaps.length) lines.push('None above the impression threshold.');
  else {
    lines.push('| Brand | Impressions | Clicks | Draft brief |', '|---|---|---|---|');
    for (const g of brandGaps) lines.push(`| ${g.brand.name} | ${g.impressions} | ${g.clicks} | drafts/seo-pages/${g.brand.slug}-serial-number-lookup.md |`);
  }
  lines.push('', '## Pages that rank but rarely get clicked (rewrite title/description)', '');
  if (!ctrCandidates.length) lines.push('None found, or no Pages.csv supplied.');
  else {
    lines.push('| Page | Impressions | CTR % | Position |', '|---|---|---|---|');
    for (const p of ctrCandidates) lines.push(`| ${p.key} | ${p.impressions} | ${p.ctr} | ${p.position} |`);
  }
  lines.push('', '## Non-brand searches ranking past page one (possible new guides)', '');
  if (!topicGaps.length) lines.push('None above the impression threshold.');
  else {
    lines.push('| Query | Impressions | Position |', '|---|---|---|');
    for (const q of topicGaps) lines.push(`| ${q.key} | ${q.impressions} | ${q.position} |`);
  }
  return `${lines.join('\n')}\n`;
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(args) {
  const queriesPath = argValue(args, '--queries');
  if (!queriesPath) {
    console.error('Usage: node scripts/content-gap-finder.mjs --queries Queries.csv [--pages Pages.csv] [--min-impressions 50]');
    process.exit(1);
  }
  const pagesPath = argValue(args, '--pages');
  const minImpressions = toNumber(argValue(args, '--min-impressions')) || 50;
  const today = new Date().toISOString().slice(0, 10);

  const methodTexts = Object.fromEntries(Object.entries(METHOD_FILES).map(([cat, file]) => [cat, fs.readFileSync(path.join(ROOT, file), 'utf8')]));
  const result = findGaps({
    queries: parseSearchConsoleCsv(fs.readFileSync(queriesPath, 'utf8')),
    pages: pagesPath ? parseSearchConsoleCsv(fs.readFileSync(pagesPath, 'utf8')) : [],
    brands: loadBrands(methodTexts),
    pageSlugs: loadPageSlugs(fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8')),
    minImpressions,
  });

  fs.mkdirSync(path.join(ROOT, 'reports'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'drafts', 'seo-pages'), { recursive: true });
  const reportPath = path.join(ROOT, 'reports', `content-gaps-${today}.md`);
  fs.writeFileSync(reportPath, renderReport(result, today));
  for (const gap of result.brandGaps) {
    fs.writeFileSync(path.join(ROOT, 'drafts', 'seo-pages', `${gap.brand.slug}-serial-number-lookup.md`), renderDraftBrief(gap, today));
  }
  console.log(`Wrote ${path.relative(ROOT, reportPath)}: ${result.brandGaps.length} brand gaps, ${result.ctrCandidates.length} CTR candidates, ${result.topicGaps.length} topic gaps.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
