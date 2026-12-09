// Claim-level checks on a research answer. Replaces the all-or-nothing identity gate:
// unsupported claims are downgraded, input echoes blanked, and only a clear category
// contradiction removes an identification.

export const RESULT_STATES = Object.freeze([
  'confirmed_product', 'likely_product', 'multiple_candidates', 'product_family', 'general_answer', 'insufficient_evidence',
]);
const FACT_STATUSES = new Set(['verified', 'estimated', 'inferred', 'unknown']);

const CATEGORY_GROUPS = [
  ['safe', 'vault', 'lockbox', 'gun safe'],
  ['water heater', 'water-heater', 'tankless'],
  ['refrigerator', 'fridge', 'freezer'],
  ['washer', 'washing machine', 'laundry'],
  ['dryer'],
  ['dishwasher'],
  ['microwave', 'oven', 'range', 'cooktop', 'stove'],
  ['furnace', 'air conditioner', 'condenser', 'heat pump', 'air handler', 'hvac', 'mini-split', 'boiler'],
  ['tv', 'television', 'monitor', 'display'],
  ['phone', 'iphone', 'smartphone', 'tablet', 'ipad'],
  ['generator', 'welder'],
  ['battery', 'power station', 'inverter', 'microinverter'],
  ['cash drawer', 'pos'],
];

function norm(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function groupsIn(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  const found = new Set();
  CATEGORY_GROUPS.forEach((words, index) => {
    if (words.some((word) => new RegExp(`\\b${word.replace(/[-\s]/g, '[-\\s]?')}s?\\b`).test(t))) found.add(index);
  });
  return found;
}

function cleanString(value, max = 400) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

/**
 * @param {object} raw  parsed model output
 * @param {{query: string, allowedUrls: string[]}} context
 */
export function checkClaims(raw, { query, allowedUrls = [] }) {
  const allowed = new Set(allowedUrls.filter(Boolean));
  const out = {
    answer: cleanString(raw?.answer, 900),
    result_state: RESULT_STATES.includes(raw?.result_state) ? raw.result_state : 'insufficient_evidence',
    identification: {},
    facts: [],
    uncertainty: cleanString(raw?.uncertainty, 500),
    next_step: cleanString(raw?.next_step, 300),
    checks: { removedUrls: 0, downgraded: 0, echoBlanked: false, categoryConflict: false },
  };
  for (const key of ['brand', 'model', 'serial', 'product_type', 'product_name']) {
    out.identification[key] = cleanString(raw?.identification?.[key], 160);
  }

  for (const fact of Array.isArray(raw?.facts) ? raw.facts.slice(0, 8) : []) {
    const value = cleanString(fact?.value, 300);
    if (!value) continue;
    let status = FACT_STATUSES.has(fact?.status) ? fact.status : 'estimated';
    let sourceUrl = typeof fact?.source_url === 'string' ? fact.source_url : null;
    if (sourceUrl && !allowed.has(sourceUrl)) { sourceUrl = null; out.checks.removedUrls += 1; }
    if (status === 'verified' && !sourceUrl) { status = 'estimated'; out.checks.downgraded += 1; }
    out.facts.push({ field: cleanString(fact?.field, 40) || 'other', value, status, source_url: sourceUrl });
  }

  // Input echo: a "product name" that only repeats what the user typed is not an identification.
  const id = out.identification;
  const q = norm(query);
  if (id.product_name && (norm(id.product_name) === q || /\bunknown\b/i.test(id.product_name)) && !id.brand && !id.product_type) {
    id.product_name = null;
    out.checks.echoBlanked = true;
  }

  // Category contradiction (e.g. the user typed "safe" and the answer is a hair accessory).
  const asked = groupsIn(query);
  const answered = groupsIn(`${id.product_type || ''} ${id.product_name || ''}`);
  if (asked.size && (id.product_type || id.product_name) && ![...answered].some((g) => asked.has(g))) {
    out.checks.categoryConflict = true;
    out.uncertainty = `Possible match found (${id.product_name || id.product_type}), but it is not the kind of product you described, so it is not shown as an identification.`;
    for (const key of Object.keys(id)) if (key !== 'serial') id[key] = null;
    out.result_state = 'insufficient_evidence';
  }

  const identified = Boolean(id.brand || id.product_type || id.product_name);
  if (!identified && ['confirmed_product', 'likely_product'].includes(out.result_state)) out.result_state = 'insufficient_evidence';
  // "Confirmed" needs at least one sourced fact.
  if (out.result_state === 'confirmed_product' && !out.facts.some((f) => f.source_url) && !allowed.size) out.result_state = 'likely_product';
  return out;
}
