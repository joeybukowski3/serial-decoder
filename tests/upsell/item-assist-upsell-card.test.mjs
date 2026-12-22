import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Lightweight fake DOM element. Real attribute/child relationships aren't
// modeled — id/class lookups on innerHTML are resolved by scanning the
// markup string, which is enough to exercise ensureUpsellCard/renderUpsellCard
// without pulling in a full DOM implementation.
function makeEl(tag) {
  const el = {
    tagName: tag,
    id: '',
    className: '',
    open: false,
    href: '',
    textContent: '',
    style: {},
    attrs: {},
    children: [],
    _listeners: {},
    _html: '',
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); },
      contains(c) { return this._set.has(c); },
    },
    appendChild(child) { this.children.push(child); return child; },
    insertAdjacentElement(_pos, child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    addEventListener(type, handler) { (this._listeners[type] = this._listeners[type] || []).push(handler); },
    dispatchEvent(type) { (this._listeners[type] || []).forEach((h) => h()); },
    closest() { return null; },
    set innerHTML(v) {
      this._html = v;
      this._idNodes = {};
      this._classNodes = {};
      let m;
      const idRe = /id="([^"]+)"/g;
      while ((m = idRe.exec(v))) {
        const node = makeEl('span');
        node.id = m[1];
        this._idNodes[m[1]] = node;
      }
      const classRe = /class="([^"]+)"/g;
      while ((m = classRe.exec(v))) {
        m[1].split(/\s+/).forEach((cls) => {
          if (!this._classNodes[cls]) {
            const node = makeEl('div');
            node.className = m[1];
            this._classNodes[cls] = node;
          }
        });
      }
    },
    get innerHTML() { return this._html; },
    querySelector(sel) {
      if (sel.startsWith('#')) return (this._idNodes && this._idNodes[sel.slice(1)]) || null;
      if (sel.startsWith('.')) return (this._classNodes && this._classNodes[sel.slice(1)]) || null;
      return null;
    },
  };
  return el;
}

function makeContainer() {
  const el = makeEl('div');
  el.querySelector = function (sel) {
    if (sel.startsWith('#')) {
      const id = sel.slice(1);
      return this.children.find((c) => c.id === id) || null;
    }
    if (sel === '.results-body') return this._resultsBody || null;
    return null; // .result-warning / .serial-legacy-fields .determination-details: not present in this harness
  };
  return el;
}

