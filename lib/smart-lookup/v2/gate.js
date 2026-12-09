// Free, deterministic input gate. Decides whether an input is worth a paid search.
// Anything it stops gets a short guidance card and never reaches a provider.

const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[\w.-]+\.(?:com|net|org|io|co|us|uk|ca)\b(?:\/\S*)?/i;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]+\b/;
const INJECTION_RE = /\b(?:ignore|disregard|forget)\b.{0,30}\b(?:instructions|prompt|rules|above)\b|\bsystem prompt\b|\byou are (?:now|chatgpt|an? ai)\b|\bjailbreak\b|<\s*script\b/i;
const MASH_RE = /(?:qwer|wert|asdf|sdfg|dfgh|fghj|ghjk|hjkl|zxcv|xcvb|cvbn|vbnm|uiop)/i;
const NEEDS_ID_RE = /\b(?:this|my|it|its)\b/i;
const QUESTION_RE = /\?|\b(?:what|when|how|is|does|which|where|why|can)\b/i;

const CARDS = {
  'too-short': {
    heading: 'Add a little more detail',
    body: 'Smart Lookup needs at least a brand, a model number or a short product description.',
    nextStep: 'Enter the model number from the product label, for example "Whirlpool WTW5000DW0".',
  },
  'not-a-product': {
    heading: 'This doesn’t look like a product search',
    body: 'Smart Lookup researches appliances, HVAC equipment, water heaters, electronics and similar products.',
    nextStep: 'Enter the brand and model number from the product label, or describe the item.',
  },
  'number-only': {
    heading: 'A number alone can’t identify a product',
    body: 'Long numbers like this are usually serial numbers, barcodes or tracking numbers. Serial formats are brand-specific, so the number can’t be matched to a product by itself.',
    nextStep: 'Add the brand and the model number from the same label. The model number is usually marked "Model", "M/N" or "Mod. No.".',
  },
  'needs-identifier': {
    heading: 'Which product do you mean?',
    body: 'To answer this we need to know the exact product.',
    nextStep: 'Find the rating label (inside the door, on the back or side panel, or on the outdoor unit) and enter the brand and model number.',
  },
};

export function gateCard(kind) {
  return { kind, ...CARDS[kind] };
}

function hasIdentifierToken(query) {
  return query.split(/\s+/).some((token) => /\d/.test(token) && /[a-z]/i.test(token) && token.replace(/[^a-z0-9]/gi, '').length >= 3)
    || query.split(/\s+/).some((token) => /^\d[\d.-]{4,}$/.test(token));
}

/**
 * @param {string} query  normalized user input
 * @param {object} queryInfo  classifySmartLookupQuery() result (hints only)
 * @returns {{action: 'research'} | {action: 'card', card: object}}
 */
export function gateQuery(query, queryInfo = {}) {
  const text = String(query || '').trim();
  const compact = text.replace(/[^a-z0-9]/gi, '');
  if (compact.length < 3) return { action: 'card', card: gateCard('too-short') };
  if (URL_RE.test(text) || EMAIL_RE.test(text) || INJECTION_RE.test(text)) return { action: 'card', card: gateCard('not-a-product') };
  if (MASH_RE.test(text) || /(.)\1{4,}/.test(compact)) return { action: 'card', card: gateCard('not-a-product') };
  if (text.split(/\s+/).length > 30) return { action: 'card', card: gateCard('not-a-product') };

  const brand = queryInfo.brand || queryInfo.enteredBrand || queryInfo.recognizedBrand || '';
  const hasWords = /[a-z]{3,}/i.test(text.replace(/\(\d+\)/g, ''));
  // Digits only (barcodes, tracking and bare serial numbers) with no brand or product word.
  if (!brand && !hasWords && /^\d{9,}$/.test(compact)) return { action: 'card', card: gateCard('number-only') };

  // "Is this dishwasher discontinued?" — a question about an unnamed product.
  if (!brand && QUESTION_RE.test(text) && NEEDS_ID_RE.test(text) && !hasIdentifierToken(text)) {
    return { action: 'card', card: gateCard('needs-identifier') };
  }
  return { action: 'research' };
}
