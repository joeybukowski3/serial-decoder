// Search query log: keeps the exact text visitors type into Smart Lookup and
// the serial decoder, so the site owner can review it on /search-log.html.
// One Redis list per UTC day, capped and expired, and no IP addresses.
import { timingSafeEqual } from 'node:crypto';

export const SEARCH_LOG_PREFIX = 'searchlog:';
export const SEARCH_LOG_RETENTION_DAYS = 90;
export const SEARCH_LOG_DAILY_CAP = 5000;
export const SEARCH_LOG_MAX_VIEW_DAYS = 90;

const TOOLS = new Set(['smart-lookup', 'serial-decoder']);
const FIELD_LIMITS = { query: 300, brand: 80, serial: 64, model: 80, category: 40, outcome: 40, page: 120 };

function clip(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function dayKey(date) {
  return SEARCH_LOG_PREFIX + date.toISOString().slice(0, 10);
}

// Returns a clean entry, or null when the body is not a search worth keeping.
export function buildSearchLogEntry(body, now = new Date()) {
  const tool = String(body?.tool || '');
  if (!TOOLS.has(tool)) return null;
  const entry = { at: now.toISOString(), tool };
  for (const [field, max] of Object.entries(FIELD_LIMITS)) {
    const value = clip(body?.[field], max);
    if (value) entry[field] = value;
  }
  if (tool === 'smart-lookup' && !entry.query) return null;
  if (tool === 'serial-decoder' && !entry.serial && !entry.model) return null;
  return entry;
}

export async function recordSearch(redis, body, now = new Date()) {
  const entry = buildSearchLogEntry(body, now);
  if (!entry) return { stored: false, reason: 'invalid' };
  const key = dayKey(now);
  const length = await redis.rpush(key, JSON.stringify(entry));
  if (length === 1) await redis.expire(key, SEARCH_LOG_RETENTION_DAYS * 24 * 60 * 60);
  if (length > SEARCH_LOG_DAILY_CAP) await redis.ltrim(key, -SEARCH_LOG_DAILY_CAP, -1);
  return { stored: true };
}

// Newest first, across the last `days` UTC days (today included).
export async function readSearches(redis, days, now = new Date()) {
  const count = Math.min(Math.max(parseInt(days, 10) || 7, 1), SEARCH_LOG_MAX_VIEW_DAYS);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const day = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const rows = (await redis.lrange(dayKey(day), 0, -1)) || [];
    for (let j = rows.length - 1; j >= 0; j -= 1) {
      const row = rows[j];
      try {
        entries.push(typeof row === 'string' ? JSON.parse(row) : row);
      } catch (_) { /* skip a damaged row */ }
    }
  }
  return entries;
}

export function isAuthorized(req, env = process.env) {
  const password = env.SEARCH_LOG_PASSWORD;
  if (!password || password.length < 8) return false;
  const header = String(req.headers?.authorization || '');
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(given);
  const b = Buffer.from(password);
  return a.length === b.length && timingSafeEqual(a, b);
}