// The offer is paused on the live site, so these tests turn it on to keep the card working for its return.
function loadUpsellContext({ cardsOn = true } = {}) {
  const analyticsCalls = [];
  const serialResults = makeContainer();
  const resultsBody = makeContainer();
  serialResults._resultsBody = resultsBody;

  const ctx = {
    console,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    URL,
    URLSearchParams,
    fetch: async () => ({ ok: false, text: async () => '', json: async () => ({}) }),
    history: { pushState: () => {} },
    window: {
      location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost', replace: () => {} },
      addEventListener: () => {},
      scrollTo: () => {},
      ItemAssistAnalytics: {
        track: (name, props) => { analyticsCalls.push({ name, props }); },
      },
    },
    document: {
      head: { appendChild: () => {} },
      body: { classList: { toggle() {}, add() {}, remove() {} }, style: {}, appendChild: () => {} },
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: (id) => (id === 'serialResults' ? serialResults : null),
      createElement: (tag) => makeEl(tag),
    },
    navigator: { clipboard: { writeText: async () => {} } },
  };
  ctx.window.document = ctx.document;
  vm.createContext(ctx);

  vm.runInContext(fs.readFileSync('decoder-data.js', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync('script.js', 'utf8'), ctx);
  if (cardsOn) vm.runInContext('ITEM_ASSIST_RESULT_CARDS_ON = true', ctx);

  return { ctx, analyticsCalls, resultsBody };
}

test('the offer is off by default: no card and no analytics on decoder or Smart Lookup results', () => {
  const { ctx, analyticsCalls, resultsBody } = loadUpsellContext({ cardsOn: false });
  vm.runInContext('renderUpsellCard("resolved", { brand: "GE", resultId: "r1" })', ctx);
  vm.runInContext('renderUpsellCard("noMatch", { brand: "LG", resultId: "s1" }, { service: "lkq_pricing", placement: "result-smart-lookup" })', ctx);
  assert.equal(resultsBody.children.length, 0);
  assert.equal(analyticsCalls.length, 0);
});

test('buildItemAssistReportUrl omits empty fields but always includes source', () => {
  const { ctx } = loadUpsellContext();
  const url = vm.runInContext('buildItemAssistReportUrl({})', ctx);
  assert.equal(url, 'https://itemassist.com/services?source=decodemyitem');
});

test('buildItemAssistReportUrl never emits a serial param, even if one is passed in', () => {
  const { ctx } = loadUpsellContext();
  const url = vm.runInContext(
    'buildItemAssistReportUrl({ brand: "GE", model: "ABC123", serial: "SHOULD-NOT-APPEAR", category: "appliances", resultId: "r1", resultStatus: "resolved" })',
    ctx
  );
  assert.ok(!url.includes('serial'), `URL leaked a serial param: ${url}`);
  assert.ok(!url.includes('SHOULD-NOT-APPEAR'));
});

test('buildItemAssistReportUrl only ever includes the approved param set', () => {
  const { ctx } = loadUpsellContext();
  const url = vm.runInContext(
    'buildItemAssistReportUrl({ service: "age_verification", brand: "GE", model: "ABC123", category: "appliances", resultId: "r1", resultStatus: "resolved", placement: "result-decoder", serial: "X" })',
    ctx
  );
  const params = new URL(url).searchParams;
  assert.deepEqual(
    [...params.keys()].sort(),
    ['brand', 'category', 'model', 'placement', 'result_id', 'result_status', 'service', 'source']
  );
  assert.equal(params.get('source'), 'decodemyitem');
});

test('buildItemAssistReportUrl safely encodes special characters', () => {
  const { ctx } = loadUpsellContext();
  const url = vm.runInContext(
    'buildItemAssistReportUrl({ brand: "GE Caf\\u00e9 & Co", model: "A/B 123?", category: "appliances", resultId: "r 1" })',
    ctx
  );
  const params = new URL(url).searchParams;
  assert.equal(params.get('brand'), 'GE Café & Co');
  assert.equal(params.get('model'), 'A/B 123?');
  assert.equal(params.get('result_id'), 'r 1');
  // The raw query string must not contain literal spaces, slashes, or "&" from values.
  assert.ok(!/\?.*brand=GE Caf/.test(url));
});

test('ensureUpsellCard is idempotent: repeated decodes never duplicate the card', () => {
  const { ctx, resultsBody } = loadUpsellContext();
  vm.runInContext('ensureUpsellCard()', ctx);
  vm.runInContext('ensureUpsellCard()', ctx);
  vm.runInContext('ensureUpsellCard()', ctx);
  const cards = resultsBody.children.filter((c) => c.id === 'itemAssistUpsellCard');
  assert.equal(cards.length, 1);
});

test('ensureUpsellCard reuses a mounted card when the mock has no querySelectorAll or cached reference', () => {
  const { ctx, resultsBody } = loadUpsellContext();
  const card = vm.runInContext('ensureUpsellCard()', ctx);
  vm.runInContext('lastUpsellCards = {}', ctx);
  assert.equal(vm.runInContext('ensureUpsellCard()', ctx), card);
  assert.equal(resultsBody.children.filter((child) => child.id === 'itemAssistUpsellCard').length, 1);
});

test('ensureUpsellCard removes duplicate mounted cards when querySelectorAll is available', () => {
  const { ctx } = loadUpsellContext();
  const card = vm.runInContext('ensureUpsellCard()', ctx);
  const duplicate = { remove() { this.removed = true; } };
  ctx.document.getElementById('serialResults').querySelectorAll = () => [card, duplicate];
  assert.equal(vm.runInContext('ensureUpsellCard()', ctx), card);
  assert.equal(duplicate.removed, true);
});

test('renderUpsellCard updates the same card in place for a second decoded item', () => {
  const { ctx, resultsBody } = loadUpsellContext();
  vm.runInContext(
    'renderUpsellCard("resolved", { brand: "GE", model: "GFW850", category: "appliances", resultId: "r1" })',
    ctx
  );
  const firstHref = vm.runInContext(
    'document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellCta").href',
    ctx
  );
  vm.runInContext(
    'renderUpsellCard("ambiguous", { brand: "Whirlpool", model: "WFE320M0JW0", category: "appliances", resultId: "r2" })',
    ctx
  );
  const secondHref = vm.runInContext(
    'document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellCta").href',
    ctx
  );
  const secondBody = vm.runInContext(
    'document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellBody").textContent',
    ctx
  );

  const cards = resultsBody.children.filter((c) => c.id === 'itemAssistUpsellCard');
  assert.equal(cards.length, 1, 'a second decode must not create a second card');
  assert.notEqual(firstHref, secondHref);
  assert.ok(secondHref.includes('brand=Whirlpool'));
  assert.ok(secondHref.includes('result_status=ambiguous'));
  assert.equal(secondBody, vm.runInContext('UPSELL_VARIANT_COPY.ambiguous', ctx));
});

for (const [variant, urlStatus] of [['resolved', 'resolved'], ['ambiguous', 'ambiguous'], ['noMatch', 'no_match']]) {
  test(`renderUpsellCard variant "${variant}" shows the matching copy and result_status`, () => {
    const { ctx } = loadUpsellContext();
    vm.runInContext(
      `renderUpsellCard(${JSON.stringify(variant)}, { brand: "GE", model: "M1", category: "appliances", resultId: "rid" })`,
      ctx
    );
    const bodyText = vm.runInContext(
      'document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellBody").textContent',
      ctx
    );
    const href = vm.runInContext(
      'document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellCta").href',
      ctx
    );
    assert.equal(bodyText, vm.runInContext(`UPSELL_VARIANT_COPY[${JSON.stringify(variant)}]`, ctx));
    assert.ok(href.includes(`result_status=${urlStatus}`));
    assert.ok(!href.includes('serial'));
  });
}

test('none of the upsell copy variants promise a specific manufacture year', () => {
  const { ctx } = loadUpsellContext();
  const copy = vm.runInContext('UPSELL_VARIANT_COPY', ctx);
  for (const [variant, text] of Object.entries(copy)) {
    assert.ok(!/\b(19|20)\d{2}\b/.test(text), `${variant} copy appears to cite a specific year: "${text}"`);
    assert.ok(!/\bguarantee/i.test(text), `${variant} copy should not use "guarantee": "${text}"`);
  }
});

test('the card follows the approved design: label, checklist, price, 10-item link and disclaimer', () => {
  const { ctx } = loadUpsellContext();
  const card = vm.runInContext('ensureUpsellCard()', ctx);
  assert.ok(card.innerHTML.includes('Item Assist &middot; our expert service'));
  assert.ok(card.innerHTML.includes('<strong>$25</strong>'));
  assert.ok(card.innerHTML.includes('Several items? Get the 10-item rate'));
  assert.ok(card.innerHTML.includes('Secure checkout with Stripe'));
  assert.ok(!card.innerHTML.includes('Pricing &amp; details'));
  assert.ok(!card.innerHTML.includes('<details'));
  assert.ok(card.innerHTML.includes('Not a manufacturer certification'));
});

test('analytics: card view fires once per render and never includes a serial', () => {
  const { ctx, analyticsCalls } = loadUpsellContext();
  vm.runInContext(
    'renderUpsellCard("resolved", { brand: "GE", model: "M1", serial: "SHOULD-NOT-APPEAR", category: "appliances", resultId: "rid" })',
    ctx
  );
  const viewed = analyticsCalls.filter((c) => c.name === 'item_assist_upsell_viewed');
  assert.equal(viewed.length, 1);
  assert.equal(viewed[0].props.resultStatus, 'resolved');
  for (const call of analyticsCalls) {
    assert.equal(Object.prototype.hasOwnProperty.call(call.props, 'serial'), false, `${call.name} must not carry a serial prop`);
    assert.ok(!JSON.stringify(call.props).includes('SHOULD-NOT-APPEAR'));
  }
});

test('analytics: a "viewed" event is not duplicated by an incidental rerender of the same result', () => {
  const { ctx, analyticsCalls } = loadUpsellContext();
  var call = 'renderUpsellCard("resolved", { brand: "GE", model: "M1", category: "appliances", resultId: "rid" })';
  vm.runInContext(call, ctx);
  vm.runInContext(call, ctx); // e.g. a duplicate paint/reflow calling the same render with identical context
  vm.runInContext(call, ctx);
  const viewed = analyticsCalls.filter((c) => c.name === 'item_assist_upsell_viewed');
  assert.equal(viewed.length, 1, 'identical rerenders of the same decode result must not refire "viewed"');

  // A genuinely new decode (fresh resultId) must still fire its own "viewed" event.
  vm.runInContext(
    'renderUpsellCard("ambiguous", { brand: "GE", model: "M1", category: "appliances", resultId: "rid-2" })',
    ctx
  );
  const viewedAfterNewDecode = analyticsCalls.filter((c) => c.name === 'item_assist_upsell_viewed');
  assert.equal(viewedAfterNewDecode.length, 2, 'a new decode result must fire a new "viewed" event');
});

test('analytics: card view and CTA click fire once without duplicate handlers across rerenders', () => {
  const { ctx, analyticsCalls } = loadUpsellContext();
  const render = 'renderUpsellCard("resolved", { brand: "GE", category: "appliances", resultId: "r1" })';
  vm.runInContext(render, ctx);
  vm.runInContext(render, ctx);
  vm.runInContext(render, ctx);
  vm.runInContext(`
    var cta = document.getElementById("serialResults").querySelector(".results-body").querySelector("#itemAssistUpsellCard").querySelector("#itemAssistUpsellCta");
    cta.dispatchEvent("click");
  `, ctx);

  const viewed = analyticsCalls.filter((c) => c.name === 'item_assist_upsell_viewed');
  const clicked = analyticsCalls.filter((c) => c.name === 'item_assist_upsell_clicked');
  assert.equal(viewed.length, 1);
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].props.resultStatus, 'resolved');
  assert.deepEqual(analyticsCalls.map((call) => call.name), ['item_assist_upsell_viewed', 'item_assist_upsell_clicked']);
});

