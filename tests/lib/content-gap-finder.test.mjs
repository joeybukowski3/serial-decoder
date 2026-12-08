import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  parseSearchConsoleCsv, loadBrands, loadPageSlugs, matchBrand, findGaps, renderDraftBrief,
} from '../../scripts/content-gap-finder.mjs';

const brands = loadBrands({
  appliances: fs.readFileSync('decoding-methods-appliances.csv', 'utf8'),
  hvac: fs.readFileSync('decoding-methods-hvac.csv', 'utf8'),
});
const pageSlugs = loadPageSlugs(fs.readFileSync('sitemap.xml', 'utf8'));

test('parses a Search Console export with quoted fields and percent CTR', () => {
  const rows = parseSearchConsoleCsv('﻿Top queries,Clicks,Impressions,CTR,Position\n"samsung serial, lookup",3,133,2.26%,9.4\n');
  assert.deepEqual(rows, [{ key: 'samsung serial, lookup', clicks: 3, impressions: 133, ctr: 2.26, position: 9.4 }]);
});

test('matches brands on whole words and ignores partial words', () => {
  assert.equal(matchBrand('goodman serial number lookup', brands).name, 'Goodman');
  assert.equal(matchBrand('good mandarin oranges', brands), null);
});

test('brands with an existing page are not reported as gaps', () => {
  const queries = parseSearchConsoleCsv('Top queries,Clicks,Impressions,CTR,Position\ngoodman serial number,5,900,0.5%,8\n');
  const { brandGaps } = findGaps({ queries, brands, pageSlugs, minImpressions: 1 });
  assert.equal(brandGaps.length, 0);
});

test('brands without a page become gaps with a draft brief', () => {
  const noPage = brands.find((b) => !pageSlugs.some((s) => s === b.slug || s.startsWith(`${b.slug}-`)));
  assert.ok(noPage, 'expected at least one decodable brand without a page');
  const queries = [{ key: `${noPage.name.toLowerCase()} serial number age`, clicks: 1, impressions: 120, ctr: 0.8, position: 14 }];
  const { brandGaps } = findGaps({ queries, brands, pageSlugs, minImpressions: 50 });
  assert.equal(brandGaps.length, 1);
  const brief = renderDraftBrief(brandGaps[0], '2026-12-08');
  assert.match(brief, /Status: DRAFT, not published/);
  assert.match(brief, /Verify the decoding rule/);
});

test('flags ranking pages with weak CTR as rewrite candidates', () => {
  const pages = [
    { key: '/ge-serial-number-lookup', clicks: 29, impressions: 6809, ctr: 0.43, position: 9 },
    { key: '/tiny', clicks: 1, impressions: 40, ctr: 2.5, position: 5 },
  ];
  const { ctrCandidates } = findGaps({ queries: [], pages, brands, pageSlugs });
  assert.deepEqual(ctrCandidates.map((p) => p.key), ['/ge-serial-number-lookup']);
});
