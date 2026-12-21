import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchLogEntry, recordSearch, readSearches, isAuthorized, SEARCH_LOG_DAILY_CAP } from '../../lib/search-log.js';

function listRedis() {
  const lists = new Map();
  const ttls = new Map();
  return {
    lists, ttls,
    async rpush(key, value) { const l = lists.get(key) || []; l.push(value); lists.set(key, l); return l.length; },
    async expire(key, seconds) { ttls.set(key, seconds); return 1; },
    async ltrim(key, start) { lists.set(key, lists.get(key).slice(start)); return 'OK'; },
    async lrange(key) { return lists.get(key) || []; },
  };
}

test('keeps the exact Smart Lookup text and drops unknown fields', () => {
  const entry = buildSearchLogEntry({ tool: 'smart-lookup', query: '  GE fridge GSS25GSHSS  ', ip: '1.2.3.4' }, new Date('2026-12-21T10:00:00Z'));
  assert.deepEqual(entry, { at: '2026-12-21T10:00:00.000Z', tool: 'smart-lookup', query: 'GE fridge GSS25GSHSS' });
});

test('rejects empty or unknown searches', () => {
  assert.equal(buildSearchLogEntry({ tool: 'smart-lookup', query: ' ' }), null);
  assert.equal(buildSearchLogEntry({ tool: 'serial-decoder', brand: 'GE' }), null);
  assert.equal(buildSearchLogEntry({ tool: 'other', query: 'x' }), null);
});

test('records per day with a 90-day expiry and reads newest first', async () => {
  const redis = listRedis();
  await recordSearch(redis, { tool: 'serial-decoder', brand: 'Whirlpool', serial: 'FTB1234567' }, new Date('2026-12-20T12:00:00Z'));
  await recordSearch(redis, { tool: 'smart-lookup', query: 'first' }, new Date('2026-12-21T08:00:00Z'));
  await recordSearch(redis, { tool: 'smart-lookup', query: 'second' }, new Date('2026-12-21T09:00:00Z'));
  assert.equal(redis.ttls.get('searchlog:2026-12-21'), 90 * 24 * 60 * 60);
  const rows = await readSearches(redis, 2, new Date('2026-12-21T23:00:00Z'));
  assert.deepEqual(rows.map((r) => r.query || r.serial), ['second', 'first', 'FTB1234567']);
  assert.deepEqual((await readSearches(redis, 1, new Date('2026-12-21T23:00:00Z'))).length, 2);
});

test('caps each day', async () => {
  const redis = listRedis();
  redis.lists.set('searchlog:2026-12-21', new Array(SEARCH_LOG_DAILY_CAP).fill('{}'));
  await recordSearch(redis, { tool: 'smart-lookup', query: 'newest' }, new Date('2026-12-21T08:00:00Z'));
  const list = redis.lists.get('searchlog:2026-12-21');
  assert.equal(list.length, SEARCH_LOG_DAILY_CAP);
  assert.match(list.at(-1), /newest/);
});

test('viewing needs the configured password', () => {
  const env = { SEARCH_LOG_PASSWORD: 'correct-horse' };
  assert.equal(isAuthorized({ headers: { authorization: 'Bearer correct-horse' } }, env), true);
  assert.equal(isAuthorized({ headers: { authorization: 'Bearer wrong' } }, env), false);
  assert.equal(isAuthorized({ headers: {} }, env), false);
  assert.equal(isAuthorized({ headers: { authorization: 'Bearer ' } }, {}), false);
});
