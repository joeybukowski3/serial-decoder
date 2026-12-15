// Production-year follow-up: when research identified a model but found no year, one cheap
// Serper search + one small Gemini pick. A year is kept only if code can see it, and the model,
// in the cited result's own title/snippet. Never invents a year.
import { V2_PRICES } from './config.js';
import { callGemini, parseJsonLoose, serperSearch } from './research.js';

const DATED_FIELDS = new Set(['release_period', 'manufacture_date']);

function norm(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** True when the result names a model but carries no dated fact yet. */
export function needsYearFollowup(result) {
  if (!result || !['confirmed_product', 'likely_product'].includes(result.result_state)) return false;
  const id = result.identification || {};
  if (norm(id.model).length < 3 || !(id.brand || id.product_name)) return false;
  return !(result.facts || []).some((f) => DATED_FIELDS.has(f.field) && f.status !== 'unknown' && /\b(19|20)\d{2}\b/.test(f.value));
}

/**
 * Checks a model's pick against the retrieved evidence. Returns a fact or null.
 * @param {{start_year?: number, end_year?: number|null, result?: number}} pick
 * @param {{title: string, link: string|null, snippet: string}[]} evidence
 */
export function checkYearPick(pick, evidence, model, thisYear = new Date().getUTCFullYear()) {
  const item = evidence[Number(pick?.result) - 1];
  if (!item?.link) return null;
  const start = Number(pick?.start_year);
  const end = pick?.end_year == null ? null : Number(pick.end_year);
  const valid = (y) => Number.isInteger(y) && y >= 1950 && y <= thisYear;
  if (!valid(start) || (end !== null && (!valid(end) || end < start))) return null;
  const text = `${item.title} ${item.snippet}`;
  if (!norm(`${text} ${item.link}`).includes(norm(model))) return null;
  for (const y of end === null ? [start] : [start, end]) if (!new RegExp(`\\b${y}\\b`).test(text)) return null;
  const value = end === null || end === start ? `${start}` : `${start}–${end}`;
  return { field: 'release_period', value, status: 'verified', source_url: item.link };
}

/** Returns { fact, source, usd }; fact and source are null when nothing is supported. */
export async function findProductionYears(result, { env, fetchImpl, model }) {
  const id = result.identification;
  const name = [id.brand, id.model].filter(Boolean).join(' ');
  let usd = V2_PRICES.serperQuery;
  const evidence = (await serperSearch(`"${name}" release date introduced year`, { env, fetchImpl })).filter((e) => e.link);
  if (!evidence.length) return { fact: null, source: null, usd };
  const evidenceText = evidence.map((e, i) => `[${i + 1}] ${e.title}\n${e.link}\n${e.snippet}`).join('\n\n');
  const answer = await callGemini(`When was the ${JSON.stringify(name)} first released or produced, and until when?
Use ONLY the search results below. Pick the single result whose title or snippet states the year(s) for this exact model.
Search results:
${evidenceText}

Return ONLY JSON: {"result": <result number or null>, "start_year": <year or null>, "end_year": <year or null>}
Use null when no result states a year for this exact model. Never guess.`, { env, fetchImpl, model, maxOutputTokens: 200, timeoutMs: 5000 });
  usd += answer.usd;
  const fact = checkYearPick(parseJsonLoose(answer.text), evidence, id.model);
  if (!fact) return { fact: null, source: null, usd };
  const item = evidence.find((e) => e.link === fact.source_url);
  return { fact, source: { title: item.title, url: item.link }, usd };
}
