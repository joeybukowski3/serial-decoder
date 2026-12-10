import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildFeedItems, renderFeed, EXCLUDED_PATHS } from '../../scripts/build-feed.mjs';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

test('feed.xml is up to date with the guide pages (run npm run build:feed)', async () => {
  const { items } = await buildFeedItems();
  assert.equal(read('feed.xml'), renderFeed(items));
});

test('feed lists guide pages only, each once, with a title and description', async () => {
  const { items } = await buildFeedItems();
  assert.ok(items.length >= 30, `expected at least 30 guides, got ${items.length}`);
  const urls = items.map((item) => item.url);
  assert.equal(new Set(urls).size, urls.length);
  for (const item of items) {
    assert.ok(item.title && item.description, `${item.url} needs a title and meta description`);
    assert.ok(!EXCLUDED_PATHS.has(new URL(item.url).pathname), `${item.url} should not be in the feed`);
  }
  assert.ok(urls.includes('https://www.decodemyitem.com/water-heater-history'));
});

test('feed is advertised on the home page and the guides hub', () => {
  for (const file of ['index.html', 'item-history-guides.html']) {
    assert.match(read(file), /<link rel="alternate" type="application\/rss\+xml"[^>]*href="https:\/\/www\.decodemyitem\.com\/feed\.xml"/);
  }
});
