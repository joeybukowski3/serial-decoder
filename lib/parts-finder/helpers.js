// Pure helpers for the repair parts finder. No page access, so they can be unit tested.
import { APPLIANCES, SYMPTOMS } from './tree.js';

// ── Affiliate link ──
// Leave this empty until a parts affiliate program gives you a link. Links then go straight
// to the retailer and no commission text is shown.
// To turn it on, paste the program's deep link between the quotes and put {url} where the
// destination page goes. It must start with https://. Example with a made-up ID:
//   'https://www.example-affiliate.com/click?id=FAKE123&url={url}'
export const PARTS_AFFILIATE_TEMPLATE = '';

const RETAILER = 'https://www.partselect.com';

/** Letters and numbers only, or '' when it cannot be a real model number. */
export function normalizeModel(input) {
  const model = String(input ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (model.length < 4 || model.length > 25 || !/\d/.test(model)) return '';
  return model;
}

/** The retailer's parts page for a model, or its "find your model number" page. */
export function buildPartsUrl(model) {
  const clean = normalizeModel(model);
  return clean
    ? `${RETAILER}/Models/${encodeURIComponent(clean)}/Parts/`
    : `${RETAILER}/Find-Your-Model-Number/`;
}

export function isAffiliateActive(template = PARTS_AFFILIATE_TEMPLATE) {
  if (typeof template !== 'string' || !template.startsWith('https://') || !template.includes('{url}')) return false;
  try {
    new URL(template.replaceAll('{url}', 'x'));
    return true;
  } catch {
    return false;
  }
}

export function buildOutboundUrl(url, template = PARTS_AFFILIATE_TEMPLATE) {
  return isAffiliateActive(template) ? template.replaceAll('{url}', () => encodeURIComponent(url)) : url;
}

// ── Which appliance is it? ──
// Used on Smart Lookup results. Returns an id only when exactly one of the five appliances
// clearly matches. Keep in sync with matchPartsAppliance in
// src/browser/smart-lookup-controller.js, which cannot import this file.
export function matchApplianceType(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(microwaves?|hoods?|extenders?|toasters?|pizza|air fryers?|mini|compact|wine|beverage|portable|pressure|power|window|parts?|filters?|hair|hand|boot|shoe|air dryers?|accessor(y|ies))\b/.test(t)) return null;
  const found = [];
  if (/\b(refrigerators?|fridges?)\b/.test(t)) found.push('refrigerator');
  if (/\bdishwashers?\b/.test(t)) found.push('dishwasher');
  if (/\b(washers?|washing machines?)\b/.test(t)) found.push('washer');
  if (/\bdryers?\b/.test(t)) found.push('dryer');
  if (/\b(ranges?|stoves?|ovens?)\b/.test(t)) found.push('range');
  return found.length === 1 ? found[0] : null;
}

// ── Brands ──
// Ids match the decoder's brand ids, so only a known id is ever sent to analytics.
export const BRANDS = [
  ['amana', 'Amana'], ['bosch', 'Bosch'], ['cafe', 'Café'], ['crosley', 'Crosley'],
  ['electrolux', 'Electrolux'], ['frigidaire', 'Frigidaire'], ['ge', 'GE'],
  ['ge_monogram', 'GE Monogram'], ['ge_profile', 'GE Profile'], ['hotpoint', 'Hotpoint'],
  ['jenn_air', 'Jenn-Air'], ['kenmore', 'Kenmore'], ['kitchenaid', 'KitchenAid'], ['lg', 'LG'],
  ['magic_chef', 'Magic Chef'], ['maytag', 'Maytag'], ['roper', 'Roper'], ['samsung', 'Samsung'],
  ['speed_queen', 'Speed Queen'], ['sub_zero', 'Sub-Zero'], ['tappan', 'Tappan'],
  ['thermador', 'Thermador'], ['whirlpool', 'Whirlpool'], ['white_westinghouse', 'White-Westinghouse'],
];

/** A known brand id from a decoder id ("maytag_post_2006") or a name ("Jenn-Air"), else ''. */
export function resolveBrandId(value) {
  let id = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_(post|pre)_\d{4}$/, '');
  if (id === 'general_electric' || id === 'ge_appliances') id = 'ge';
  if (id === 'jennair') id = 'jenn_air';
  return BRANDS.some(([known]) => known === id) ? id : '';
}

// ── Details passed from a result page ──
// Kept in sessionStorage, not the page address, because Google Analytics records addresses.
export const PREFILL_KEY = 'dmiPartsFinder';
const SOURCES = ['serial-decoder', 'smart-lookup'];

/** Turns the stored text into safe values. Anything unexpected becomes empty. */
export function parsePrefill(raw) {
  let data = null;
  try { data = JSON.parse(raw); } catch { /* handled below */ }
  if (!data || typeof data !== 'object') data = {};
  return {
    brand: resolveBrandId(data.brand),
    model: normalizeModel(data.model),
    appliance: APPLIANCES.some((a) => a.id === data.appliance) ? data.appliance : '',
    source: SOURCES.includes(data.source) ? data.source : 'direct',
  };
}

// ── Tree lookups ──
export function symptomsFor(appliance, fuel) {
  return SYMPTOMS.filter((s) => s.appliance === appliance && (!s.fuel || s.fuel === fuel));
}

export function findSymptom(id) {
  return SYMPTOMS.find((s) => s.id === id) || null;
}

// ── Plain HTML copy of the tree, for visitors without JavaScript ──
const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const list = (items) => `<ul class="bullet-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;

// Native <details> rows, so they open and close without JavaScript too. Rows in a group
// share a name, so opening one closes the last.
function renderEntry(entry) {
  const fuel = entry.fuel ? ` (${entry.fuel})` : '';
  const checks = list(entry.checks.map(escapeHtml));
  const body = entry.stop
    ? `<p><strong>${escapeHtml(entry.stop)}</strong></p>\n              <p>What is safe to do:</p>${checks}`
    : `<div class="pf-ref-cols"><div><p>Check first:</p>${checks}</div>\n              <div><p>Possible parts:</p>${list(entry.parts.map((p) => `<strong>${escapeHtml(p.name)}:</strong> ${escapeHtml(p.why)}`))}</div></div>`;
  return `            <details class="pf-ref-item" name="pf-${entry.appliance}" data-symptom="${entry.id}">
              <summary><h3>${escapeHtml(entry.label + fuel)}</h3></summary>
              ${body}
              <p>${escapeHtml(entry.safety)}</p>
            </details>`;
}

export function renderReferenceHtml() {
  const groups = [...APPLIANCES, { id: 'any', label: 'Stop and get help first' }];
  return groups.map((group) => `          <section class="pf-ref" id="parts-${group.id}" data-appliance="${group.id}">
            <h2>${escapeHtml(group.id === 'any' ? group.label : `${group.label} problems and possible parts`)}</h2>
${SYMPTOMS.filter((s) => s.appliance === group.id).map(renderEntry).join('\n')}
          </section>`).join('\n');
}
