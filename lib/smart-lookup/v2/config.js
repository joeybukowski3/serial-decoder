// Smart Lookup V2 settings. Every limit can be changed with an env var; defaults follow
// docs/smart-lookup-v2.md. V2 is off unless SMART_LOOKUP_V2 says otherwise.

function int(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function num(value, fallback) {
  const n = Number.parseFloat(String(value ?? ''));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** 'off' (default), 'preview' (only requests that ask with v2: true) or 'on' (every request). */
export function readV2Mode(env = process.env) {
  const value = String(env.SMART_LOOKUP_V2 || '').trim().toLowerCase();
  if (value === 'on' || value === 'true' || value === '1') return 'on';
  if (value === 'preview') return 'preview';
  return 'off';
}

export function shouldUseV2(req, env = process.env) {
  const mode = readV2Mode(env);
  if (mode === 'off' || req?.method !== 'POST') return false;
  if (req?.body?.v2 === false) return false;
  return mode === 'on' || req?.body?.v2 === true;
}

export function loadV2Config(env = process.env) {
  return {
    visitorDaily: int(env.SMART_LOOKUP_V2_VISITOR_DAILY, 15),
    ipDaily: int(env.SMART_LOOKUP_V2_IP_DAILY, 30),
    burstPerMinute: int(env.SMART_LOOKUP_V2_BURST_PER_MINUTE, 6),
    dailyUsd: num(env.SMART_LOOKUP_V2_DAILY_USD, 2),
    escalationDaily: int(env.SMART_LOOKUP_V2_ESCALATION_DAILY, 25),
    escalationIpDaily: int(env.SMART_LOOKUP_V2_ESCALATION_IP_DAILY, 2),
    openAiEnabled: String(env.SMART_LOOKUP_V2_OPENAI || 'on').toLowerCase() !== 'off' && Boolean(env.OPENAI_API_KEY),
    openAiModel: String(env.SMART_LOOKUP_V2_OPENAI_MODEL || 'gpt-5.4-mini'),
    yearFollowup: String(env.SMART_LOOKUP_V2_YEAR_FOLLOWUP || 'on').toLowerCase() !== 'off',
    secondPass: String(env.SMART_LOOKUP_V2_SECOND_PASS || 'on').toLowerCase() !== 'off',
    geminiModel: String(env.SMART_LOOKUP_V2_GEMINI_MODEL || 'gemini-3.5-flash-lite'),
    answerTtlSeconds: int(env.SMART_LOOKUP_V2_CACHE_TTL_SECONDS, 90 * 86400),
    weakAnswerTtlSeconds: 86400,
    contactUrl: '/contact.html?topic=usage-increase',
  };
}

// Prices (USD) used for the daily spend ceiling. Checked 2026-12-09; see docs/smart-lookup-v2.md.
export const V2_PRICES = Object.freeze({
  serperQuery: 0.001,
  gemini: { input: 0.30 / 1e6, output: 2.50 / 1e6 },
  openai: { input: 0.75 / 1e6, output: 4.50 / 1e6, searchCall: 0.01 },
});