test('payment link is off by default and only accepts Stripe payment links', () => {
  const { ctx } = loadUpsellContext();
  assert.equal(vm.runInContext('getItemAssistPaymentLink()', ctx), '');
  const card = vm.runInContext('ensureUpsellCard()', ctx);
  assert.ok(!card._html.includes('Pay $25'), 'pay button rendered while flag is off');
  assert.ok(card._html.includes('<strong>$25</strong>'), 'price line missing');
  vm.runInContext('ITEM_ASSIST_PAYMENT_LINK = "https://evil.example.com/pay"', ctx);
  assert.equal(vm.runInContext('getItemAssistPaymentLink()', ctx), '');
  vm.runInContext('ITEM_ASSIST_PAYMENT_LINK = "https://buy.stripe.com/test_abc123"', ctx);
  assert.equal(vm.runInContext('getItemAssistPaymentLink()', ctx), 'https://buy.stripe.com/test_abc123');
});

test('without a Stripe link the primary button starts the review on the services page; with one it pays directly', () => {
  const { ctx } = loadUpsellContext();
  vm.runInContext('renderUpsellCard("resolved", { brand: "Goodman", category: "hvac", resultId: "r1", serial: "SHOULD-NOT-APPEAR" })', ctx);
  const card = vm.runInContext('ensureUpsellCard()', ctx);
  const cta = card.querySelector('#itemAssistUpsellCta');
  assert.equal(cta.innerHTML, 'Start my review &middot; $25');
  assert.ok(cta.href.startsWith('https://itemassist.com/services?service=age_verification&'));
  assert.ok(cta.href.includes('placement=result-decoder'));
  assert.equal(card.querySelector('#itemAssistUpsellCardTitle').textContent, 'Need this backed up for a claim?');
  vm.runInContext('ITEM_ASSIST_PAYMENT_LINK = "https://buy.stripe.com/test_abc123"', ctx);
  vm.runInContext('renderUpsellCard("ambiguous", { brand: "Goodman", category: "hvac", resultId: "r2" })', ctx);
  assert.equal(cta.innerHTML, 'Pay $25 and start my review');
  assert.equal(cta.href, 'https://buy.stripe.com/test_abc123?client_reference_id=result-decoder__r2');
  assert.ok(!cta.href.includes('SHOULD-NOT-APPEAR'));
  assert.equal(card.querySelector('#itemAssistUpsellCardTitle').textContent, 'Let an expert pin down the exact year');
});

