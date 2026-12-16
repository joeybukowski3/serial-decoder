// Smart Lookup V2 request handler, dispatched from api/age-lookup.js when SMART_LOOKUP_V2 allows.
// Flow: input gate (free) → serial decoder (free) → cache (free) → limits and spend ceiling →
// Serper + Gemini research → claim checks → rare OpenAI escalation. At most one paid lookup per request.
import { createHash } from 'node:crypto';
import { classifySmartLookupQuery, normalizeWhitespace } from '../normalize.js';
import { decodeHvacSerial } from '../age-legacy.js';
import { createRedisClient, getClientIp } from '../redis.js';
import { loadV2Config } from './config.js';
import { gateQuery } from './gate.js';
import { checkClaims } from './claims.js';
import { allowRetryBypass, recordSpend, reserveEscalation, reservePaidLookup, spentToday, v2Identity } from './limits.js';
import { researchSecondPass, researchWithOpenAi, researchWithSearch } from './research.js';
import { findProductionYears, needsYearFollowup } from './years.js';

const CACHE_PREFIX = 'smart-v2:ans:';
const MODEL_TOKEN_RE = /\b(?=[a-z0-9./-]*\d)(?=[a-z0-9./-]*[a-z])[a-z0-9./-]{5,}\b/i;

const LIMIT_COPY = {
  'visitor-daily': 'You’ve reached today’s free Smart Lookup research limit.',
  'ip-daily': 'Today’s free Smart Lookup research limit for your network has been reached.',
  burst: 'That’s a lot of searches in a short time. Please wait a minute and try again.',
  'global-budget': 'Smart Lookup research is at capacity for today.',
  unavailable: 'Smart Lookup research is temporarily unavailable.',
};

