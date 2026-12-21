import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';
import { recordSearch, readSearches, isAuthorized } from '../lib/search-log.js';
import { getClientIp } from '../lib/smart-lookup/redis.js';

function searchLogRedis() {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) return null;
  return new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
}

// Public: the site records one search the visitor just ran.
async function handleSearchRecord(req, body, res) {
  const redis = searchLogRedis();
  if (!redis) return res.status(200).json({ status: 'no_storage' });
  try {
    const limiter = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, '1 m'), analytics: false, prefix: 'searchlog-rl' });
    const { success } = await limiter.limit(getClientIp(req));
    if (!success) return res.status(429).json({ error: 'Too many requests' });
    const result = await recordSearch(redis, body);
    return res.status(result.stored ? 200 : 400).json(result);
  } catch (_) {
    return res.status(200).json({ status: 'not_stored' });
  }
}

// Owner only: /search-log.html reads saved searches with the SEARCH_LOG_PASSWORD.
async function handleSearchView(req, res) {
  if (typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
  if (!process.env.SEARCH_LOG_PASSWORD) return res.status(503).json({ error: 'SEARCH_LOG_PASSWORD is not set' });
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Wrong password' });
  const redis = searchLogRedis();
  if (!redis) return res.status(503).json({ error: 'Storage unavailable' });
  const entries = await readSearches(redis, req.query?.days);
  return res.status(200).json({ entries });
}

async function handleDecodeAlert(body, res) {
  const { brand, serial, category, reason, timestamp } = body;

  if (!brand || !serial) {
    return res.status(400).json({ error: 'brand and serial are required' });
  }

  // Sanitize key components to prevent Redis key injection
  const safeBrand  = String(brand).replace(/[^a-zA-Z0-9 ._-]/g, '').substring(0, 64);
  const safeSerial = String(serial).replace(/[^a-zA-Z0-9]/g, '').substring(0, 32);
  const dedupKey   = 'decodeAlert:' + safeBrand + ':' + safeSerial;

  // ── Redis de-duplication: one alert per brand+serial per 24 h ─────────────
  let redis;
  try {
    redis = new Redis({
      url:   process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
    const alreadySent = await redis.get(dedupKey);
    if (alreadySent) {
      return res.status(200).json({ status: 'deduplicated' });
    }
  } catch (_) {
    // Redis unavailable — proceed so the alert still fires
  }

  // ── Send email via Resend ─────────────────────────────────────────────────
  const resendKey = process.env.RESEND_API_KEY;
  const alertTo   = process.env.ALERT_EMAIL_TO;

  if (!resendKey || !alertTo) {
    return res.status(200).json({ status: 'no_email_config' });
  }

  try {
    const { Resend } = await import('resend');
    const resend = new Resend(resendKey);

    await resend.emails.send({
      from:    'onboarding@resend.dev',
      to:      alertTo,
      subject: 'Decodemyitem decoder fallback triggered',
      text: [
        'Decodemyitem Decoder Fallback Alert',
        '',
        'Brand:     ' + String(brand),
        'Serial:    ' + String(serial),
        'Category:  ' + String(category || 'unknown'),
        'Reason:    ' + String(reason || 'unknown'),
        'Timestamp: ' + String(timestamp || new Date().toISOString()),
        '',
        'A rule-based serial decoder returned no result or failed sanity validation.',
        'This may indicate a new serial format or a bug in the decoder logic.',
        '',
        'This alert will not repeat for this brand + serial combination for 24 hours.',
      ].join('\n'),
    });
  } catch (e) {
    return res.status(500).json({ error: 'Failed to send alert email', detail: String(e.message || e) });
  }

  // ── Mark sent (24-hour TTL) ────────────────────────────────────────────────
  try {
    if (redis) await redis.set(dedupKey, '1', { ex: 24 * 60 * 60 });
  } catch (_) {}

  return res.status(200).json({ status: 'alert_sent' });
}

async function handleUsageAlert(res) {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const alertKey = `ai:alertSent:${today}`;

  // ── Connect to Redis ───────────────────────────────────────────────────────
  let redis;
  try {
    redis = new Redis({
      url:   process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  } catch (_) {
    return res.status(500).json({ error: 'Redis unavailable' });
  }

  // ── De-duplication: one alert per day ─────────────────────────────────────
  try {
    const alreadySent = await redis.get(alertKey);
    if (alreadySent) {
      return res.status(200).json({ status: 'already_sent', date: today });
    }
  } catch (_) {
    // If Redis check fails, proceed conservatively
  }

  // ── Read usage metrics (safely handle missing or unexpected data) ──────────
  let usageCount = null;
  try {
    const usageRaw = await redis.get('ai:usage:daily:' + today);
    if (usageRaw !== null && usageRaw !== undefined) {
      const parsed = typeof usageRaw === 'number' ? usageRaw : parseInt(String(usageRaw), 10);
      if (!isNaN(parsed)) usageCount = parsed;
    }
  } catch (_) {
    // No usage data — proceed with alert anyway if threshold met
  }

  // ── Threshold check (placeholder — cap enforcement is separate) ───────────
  const HIGH_USAGE_THRESHOLD = 100;
  const shouldAlert = usageCount === null || usageCount >= HIGH_USAGE_THRESHOLD;

  if (!shouldAlert) {
    return res.status(200).json({ status: 'below_threshold', usageCount });
  }

  // ── Send alert email via Resend ───────────────────────────────────────────
  const resendKey = process.env.RESEND_API_KEY;
  const alertTo   = process.env.ALERT_EMAIL_TO;

  if (!resendKey || !alertTo) {
    return res.status(200).json({ status: 'no_email_config' });
  }

  try {
    const { Resend } = await import('resend');
    const resend = new Resend(resendKey);

    await resend.emails.send({
      from:    'onboarding@resend.dev',
      to:      alertTo,
      subject: 'Decodemyitem Smart Lookup usage alert',
      text: [
        'Decodemyitem Smart Lookup Usage Alert',
        '',
        'Date: ' + today,
        'Usage count: ' + (usageCount !== null ? String(usageCount) : 'unavailable'),
        '',
        'High usage detected for Smart Lookup on decodemyitem.com.',
        'Please review current traffic and capacity as needed.',
        '',
        'This alert will not repeat until tomorrow.',
      ].join('\n'),
    });
  } catch (e) {
    return res.status(500).json({ error: 'Failed to send alert email', detail: String(e.message || e) });
  }

  // ── Mark alert sent for today (24-hour TTL) ───────────────────────────────
  try {
    await redis.set(alertKey, '1', { ex: 24 * 60 * 60 });
  } catch (_) {}

  return res.status(200).json({ status: 'alert_sent', date: today, usageCount });
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (req.method === 'GET' && req.query?.view === 'search-log') return handleSearchView(req, res);

  const { type, ...body } = req.body || {};

  if (type === 'search') return handleSearchRecord(req, body, res);
  if (type === 'decode') return handleDecodeAlert(body, res);
  if (type === 'usage')  return handleUsageAlert(res);

  // Allow GET or bodyless POST for usage-alert (used by cron)
  if (req.method === 'GET' || !type) return handleUsageAlert(res);

  return res.status(400).json({ error: 'Missing or unrecognized type' });
}
