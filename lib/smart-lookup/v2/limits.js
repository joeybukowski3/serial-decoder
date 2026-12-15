// Usage limits and the daily spend ceiling for V2 paid research. Fails closed: if the
// counter store is unavailable, no paid call is made.
import { buildIdentity, utcDay } from '../../quota/identity.js';
import { loadQuotaConfig } from '../../quota/config.js';

const PREFIX = 'smart-v2:';
const DAY_TTL = 2 * 86400;
// Daily totals (spend, escalations) are kept longer for usage reports; per-visitor/IP counters are not.
const STATS_TTL = 45 * 86400;

export function v2Identity(req, ip, env, now) {
  const identity = buildIdentity({ req, ip, config: loadQuotaConfig(env), now });
  return { subject: identity.subjectId, ipHash: identity.ipHash };
}

async function bump(redis, key, ttl) {
  const count = Number(await redis.incr(key));
  if (count === 1) await redis.expire(key, ttl);
  return count;
}

/** Spent today in USD (stored as integer micro-dollars). */
export async function spentToday(redis, now) {
  const value = Number(await redis.get(`${PREFIX}usd:${utcDay(now)}`));
  return Number.isFinite(value) ? value / 1e6 : 0;
}

export async function recordSpend(redis, usd, now) {
  const micro = Math.ceil(Math.max(0, usd) * 1e6);
  if (!micro) return;
  const key = `${PREFIX}usd:${utcDay(now)}`;
  const total = Number(await redis.incrby(key, micro));
  if (total === micro) await redis.expire(key, STATS_TTL);
}

/**
 * Reserves one paid lookup. Returns { allowed: true } or { allowed: false, reason }.
 * reason: 'burst' | 'visitor-daily' | 'ip-daily' | 'global-budget' | 'unavailable'
 */
export async function reservePaidLookup(redis, who, config, now) {
  if (!redis) return { allowed: false, reason: 'unavailable' };
  try {
    const day = utcDay(now);
    if (await spentToday(redis, now) >= config.dailyUsd) return { allowed: false, reason: 'global-budget' };
    const minute = Math.floor(now / 60000);
    if (await bump(redis, `${PREFIX}burst:${who.ipHash}:${minute}`, 120) > config.burstPerMinute) return { allowed: false, reason: 'burst' };
    if (await bump(redis, `${PREFIX}day:${day}:s:${who.subject}`, DAY_TTL) > config.visitorDaily) return { allowed: false, reason: 'visitor-daily' };
    if (await bump(redis, `${PREFIX}day:${day}:ip:${who.ipHash}`, DAY_TTL) > config.ipDaily) return { allowed: false, reason: 'ip-daily' };
    return { allowed: true };
  } catch (_) {
    return { allowed: false, reason: 'unavailable' };
  }
}

/** Reserves one OpenAI escalation (global and per-IP daily caps). */
export async function reserveEscalation(redis, who, config, now) {
  if (!redis || !config.openAiEnabled) return false;
  try {
    const day = utcDay(now);
    if (await bump(redis, `${PREFIX}esc:${day}`, STATS_TTL) > config.escalationDaily) return false;
    if (await bump(redis, `${PREFIX}esc:${day}:ip:${who.ipHash}`, DAY_TTL) > config.escalationIpDaily) return false;
    return true;
  } catch (_) {
    return false;
  }
}

/** One cache-bypassing Retry per query per subject per day. */
export async function allowRetryBypass(redis, who, cacheKey, now) {
  try {
    return await bump(redis, `${PREFIX}retry:${utcDay(now)}:${who.subject}:${cacheKey}`, DAY_TTL) <= 1;
  } catch (_) {
    return false;
  }
}