export function cacheKeyFor(query) {
  const canonical = String(query || '').toLowerCase().replace(/[\s\-_.\/]+/g, '');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

function emptyAnswer(extra) {
  return {
    v2: true,
    version: 1,
    result_state: 'insufficient_evidence',
    answer: null,
    identification: { brand: null, model: null, serial: null, product_type: null, product_name: null },
    facts: [],
    uncertainty: null,
    next_step: null,
    sources: [],
    cached: false,
    escalated: false,
    ...extra,
  };
}

function decodedAnswer(decoded, queryInfo) {
  const thisYear = new Date().getUTCFullYear();
  const candidates = (decoded.manufactureYearCandidates || []).filter((y) => y >= 1950 && y <= thisYear);
  const year = decoded.individualManufactureYear || (candidates.length === 1 ? candidates[0] : null);
  if (!year && !candidates.length) return null;
  const when = year ? String(year) : candidates.join(' or ');
  return emptyAnswer({
    kind: 'decoded',
    result_state: 'likely_product',
    answer: `This ${decoded.brand} serial number decodes to a manufacture year of ${when}.`,
    identification: { brand: decoded.brand || null, model: null, serial: queryInfo.serialToken || null, product_type: queryInfo.recognizedCategory || queryInfo.genericCategory || null, product_name: null },
    facts: [{ field: 'manufacture_date', value: when, status: 'estimated', source_url: null }],
    uncertainty: [decoded.serialRule, year ? null : 'The serial pattern repeats, so the model number is needed to choose between these years.'].filter(Boolean).join(' '),
    next_step: 'Add the model number from the same label for the product details.',
    provider: 'decoder',
  });
}

/**
 * Privacy-safe description of what was typed (never the text itself), for analytics and logs.
 * A brand counts only when the query parser found one.
 */
export function inputShape(query, queryInfo = {}) {
  const text = String(query || '').trim();
  if (/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(text) || /^(?=[0-9a-f]*[a-f])[0-9a-f]{12}$/i.test(text)) return 'mac-address';
  if (/^[\d\s-]+$/.test(text)) return 'digits-only';
  const brand = Boolean(queryInfo.brand || queryInfo.enteredBrand || queryInfo.recognizedBrand);
  if (MODEL_TOKEN_RE.test(text)) {
    if (brand) return 'brand-code';
    return /\s/.test(text) ? 'code-words' : 'code-only';
  }
  return brand ? 'brand-words' : 'words-only';
}

function isUseful(result) {
  return result && ['confirmed_product', 'likely_product', 'product_family', 'general_answer'].includes(result.result_state);
}

export async function handleSmartLookupV2(req, res, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const now = (deps.now || Date.now)();
  const logger = deps.logger || console;
  const config = loadV2Config(env);
  let shape = null;
  const log = (fields) => {
    try { logger.info(JSON.stringify({ event: 'smart_v2_lookup', input_shape: shape, ...fields })); } catch (_) { /* logging only */ }
  };
  const send = (payload) => res.status(200).json({ ...payload, input_shape: shape });

  const query = normalizeWhitespace(req?.body?.query);
  const notes = normalizeWhitespace(req?.body?.notes).slice(0, 300);
  if (!query) return res.status(400).json({ error: 'Missing query', errorCode: 'MISSING_QUERY' });
  if (query.length > 200) return res.status(400).json({ error: 'Query too long', errorCode: 'QUERY_TOO_LONG' });

  const queryInfo = classifySmartLookupQuery(query);
  shape = inputShape(query, queryInfo);

  // 0. Free input gate.
  const gate = gateQuery(query, queryInfo);
  if (gate.action === 'card') {
    log({ kind: 'card', reason: gate.card.kind, usd: 0 });
    return send(emptyAnswer({ kind: 'card', card: gate.card, answer: gate.card.body, next_step: gate.card.nextStep }));
  }

  // 1. Free serial decode (brand + documented serial format).
  try {
    const decoded = decodeHvacSerial(query, query.toLowerCase(), queryInfo);
    const answer = decoded && decodedAnswer(decoded, queryInfo);
    if (answer) {
      log({ kind: 'decoded', usd: 0 });
      return send(answer);
    }
  } catch (_) { /* decoder is best effort */ }

  // 2. Cache.
  let redis = null;
  try { redis = deps.redis || (deps.redisFactory || createRedisClient)(env); } catch (_) { redis = null; }
  const who = v2Identity(req, getClientIp(req), env, now);
  const key = cacheKeyFor(`${query} ${notes}`);
  let bypassCache = false;
  if (redis && req?.body?.retry === true) bypassCache = await allowRetryBypass(redis, who, key, now);
  if (redis && !bypassCache) {
    try {
      const hit = await redis.get(CACHE_PREFIX + key);
      const cached = typeof hit === 'string' ? JSON.parse(hit) : hit;
      if (cached && cached.v2) {
        log({ kind: 'research', cached: true, usd: 0, state: cached.result_state });
        return send({ ...cached, cached: true });
      }
    } catch (_) { /* treat as a miss */ }
  }

  // 3. Limits and spend ceiling.
  const reservation = await reservePaidLookup(redis, who, config, now);
  if (!reservation.allowed) {
    const canContact = reservation.reason === 'visitor-daily' || reservation.reason === 'ip-daily';
    log({ kind: 'limit', reason: reservation.reason, usd: 0 });
    return send(emptyAnswer({
      kind: 'limit',
      answer: LIMIT_COPY[reservation.reason] || LIMIT_COPY.unavailable,
      next_step: canContact
        ? 'Need more searches? Contact us to request a higher limit. The Serial Number Decoder and previously researched products are still available.'
        : 'Please try again later. The Serial Number Decoder is still available.',
      limit: { reason: reservation.reason, contactUrl: canContact ? config.contactUrl : null },
    }));
  }

  // 4. Research.
  const researchQuery = notes ? `${query} (user notes: ${notes})` : query;
  const hints = {
    brand: queryInfo.brand || queryInfo.enteredBrand || queryInfo.recognizedBrand || null,
    model: queryInfo.model || null,
    serial: queryInfo.serialToken || null,
    category: queryInfo.recognizedCategory || queryInfo.genericCategory || null,
  };
  let usd = 0;
  let result = null;
  let provider = 'serper+gemini';
  let escalated = false;
  let research = null;
  let searchHits = 0;
  try {
    research = await researchWithSearch(researchQuery, hints, { env, fetchImpl, model: config.geminiModel });
    usd += research.usd;
    searchHits = research.hits;
    if (research.raw) result = { ...checkClaims(research.raw, { query, allowedUrls: research.allowedUrls }), sources: research.sources };
  } catch (error) {
    usd += Number(error?.usd) || 0;
  }

  // 5b. Second pass: one reformulated search when the first answer could not identify the product
  // and only one query was run (thin first results already get a reformulated query).
  let secondPass = false;
  if (config.secondPass && result?.result_state === 'insufficient_evidence' && research?.queries.length === 1) {
    try {
      if (redis && (await spentToday(redis, now)) + usd < config.dailyUsd) {
        secondPass = true;
        const retry = await researchSecondPass(researchQuery, hints, research, { env, fetchImpl, model: config.geminiModel });
        usd += retry.usd;
        const second = retry.result?.raw
          && { ...checkClaims(retry.result.raw, { query, allowedUrls: retry.result.allowedUrls }), sources: retry.result.sources };
        if (second && second.result_state !== 'insufficient_evidence') { result = second; searchHits = retry.result.hits; }
      }
    } catch (error) {
      usd += Number(error?.usd) || 0;
    }
  }

  // 6. Rare escalation for hard identification cases.
  const weak = !result || ['insufficient_evidence', 'multiple_candidates'].includes(result.result_state);
  // Only when a brand is known: bare codes with no brand were not identifiable by any provider in the benchmark.
  const knownBrand = hints.brand || result?.identification?.brand;
  if (weak && knownBrand && MODEL_TOKEN_RE.test(query) && await reserveEscalation(redis, who, config, now)) {
    try {
      const research = await researchWithOpenAi(researchQuery, { env, fetchImpl, model: config.openAiModel });
      usd += research.usd;
      const upgraded = research.raw && { ...checkClaims(research.raw, { query, allowedUrls: research.allowedUrls }), sources: research.sources };
      if (upgraded && (isUseful(upgraded) || !result)) { result = upgraded; provider = 'openai-web'; escalated = true; }
    } catch (error) {
      usd += Number(error?.usd) || 0;
    }
  }

  // 7. Production years: one cheap cited follow-up when a model was identified without a year.
  let yearFollowup = false;
  if (config.yearFollowup && needsYearFollowup(result)) {
    try {
      if (redis && (await spentToday(redis, now)) + usd < config.dailyUsd) {
        yearFollowup = true;
        const years = await findProductionYears(result, { env, fetchImpl, model: config.geminiModel });
        usd += years.usd;
        if (years.fact) {
          result.facts = [...result.facts, years.fact];
          if (!result.sources.some((s) => s.url === years.source.url)) result.sources = [...result.sources, years.source];
        }
      }
    } catch (error) {
      usd += Number(error?.usd) || 0;
    }
  }

  try { if (redis) await recordSpend(redis, usd, now); } catch (_) { /* best effort */ }

  if (!result) {
    log({ kind: 'research', state: 'error', usd: Number(usd.toFixed(6)) });
    return send(emptyAnswer({
      kind: 'research',
      answer: 'Smart Lookup couldn’t finish researching this right now.',
      next_step: 'Try again in a moment, or add the brand and model number from the product label.',
      provider,
      error: true,
    }));
  }

  const { checks, ...publicResult } = result;
  const payload = emptyAnswer({ ...publicResult, kind: 'research', provider, escalated, search_hits: searchHits });
  if (redis) {
    const ttl = isUseful(payload) && payload.sources.length ? config.answerTtlSeconds : config.weakAnswerTtlSeconds;
    try { await redis.set(CACHE_PREFIX + key, JSON.stringify(payload), { ex: ttl }); } catch (_) { /* best effort */ }
  }
  log({ kind: 'research', state: payload.result_state, provider, escalated, secondPass, yearFollowup, searchHits, usd: Number(usd.toFixed(6)), checks });
  return send(payload);
}