test('each service has its own Stripe constant, and only buy.stripe.com links are used', () => {
  const { ctx } = loadUpsellContext();
  for (const service of ['age_verification', 'lkq_pricing', 'full_claim_report', 'lkq_bundle']) {
    assert.equal(vm.runInContext(`getItemAssistPaymentLink(${JSON.stringify(service)})`, ctx), '', service);
  }
  vm.runInContext('ITEM_ASSIST_PAYMENT_LINK_LKQ = "https://buy.stripe.com/lkq_1"; ITEM_ASSIST_PAYMENT_LINK_FULL_REPORT = "https://pay.example.com/x"', ctx);
  assert.equal(vm.runInContext('getItemAssistPaymentLink("lkq_pricing")', ctx), 'https://buy.stripe.com/lkq_1');
  assert.equal(vm.runInContext('getItemAssistPaymentLink("full_claim_report")', ctx), '');
  assert.equal(vm.runInContext('getItemAssistPaymentLink("age_verification")', ctx), '');
});

test('Smart Lookup results offer the $35 LKQ service and analytics carry placement and service, never a serial', () => {
  const { ctx, analyticsCalls } = loadUpsellContext();
  const opts = '{ service: "lkq_pricing", placement: "result-smart-lookup" }';
  vm.runInContext(`renderUpsellCard("resolved", { brand: "LG", model: "OLED55C3", category: "TV", resultId: "s1", serial: "SHOULD-NOT-APPEAR" }, ${opts})`, ctx);
  const card = vm.runInContext(`ensureUpsellCard(${opts})`, ctx);
  assert.ok(card.innerHTML.includes('<strong>$35</strong>'));
  assert.ok(card.innerHTML.includes('LKQ replacement match'));
  const cta = card.querySelector('#itemAssistUpsellCta');
  assert.equal(cta.innerHTML, 'Start my review &middot; $35');
  assert.ok(cta.href.includes('service=lkq_pricing'));
  cta.dispatchEvent('click');
  const names = analyticsCalls.map((call) => call.name);
  assert.deepEqual(names, ['item_assist_upsell_viewed', 'item_assist_upsell_clicked']);
  for (const call of analyticsCalls) {
    assert.equal(call.props.placement, 'result-smart-lookup');
    assert.equal(call.props.service, 'lkq_pricing');
    assert.ok(!JSON.stringify(call.props).includes('SHOULD-NOT-APPEAR'));
  }
});
