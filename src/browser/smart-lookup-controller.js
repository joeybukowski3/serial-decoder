(function () {
  'use strict';

  var state = {
    sequence: 0,
    fingerprint: '',
    controller: null,
    age: { status: 'idle', data: null, error: null, stageIndex: 0, copy: null },
    lastStartedAt: 0,
    ageStageTimers: [],
    lastNeedsDetail: null,
  };
  var inflight = new Map();
  var recent = new Map();

  // Progressive loading messages shown while a request is in flight. These
  // are honest, generic status updates -- not a claim about which provider
  // is currently running. There is no streaming signal from the server, so
  // the timing here is a best-effort UX heuristic, not confirmed telemetry.
  // Once a response actually arrives, renderAge() shows a real "backup
  // source" note only when the API reports fallbackUsed === true.
  var AGE_LOADING_STAGES = [
    { atMs: 0, message: 'Checking known model and serial data…' },
    { atMs: 900, message: 'Searching trusted model evidence…' },
    { atMs: 3200, message: 'Still working — checking a backup source…' },
  ];
  var SMART_LOOKUP_NOTES_MAX_LENGTH = 300;

  // Copy for every non-success Smart Lookup age outcome. Each entry keeps a
  // short heading, a plain-language explanation, and one concrete next step.
  // None of these ever fabricate a year or claim more certainty than the API
  // actually has.
  var AGE_OUTCOME_COPY = {
    'missing-input': {
      heading: 'More details needed',
      body: 'We couldn’t verify this yet.',
      tryNext: 'Try adding the brand, model number, category, or serial number.',
    },
    'model-only-insufficient': {
      heading: 'Not enough evidence yet',
      body: 'We found the model-style input, but not enough verified production evidence to estimate a manufacture year.',
      tryNext: 'Add the serial number for a more accurate result, or use the Serial Number Decoder.',
    },
    'serial-only-no-brand': {
      heading: 'Brand needed',
      body: 'Serial numbers are brand-specific.',
      tryNext: 'Add the brand and item type so we can use the right decoding pattern.',
    },
    'brand-missing': {
      heading: 'Brand needed',
      body: 'This looks like a product description, but we could not identify the brand.',
      tryNext: 'Add the brand so we can recognize the product family.',
    },
    'product-family-recognized': {
      heading: 'Product family recognized',
      body: 'This looks like a product-family or retailer-title description, not an exact model number.',
      tryNext: 'Add the exact model number from the product label.',
    },
    'exact-model-insufficient': {
      heading: 'Exact model recognized',
      body: 'We recognized the exact model number, but this product-family context does not establish a unit manufacture date.',
      tryNext: 'Use the serial number for unit-specific manufacture dating.',
    },
    'product-year-unverified': {
      heading: 'Product recognized, year not verified yet',
      body: 'We recognized the product, but do not have enough supported evidence to show a year context.',
      tryNext: 'Add the exact model number or serial number from the product label.',
    },
    timeout: {
      heading: 'Taking longer than expected',
      body: 'Live research did not finish in time. Try again, or add more item details so we can narrow the estimate.',
      tryNext: 'Try again, or add the model number, machine type, or serial number from the product label.',
    },
    'rate-limited': {
      heading: 'Temporarily at capacity',
      body: 'Smart Lookup provider capacity is temporarily limited.',
      tryNext: 'Try again in a moment — local and cached lookups remain available.',
    },
    malformed: {
      heading: 'Result not reliable enough',
      body: 'We found possible information, but it was not reliable enough to show as a verified result.',
      tryNext: 'Try again, or add the exact model number.',
    },
    conflict: {
      heading: 'Conflicting information',
      body: 'The evidence we found about this model does not agree, so we are not choosing a year.',
      tryNext: 'Try adding the exact model number, or use the Serial Number Decoder for a unit-specific date.',
    },
    'unavailable-generic': {
      heading: 'Lookup unavailable',
      body: 'Smart Lookup could not establish a defensible result right now.',
      tryNext: 'Try again in a moment.',
    },
    'network-error': {
      heading: 'Lookup unavailable',
      body: 'We couldn’t reach Smart Lookup just now.',
      tryNext: 'Check your connection and try again.',
    },
    'unusable-query': {
      heading: 'We couldn’t identify a product',
      body: 'This search didn’t contain a recognizable brand, category, or product description.',
      tryNext: 'Add a brand, category, or model number so Smart Lookup can identify the item.',
    },
    'brand-category-recognized': {
      heading: 'Broad brand/category guidance',
      body: 'We recognized the brand and category, but not a specific model.',
      tryNext: 'Enter the complete model number or serial number from the product label.',
    },
  };

  // Headings and short explanations shown for a result whose precision is
  // less than an exact model -- these tell the user WHY the result is
  // broad, what it covers, and what it does not establish, per the
  // progressive-specificity product requirement.
  var PRECISION_HEADINGS = {
    exact: 'Exact model result',
    'narrow-range': 'Narrow model-line estimate',
    'model-line-range': 'Model-line estimate',
    'family-range': 'Broad product-family estimate',
    'broad-range': 'Broad brand/category guidance',
    'general-guidance': 'General product guidance',
  };

  function precisionExplanation(data) {
    if (!data || !data.precisionLevel) return '';
    if (data.precisionLevel === 'family-range') {
      return (data.recognizedFamily || data.productFamily || 'This product name')
        + ' was used across multiple generations, so this result describes the overall family rather than one exact configuration.';
    }
    if (data.precisionLevel === 'model-line-range') {
      return 'This result describes the ' + (data.recognizedSeries || data.seriesLine || 'model line')
        + ' rather than one exact configuration.';
    }
    if (data.precisionLevel === 'broad-range') {
      return 'This result describes the recognized brand and category broadly, not one specific model.';
    }
    if (data.precisionLevel === 'general-guidance') {
      return 'This is general guidance rather than information about one specific product.';
    }
    return '';
  }

  // Validation/provider error codes that mean "we got a response, but it did
  // not pass our reliability checks" -- distinct from a timeout (took too
  // long) or a conflict (internally inconsistent data).
  var MALFORMED_AGE_ERROR_CODES = {
    UNRELATED_BRAND: 1,
    UNRELATED_MODEL: 1,
    INVALID_YEAR: 1,
    INVALID_EVIDENCE: 1,
    INVALID_RESULT: 1,
    PROVIDER_MALFORMED_JSON: 1,
    GROQ_MALFORMED_JSON: 1,
    XAI_MALFORMED_RESPONSE: 1,
    XAI_SCHEMA_INVALID: 1,
    PROVIDER_EMPTY: 1,
    GROQ_EMPTY: 1,
    XAI_EMPTY_RESULT: 1,
    INVALID_PROVIDER_RESULT: 1,
    PROVIDER_RESPONSE_INVALID: 1,
    INVALID_YEAR_CONTEXT: 1,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function normalize(value) {
    return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function normalizeNotes(value) {
    var normalized = normalize(value);
    return normalized.length > SMART_LOOKUP_NOTES_MAX_LENGTH
      ? normalized.slice(0, SMART_LOOKUP_NOTES_MAX_LENGTH).trim()
      : normalized;
  }

  function hashString(value) {
    var text = String(value || '');
    var hash = 2166136261;
    var index;
    for (index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    }
    return (hash >>> 0).toString(16);
  }

  function fingerprint(query, notes) {
    return JSON.stringify({
      query: normalize(query).toLowerCase(),
      notesHash: normalizeNotes(notes) ? hashString(normalizeNotes(notes)) : '',
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function resultsRoot() {
    return $('smart-lookup-results');
  }

  function lookupNotes() {
    var notes = $('lookup-notes');
    return notes ? normalizeNotes(notes.value) : '';
  }

  function wantsV2() {
    try {
      var param = new URLSearchParams(window.location.search).get('v2');
      if (param === '1') window.sessionStorage.setItem('dmi_smart_v2', '1');
      if (param === '0') window.sessionStorage.removeItem('dmi_smart_v2');
      return window.sessionStorage.getItem('dmi_smart_v2') === '1';
    } catch (_) {
      return false;
    }
  }

  function requestBody(query, notes, retry) {
    var body = { query: query };
    if (wantsV2()) body.v2 = true;
    if (notes) body.notes = notes;
    // A Retry asks the server to research again instead of replaying a
    // short-lived cached answer; it is still one logical lookup server-side.
    if (retry) body.retry = true;
    return body;
  }

  // Anonymous first-party visitor ID. A random value the browser generates and
  // keeps in its own localStorage: not derived from the device, screen, fonts,
  // canvas or anything else about the visitor (no fingerprinting), never sent
  // to analytics or any third party, and only attached to /api/age-lookup so
  // AI-backed lookups can be metered per visitor. If storage is unavailable it
  // is simply omitted and the server falls back to a hashed-IP subject.
  var VISITOR_STORAGE_KEY = 'dmi_visitor_v1';
  var visitorIdMemo = null;

  function randomVisitorId() {
    var cryptoApi = window.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID().replace(/-/g, '');
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
      var bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      return Array.prototype.map.call(bytes, function (byte) { return ('0' + byte.toString(16)).slice(-2); }).join('');
    }
    return '';
  }

  function visitorId() {
    if (visitorIdMemo) return visitorIdMemo;
    var valid = /^[A-Za-z0-9_-]{16,64}$/;
    try {
      var stored = window.localStorage.getItem(VISITOR_STORAGE_KEY);
      if (stored && valid.test(stored)) { visitorIdMemo = stored; return stored; }
    } catch (_) { /* storage blocked: fall through */ }
    var fresh = randomVisitorId();
    if (!valid.test(fresh)) return '';
    visitorIdMemo = fresh;
    try { window.localStorage.setItem(VISITOR_STORAGE_KEY, fresh); } catch (_) { /* memory-only */ }
    return fresh;
  }

  function requestHeaders() {
    var headers = { 'Content-Type': 'application/json' };
    var id = visitorId();
    if (id) headers['X-Visitor-Id'] = id;
    return headers;
  }

  function submitButtons() {
    var buttons = [];
    var legacyButton = $('smartLookupBtn');
    if (legacyButton) buttons.push(legacyButton);
    Array.prototype.forEach.call(document.querySelectorAll('[data-smart-lookup-submit="1"]'), function (button) {
      if (buttons.indexOf(button) === -1) buttons.push(button);
    });
    return buttons;
  }

  function setBusy(isBusy) {
    submitButtons().forEach(function (button) {
      button.disabled = Boolean(isBusy);
      button.setAttribute('aria-busy', isBusy ? 'true' : 'false');
      button.classList.toggle('is-loading', Boolean(isBusy));
    });
  }

  // Shares the same result-shell layout classes as the Serial Decoder results
  // so both tools present a compact search summary and primary result beside
  // Item Assist.
  function ensureShell() {
    var root = resultsRoot();
    if (!root) return null;
    // ensureUpsellCard() (script.js) looks up its mount via
    // document.getElementById(resultsContainerId).querySelector(".results-body") -- for
    // the age flow that's #ageResults > ... > #smart-lookup-results. Without this class
    // on #smart-lookup-results, that lookup always failed and the Item Assist card never
    // mounted here at all. result-shell.css already has dormant, ID-scoped rules keyed off
    // "#smart-lookup-results.results-body" (its dark-theme text-color overrides), so this
    // also activates styling that was already written for this class, not new styling.
    root.classList.add('results-body');
    if (!root.querySelector('[data-smart-lookup-controller="1"]')) {
      root.innerHTML = '<div class="rs-search-summary" id="smartLookupSearchSummary"></div>' +
        '<div class="rs-primary-row">' +
          '<div class="smart-lookup-controller" data-smart-lookup-controller="1">' +
            '<section class="sl-progressive-card sl-progressive-card--age rs-primary-card" id="smart-lookup-age-panel" aria-live="polite"></section>' +
          '</div>' +
          '<div id="smartLookupItemAssistMount"></div>' +
        '</div>';
    }
    return root.querySelector('[data-smart-lookup-controller="1"]');
  }

  function updateSearchSummary(query) {
    var el = $('smartLookupSearchSummary');
    if (!el) return;
    el.innerHTML = query
      ? '<div class="rs-search-summary-item"><span class="rs-search-summary-label">Query</span><span class="rs-search-summary-value">' + escapeHtml(query) + '</span></div>'
      : '';
  }

  var lastUpsellSignature = '';
  // Mounts the same Item Assist escalation card used by the Serial Decoder,
  // in the same top-level position (beside the primary result), once the
  // age lookup has settled. UI-only: does not affect lookup/research logic.
  function mountUpsell(query, ageState) {
    if (typeof window.renderUpsellCard !== 'function' || !query) return;
    var data = ageState.data || {};
    var variant = ageState.status === 'success' ? 'resolved' : 'noMatch';
    var signature = variant + '|' + query;
    var root = resultsRoot();
    if (lastUpsellSignature === signature && root && root.querySelector('.ia-upsell-card')) return;
    lastUpsellSignature = signature;
    window.renderUpsellCard(variant, {
      brand: data.brand || '',
      model: data.exactModel || data.model || '',
      category: data.itemCategory || data.productFamily || '',
      resultId: typeof window.generateDecodeResultId === 'function' ? window.generateDecodeResultId() : String(Date.now()),
    }, {
      resultsContainerId: 'ageResults',
      mountId: 'smartLookupItemAssistMount',
      cardId: 'smartLookupItemAssistCard',
      bodyId: 'smartLookupItemAssistBody',
      ctaId: 'smartLookupItemAssistCta',
      service: 'lkq_pricing',
      placement: 'result-smart-lookup',
    });
  }

  // Keyword→RCV/ACV-item-id matching for the "Estimate RCV / ACV" linkout below. Keep
  // this in sync with matchRcvAcvItemFromCategoryText in lib/rcv-acv-linkout-helpers.js
  // (duplicated here because this file is built as a classic, non-module script — see
  // scripts/build-smart-lookup-browser.js). Word-boundary regexes so e.g. "washer" never
  // matches inside "dishwasher". Every id here must exist as a CONFIRMED item in
  // lib/calculators/rcv-acv-items.js; ambiguous categories (a bare "dryer", "air
  // conditioner" with no "central" qualifier, etc.) are intentionally left unmapped.
  var RCV_ACV_ITEM_IDS = {
    REFRIGERATOR: 'kitchen-appliances-refrigerator',
    DISHWASHER: 'kitchen-appliances-dishwasher',
    WASHER: 'laundry-washing-machine',
    ELECTRIC_DRYER: 'laundry-electric-dryer',
    GAS_DRYER: 'laundry-gas-dryer',
    MICROWAVE: 'kitchen-appliances-microwave-oven',
    CENTRAL_AC: 'hvac-heating-cooling-central-air-conditioner',
    HEAT_PUMP: 'hvac-heating-cooling-heat-pump-air-to-air',
    WATER_HEATER: 'water-heaters-plumbing-water-heater-electric-gas-or-oil',
    TANKLESS_WATER_HEATER: 'water-heaters-plumbing-tankless-water-heater',
    GARBAGE_DISPOSAL: 'kitchen-appliances-garbage-disposal',
  };

  function matchRcvAcvItemFromCategoryText(text) {
    var t = String(text || '').toLowerCase();
    if (!t) return null;
    if (/\btankless\b/.test(t) && /\bwater heaters?\b/.test(t)) return RCV_ACV_ITEM_IDS.TANKLESS_WATER_HEATER;
    if (/\bwater heaters?\b/.test(t)) return RCV_ACV_ITEM_IDS.WATER_HEATER;
    if (/\bdishwashers?\b/.test(t)) return RCV_ACV_ITEM_IDS.DISHWASHER;
    if (/\bwashers?\b/.test(t) || /\bwashing machines?\b/.test(t)) return RCV_ACV_ITEM_IDS.WASHER;
    if (/\belectric dryers?\b/.test(t)) return RCV_ACV_ITEM_IDS.ELECTRIC_DRYER;
    if (/\bgas dryers?\b/.test(t)) return RCV_ACV_ITEM_IDS.GAS_DRYER;
    if (/\bmicrowaves?\b/.test(t) && !/\bbuilt-?in\b/.test(t)) return RCV_ACV_ITEM_IDS.MICROWAVE;
    if (/\bcentral\b/.test(t) && (/\bair conditioners?\b/.test(t) || /\bac\b/.test(t))) return RCV_ACV_ITEM_IDS.CENTRAL_AC;
    if (/\bheat pumps?\b/.test(t)) return RCV_ACV_ITEM_IDS.HEAT_PUMP;
    if (/\bgarbage disposals?\b/.test(t) || /\bdisposals?\b/.test(t)) return RCV_ACV_ITEM_IDS.GARBAGE_DISPOSAL;
    if (/\brefrigerators?\b/.test(t) || /\bfridges?\b/.test(t)) {
      if (/\bmini\b/.test(t) || /\bcompact\b/.test(t) || /\bbuilt-?in\b/.test(t) || /\bwine\b/.test(t)) return null;
      return RCV_ACV_ITEM_IDS.REFRIGERATOR;
    }
    return null;
  }

  // State-appropriate body copy for the RCV/ACV sidebar card. Keep this in sync with
  // getRcvAcvSidebarCopy in lib/rcv-acv-linkout-helpers.js (duplicated here because this
  // file is built as a classic, non-module script).
  function rcvAcvSidebarCopy(basis) {
    if (basis === 'estimated') return 'Use this estimated age to preview depreciation and actual cash value.';
    if (basis === 'deterministic') return "Use this item's age to estimate depreciation and actual cash value.";
    return 'Estimate depreciation and actual cash value for this item.';
  }

  var lastRcvAcvLinkoutSignature = '';
  // Mounts an "RCV / ACV Calculator" sidebar card once an age lookup has succeeded,
  // directly under the Item Assist card in the same right-column mount
  // (#smartLookupItemAssistMount -- see .rs-primary-row in result-shell.css) so the two
  // read as a matched pair rather than two separate, competing links. Age is only ever
  // taken from data.individualManufactureYear (or an equivalent exact-unit
  // data.yearContext) -- never from introductionYear (product-family launch date, not
  // this unit's age) and never from a production range midpoint. See getYearContext()
  // above for the same distinction the results panel itself uses.
  function mountRcvAcvLinkout(query, ageState) {
    var root = resultsRoot();
    if (!root || !query) return;
    var data = (ageState && ageState.data) || {};

    var context = getYearContext(data);
    var age = null;
    var basis = null;
    if (context && context.isExactUnitDate && typeof context.value === 'number' && isFinite(context.value)) {
      var computedAge = new Date().getFullYear() - context.value;
      if (computedAge >= 0) {
        age = computedAge;
        basis = 'estimated';
      }
    }

    var itemId = matchRcvAcvItemFromCategoryText(data.itemCategory || data.productFamily || '');
    var signature = query + '|' + age + '|' + itemId;
    if (lastRcvAcvLinkoutSignature === signature) return;
    lastRcvAcvLinkoutSignature = signature;

    var params = [];
    if (age !== null) params.push('age=' + encodeURIComponent(String(age)));
    if (itemId) params.push('item=' + encodeURIComponent(itemId));
    params.push('source=smart-lookup');
    if (basis) params.push('basis=' + encodeURIComponent(basis));
    var url = '/rcv-acv-calculator?' + params.join('&');

    var mount = $('smartLookupItemAssistMount');
    if (!mount) return;
    var card = mount.querySelector('.rcv-acv-sidebar-card');
    if (!card) {
      card = document.createElement('div');
      card.className = 'rcv-acv-sidebar-card';
      mount.appendChild(card);
    }
    card.innerHTML = '<div class="rcv-acv-sidebar-header">' +
      '<span class="rcv-acv-sidebar-icon" aria-hidden="true">🧮</span>' +
      '<h4 class="rcv-acv-sidebar-title">RCV / ACV CALCULATOR</h4>' +
      '</div>' +
      '<p class="rcv-acv-sidebar-body">' + escapeHtml(rcvAcvSidebarCopy(basis)) + '</p>' +
      '<a class="rcv-acv-sidebar-cta" href="' + escapeHtml(url) + '">Estimate RCV / ACV</a>';
  }

  // Same rules as matchApplianceType in lib/parts-finder/helpers.js (duplicated here
  // because this file is built as a classic, non-module script).
  function matchPartsAppliance(text) {
    var t = String(text || '').toLowerCase();
    if (/\b(microwaves?|hoods?|extenders?|toasters?|pizza|air fryers?|mini|compact|wine|beverage|portable|pressure|power|window|parts?|filters?|hair|hand|boot|shoe|air dryers?|accessor(y|ies))\b/.test(t)) return null;
    var found = [];
    if (/\b(refrigerators?|fridges?)\b/.test(t)) found.push('refrigerator');
    if (/\bdishwashers?\b/.test(t)) found.push('dishwasher');
    if (/\b(washers?|washing machines?)\b/.test(t)) found.push('washer');
    if (/\bdryers?\b/.test(t)) found.push('dryer');
    if (/\b(ranges?|stoves?|ovens?)\b/.test(t)) found.push('range');
    return found.length === 1 ? found[0] : null;
  }

  // "Need a repair part?" card under the RCV/ACV card, only when the category clearly
  // matches one appliance. Details go through sessionStorage, never the page address.
  function mountPartsFinderCard(ageState) {
    var mount = $('smartLookupItemAssistMount');
    if (!mount) return;
    var existing = mount.querySelector('.parts-finder-card');
    if (existing) mount.removeChild(existing);
    var data = (ageState && ageState.status === 'success' && ageState.data) || {};
    var appliance = matchPartsAppliance(data.itemCategory || data.productFamily || '');
    if (!appliance) return;
    var card = document.createElement('div');
    card.className = 'rcv-acv-sidebar-card parts-finder-card';
    card.innerHTML = '<div class="rcv-acv-sidebar-header">' +
      '<span class="rcv-acv-sidebar-icon" aria-hidden="true">🔧</span>' +
      '<h4 class="rcv-acv-sidebar-title">Need a repair part?</h4>' +
      '</div>' +
      '<p class="rcv-acv-sidebar-body">Answer a few questions to find possible parts for your model.</p>' +
      '<a class="rcv-acv-sidebar-cta" href="/appliance-parts-finder">Find repair parts</a>';
    card.querySelector('a').addEventListener('click', function () {
      try {
        window.sessionStorage.setItem('dmiPartsFinder', JSON.stringify({
          brand: data.brand || '',
          model: data.exactModel || data.model || '',
          appliance: appliance,
          source: 'smart-lookup',
        }));
      } catch (_) {}
    });
    mount.appendChild(card);
  }

  function showResults() {
    var loading = $('ageLoading');
    var ageResults = $('ageResults');
    var serialResults = $('serialResults');
    if (loading) loading.classList.add('hidden');
    if (serialResults) serialResults.classList.add('hidden');
    if (ageResults) ageResults.classList.remove('hidden');
  }

  function setAgePanel(html) {
    ensureShell();
    var panel = $('smart-lookup-age-panel');
    if (panel) panel.innerHTML = html;
  }

  function editSearchButton() {
    return '<button type="button" class="smart-lookup-edit-link" data-smart-lookup-edit="1">Edit your search</button>';
  }

  function loadingCard(message) {
    return '<div class="info-block smart-lookup-status smart-lookup-status--loading"><h4>Working on it</h4><p>' + escapeHtml(message) + '</p></div>';
  }

  var V2_STATE_LABELS = {
    confirmed_product: 'Product identified',
    likely_product: 'Likely product',
    multiple_candidates: 'Several possible products',
    product_family: 'Product family identified',
    general_answer: 'Answer',
    insufficient_evidence: 'Not enough information yet',
  };
  var V2_FIELD_LABELS = {
    release_period: 'Release period', manufacture_date: 'Manufacture date', specs: 'Specifications',
    price: 'Original price', discontinued: 'Discontinued status', other: 'Detail',
  };

  function safeHttpsUrl(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url) ? url : '';
  }

  function renderV2(data) {
    var heading = data.kind === 'card' && data.card ? data.card.heading
      : data.kind === 'limit' ? 'Daily research limit reached'
        : data.kind === 'decoded' ? 'Serial number decoded'
          : (V2_STATE_LABELS[data.result_state] || 'Smart Lookup result');
    var id = data.identification || {};
    var idRows = [['Brand', id.brand], ['Product', id.product_name], ['Type', id.product_type], ['Model', id.model], ['Serial', id.serial]]
      .filter(function (row) { return row[1]; })
      .map(function (row) {
        return '<div class="result-row"><span class="result-label">' + escapeHtml(row[0]) + '</span><span class="result-value">' + escapeHtml(row[1]) + '</span></div>';
      }).join('');
    var facts = (Array.isArray(data.facts) ? data.facts : []).map(function (fact) {
      var link = safeHttpsUrl(fact.source_url);
      var badge = fact.status === 'verified' ? (link ? '<a href="' + escapeHtml(link) + '" target="_blank" rel="noopener nofollow">Verified · source</a>' : 'Verified')
        : fact.status === 'unknown' ? 'Unknown' : 'Estimated';
      return '<div class="result-row"><span class="result-label">' + escapeHtml(V2_FIELD_LABELS[fact.field] || 'Detail') +
        '</span><span class="result-value">' + escapeHtml(fact.value) + ' <small class="smart-v2-status">(' + badge + ')</small></span></div>';
    }).join('');
    var sources = (Array.isArray(data.sources) ? data.sources : []).slice(0, 5).map(function (source) {
      var link = safeHttpsUrl(source.url);
      return link ? '<li><a href="' + escapeHtml(link) + '" target="_blank" rel="noopener nofollow">' + escapeHtml(source.title || link) + '</a></li>' : '';
    }).join('');
    var contact = data.limit && data.limit.contactUrl
      ? '<a class="smart-lookup-decoder-cta" href="' + escapeHtml(data.limit.contactUrl) + '">Contact us for more searches</a> '
      : '';
    var decoder = data.kind === 'limit' || data.kind === 'decoded'
      ? '<a class="smart-lookup-edit-link" href="/index.html#decoder-tool">Open Serial Number Decoder</a> '
      : '';
    var retry = data.kind === 'research' && data.error ? '<button type="button" class="decode-btn" data-smart-lookup-retry="age">Retry</button> ' : '';
    return '<div class="info-block smart-lookup-status smart-lookup-v2" data-smart-v2-kind="' + escapeHtml(data.kind || '') + '">' +
      '<h4>' + escapeHtml(heading) + '</h4>' +
      (data.answer ? '<p class="smart-v2-answer">' + escapeHtml(data.answer) + '</p>' : '') +
      (idRows ? '<div class="smart-result-specs" aria-label="Product identification">' + idRows + '</div>' : '') +
      (facts ? '<div class="smart-result-specs" aria-label="What we found">' + facts + '</div>' : '') +
      (data.uncertainty ? '<p class="smart-lookup-precision-note">' + escapeHtml(data.uncertainty) + '</p>' : '') +
      (data.next_step ? '<p class="smart-lookup-try-next"><strong>Next step:</strong> ' + escapeHtml(data.next_step) + '</p>' : '') +
      (sources ? '<details class="determination-details smart-lookup-sources"><summary>Web sources checked</summary><ul>' + sources + '</ul></details>' : '') +
      (data.cached ? '<p class="smart-lookup-source-note">Previously researched result.</p>' : '') +
      '<div class="smart-lookup-status-actions">' + contact + decoder + retry + editSearchButton() + '</div>' +
      '</div>';
  }

  function noResultCard(copy, retryTarget) {
    var safeCopy = copy || AGE_OUTCOME_COPY['unavailable-generic'];
    var retryPart = retryTarget
      ? '<button type="button" class="decode-btn" data-smart-lookup-retry="' + retryTarget + '">Retry</button> '
      : '';
    return '<div class="info-block smart-lookup-status smart-lookup-status--noresult">' +
      '<h4>' + escapeHtml(safeCopy.heading) + '</h4>' +
      '<p>' + escapeHtml(safeCopy.body) + '</p>' +
      '<p class="smart-lookup-try-next"><strong>Try this next:</strong> ' + escapeHtml(safeCopy.tryNext) + '</p>' +
      '<div class="smart-lookup-status-actions">' + retryPart + editSearchButton() + '</div>' +
      '</div>';
  }

  function formatRange(range, fallback) {
    if (range && range.start && range.end) return range.start === range.end ? String(range.start) : range.start + '-' + range.end;
    return fallback || 'Not established';
  }

  function hasUsableAgeInfo(data) {
    if (!data) return false;
    if (data.serialDetected && data.serialDetected.action === 'use-decoder') return true;
    if (Array.isArray(data.manufactureYearCandidates) && data.manufactureYearCandidates.length) return true;
    if (data.historicalContext || data.inventionSummary) return true;
    var context = data.yearContext;
    if (context && context.type !== 'unknown') {
      if (context.value) return true;
      if (context.startYear && context.endYear) return true;
    }
    if (data.introductionYear) return true;
    if (data.individualManufactureYear) return true;
    var range = data.productionRange;
    if (range && (range.start || range.end)) return true;
    return false;
  }

  function classifyAgeOutcome(data) {
    if (!data) return 'network-error';
    if (data.resultType === 'identifier-clarification') return 'identifier-clarification';
    var code = data.errorCode || null;
    // Estimate-first: a payload that already carries a defensible age estimate
    // (including a deterministic reserve substituted after a timeout) must be
    // treated as a successful result card. Timeout/error codes stay on the
    // payload for telemetry, but they must not erase useful product timing.
    if (hasUsableAgeInfo(data)) return 'success';
    // Our per-IP limiter, a provider (Gemini) 429, and a limiter-store outage
    // all mean "research is temporarily at capacity" to the visitor.
    if (code === 'RATE_LIMIT' || code === 'PROVIDER_RATE_LIMIT' || code === 'RATE_LIMIT_STORE_UNAVAILABLE') return 'rate-limited';
    if (code === 'PROVIDER_TIMEOUT' || code === 'TOTAL_DEADLINE') return 'timeout';
    if (code === 'INTRODUCTION_AFTER_RANGE' || code === 'REVERSED_RANGE') return 'conflict';
    if (code && MALFORMED_AGE_ERROR_CODES[code]) return 'malformed';
    if (data.querySpecificity === 'unusable') return 'unusable-query';
    if (data.productFamily && data.yearContext && data.yearContext.type === 'unknown') return 'product-year-unverified';
    if (data.productFamily && data.exactModel) return 'exact-model-insufficient';
    if (data.productFamily) return 'product-family-recognized';
    if (!code && data.querySpecificity === 'brand-category') return 'brand-category-recognized';
    if (code === 'INSUFFICIENT_QUERY_DETAIL') return 'missing-input';
    if (!code) {
      // No errorCode at all means the request succeeded but simply had
      // nothing useful to report. Brand presence is the primary signal here
      // -- a recognized brand (with or without a model) must never be
      // reported as "brand needed" or "serial-only".
      var hasBrand = Boolean(data.brand) && data.brand !== 'Unknown';
      if (hasBrand && data.model) return 'model-only-insufficient';
      if (hasBrand) return 'missing-input';
      if (data.category) return 'brand-missing';
      return 'serial-only-no-brand';
    }
    return 'unavailable-generic';
  }

  // A lookup that ended "needs detail" and is followed, shortly after, by a
  // different query is the user acting on that guidance. Only a boolean is sent
  // to analytics; the previous query text never leaves memory.
  var REFINEMENT_WINDOW_MS = 10 * 60 * 1000;

  function beginAnalyticsAttempt(query) {
    var analytics = window.DecodeMyItemAnalytics;
    if (!analytics || typeof analytics.beginSmartAttempt !== 'function') return null;
    var last = state.lastNeedsDetail;
    var refinement = Boolean(last && query && last.query !== query && Date.now() - last.at < REFINEMENT_WINDOW_MS);
    return refinement
      ? analytics.beginSmartAttempt({ refinement_of_needs_detail: true })
      : analytics.beginSmartAttempt();
  }

  function rememberNeedsDetail(query, outcome) {
    state.lastNeedsDetail = outcome && outcome.resultStatus === 'needs-detail'
      ? { query: normalize(query).toLowerCase(), at: Date.now() }
      : null;
  }

  function hasReplacementResult(data) {
    if (!data) return false;
    if (typeof data.replacementResultAvailable === 'boolean') return data.replacementResultAvailable;
    if (typeof data.replacement_result_available === 'boolean') return data.replacement_result_available;
    if (data.replacement && typeof data.replacement.available === 'boolean') return data.replacement.available;
    return Array.isArray(data.replacementCandidates) && data.replacementCandidates.length > 0;
  }

  function smartIdentityLevel(data) {
    var declared = String((data && (data.identityLevel || data.identity_level)) || '').toLowerCase();
    if (/^(?:exact-model|model-line|product-family|brand-category|weak-description)$/.test(declared)) return declared;
    if (data && (data.exactModel || data.canonicalModel)) return 'exact-model';
    if (data && (data.series || data.recognizedSeries || data.seriesLine)) return 'model-line';
    if (data && (data.productFamily || data.recognizedFamily)) return 'product-family';
    if (data && data.brand && (data.category || data.itemCategory)) return 'brand-category';
    return 'weak-description';
  }

  function smartEvidenceType(data) {
    var source = String((data && (data.evidenceSource || data.source)) || '').toLowerCase();
    if (source === 'local-db') return 'local-db';
    if (isGroundedProviderResult(data)) return 'grounded';
    if (source === 'user-verified' || source === 'decoder-verified') return 'verified';
    if (source === 'heuristic' || source === 'static' || /^deterministic-/.test(String((data && data.fallbackKind) || ''))) return 'deterministic';
    if (data && data.providerAttempted) return 'provider';
    return 'unknown';
  }

  // ---- Outcome classification -------------------------------------------
  // MIRRORS lib/smart-lookup/outcome.js (the server uses it for logs and Redis
  // counters). This file is a classic script and cannot import it, so
  // tests/analytics/smart-lookup-outcome-parity.test.mjs fails if the two drift.
  var YEAR_SIGNAL_VALUES = { 'exact-unit': 1, candidates: 1, range: 1, 'open-ended': 1, year: 1, none: 1 };
  var RATE_LIMIT_REASONS = {
    RATE_LIMIT: 'rate-limited',
    PROVIDER_RATE_LIMIT: 'provider-rate-limited',
    RATE_LIMIT_STORE_UNAVAILABLE: 'rate-limit-store-unavailable',
  };
  var CAPACITY_CODES = { GLOBAL_BUDGET_EXHAUSTED: 1, BUDGET_STORE_UNAVAILABLE: 1, AI_QUOTA_EXCEEDED: 1 };
  var NEEDS_DETAIL_REASONS = {
    'brand-category-recognized': 'brand-category-recognized',
    'product-family-recognized': 'product-recognized-undated',
    'product-year-unverified': 'product-recognized-undated',
    'exact-model-insufficient': 'exact-model-undated',
    'model-only-insufficient': 'model-recognized-undated',
    'missing-input': 'brand-recognized',
    'brand-missing': 'category-recognized',
    'serial-only-no-brand': 'product-identified-no-year',
  };

  function yearSignalOf(data) {
    if (!data) return 'none';
    if (YEAR_SIGNAL_VALUES[data.yearSignal] === 1) return data.yearSignal;
    if (data.individualManufactureYear) return 'exact-unit';
    if (Array.isArray(data.manufactureYearCandidates) && data.manufactureYearCandidates.length) return 'candidates';
    var context = data.yearContext && data.yearContext.type !== 'unknown' ? data.yearContext : null;
    var range = data.productionRange;
    if ((range && range.start && range.end) || (context && context.startYear && context.endYear)) return 'range';
    var estimated = data.estimatedRange;
    var hasYear = Boolean((context && context.value) || data.introductionYear || data.familyIntroductionYear
      || data.lineIntroductionYear || data.categoryEntryYear || (range && (range.start || range.end)));
    if (!hasYear) return 'none';
    return estimated && estimated.start && !estimated.end && data.estimateBasis !== 'model-introduction'
      ? 'open-ended'
      : 'year';
  }

  function isRecognizedResult(data) {
    var brand = Boolean(data.brand) && data.brand !== 'Unknown';
    return Boolean(brand || data.recognizedBrand || data.category || data.itemCategory || data.recognizedCategory
      || data.productFamily || data.recognizedFamily || data.exactModel || data.likelyProduct || data.displayName);
  }

  function classifySmartOutcome(data, bucket) {
    var resolvedBucket = bucket || classifyAgeOutcome(data);
    var signal = yearSignalOf(data);
    var routeMode = (data && data.routeMode) || null;
    var code = (data && data.errorCode) || null;
    function out(status, reason) {
      return { resultStatus: status, outcomeReason: reason, yearSignal: signal, routeMode: routeMode };
    }
    if ((data && data.evidenceConflict) || resolvedBucket === 'conflict') return out('conflict', 'evidence-conflict');
    if (resolvedBucket === 'success') {
      if (signal === 'none') {
        if (data.serialDetected && data.serialDetected.action === 'use-decoder') return out('resolved', 'serial-handoff');
        return out('needs-detail', routeMode === 'general_guidance' ? 'general-guidance' : 'history-only');
      }
      if (/^deterministic-/.test(String(data.fallbackKind || ''))) return out('partial', 'deterministic-fallback');
      if (data.precisionLevel === 'family-range' || data.precisionLevel === 'broad-range' || data.precisionLevel === 'general-guidance') {
        return out('partial', data.precisionLevel);
      }
      return out('resolved', 'dated-result');
    }
    // Technical failures are errors, never no-result -- including 429s and
    // limiter outages, and including a recognized product with a reserve card.
    if (resolvedBucket === 'network-error') return out('error', 'network-error');
    if (resolvedBucket === 'timeout') return out('error', 'provider-timeout');
    if (resolvedBucket === 'rate-limited') return out('error', RATE_LIMIT_REASONS[code] || 'rate-limited');
    if (resolvedBucket === 'malformed') {
      return out('error', code === 'UNRELATED_BRAND' || code === 'UNRELATED_MODEL' ? 'identity-rejected' : 'provider-malformed');
    }
    if (resolvedBucket === 'identifier-clarification') return out('needs-detail', 'identifier-clarification');
    if (resolvedBucket === 'unusable-query') return out('no-result', 'unusable-query');
    if (code && code !== 'INSUFFICIENT_QUERY_DETAIL') {
      if (CAPACITY_CODES[code] === 1) return out('error', 'capacity');
      return out('error', code === 'INTERNAL_ERROR' ? 'internal-error' : 'provider-unavailable');
    }
    if (data.yearEvidenceWithheld) return out('needs-detail', 'low-confidence-estimate');
    if (isRecognizedResult(data)) {
      return out('needs-detail', routeMode === 'general_guidance'
        ? 'general-guidance'
        : (NEEDS_DETAIL_REASONS[resolvedBucket] || 'recognized-undated'));
    }
    return out('no-result', code === 'INSUFFICIENT_QUERY_DETAIL' || resolvedBucket === 'missing-input'
      ? 'insufficient-input'
      : 'nothing-recognized');
  }

  function smartResultStatus(data, bucket) {
    return classifySmartOutcome(data, bucket).resultStatus;
  }

  // V2 results use the same smart_lookup_complete event; route_mode 'v2' tells them apart.
  var V2_ANALYTICS_STATUS = {
    confirmed_product: 'resolved', likely_product: 'resolved', product_family: 'resolved', general_answer: 'resolved',
    multiple_candidates: 'partial', insufficient_evidence: 'needs-detail',
  };

  function completeV2AnalyticsAttempt(attempt, data) {
    var analytics = window.DecodeMyItemAnalytics;
    if (!analytics || typeof analytics.completeSmartAttempt !== 'function') return false;
    var id = data.identification || {};
    var facts = Array.isArray(data.facts) ? data.facts : [];
    var dated = facts.some(function (fact) { return fact.field === 'manufacture_date' || fact.field === 'release_period'; });
    var status = data.kind === 'card' ? 'no-result'
      : data.kind === 'limit' || data.error ? 'error'
        : (V2_ANALYTICS_STATUS[data.result_state] || 'needs-detail');
    var reason = data.kind === 'limit' ? 'v2-limit-' + ((data.limit && data.limit.reason) || 'unknown')
      : data.kind === 'card' ? 'v2-card-' + ((data.card && data.card.kind) || 'unknown')
        : 'v2-' + (data.kind || 'research') + '-' + (data.result_state || 'unknown');
    return analytics.completeSmartAttempt(attempt, {
      result_status: status,
      outcome_reason: reason,
      year_signal: dated ? 'year' : 'none',
      route_mode: 'v2',
      identity_level: id.model ? 'exact-model' : (id.product_type || id.product_name ? 'product-family' : (id.brand ? 'brand-category' : 'weak-description')),
      brand: id.brand || 'unknown',
      category: id.product_type || 'unknown',
      evidence_type: data.cached ? 'cache' : (data.provider || 'none'),
      local_evidence_hit: false,
      grounded_result: Array.isArray(data.sources) && data.sources.length > 0,
      deterministic_fallback_used: data.kind === 'decoded',
      provider_attempted: data.kind === 'research' && !data.cached,
      age_result_available: dated,
      replacement_result_available: false,
      clarification_recommended: data.result_state === 'insufficient_evidence',
      conflict_detected: false,
      timeout_with_useful_fallback: false,
      input_shape: data.input_shape || 'unknown',
      search_hits: typeof data.search_hits === 'number' ? data.search_hits : undefined,
    });
  }

  function completeAnalyticsAttempt(attempt, data, bucket) {
    var analytics = window.DecodeMyItemAnalytics;
    if (!analytics || typeof analytics.completeSmartAttempt !== 'function') return false;
    var ageAvailable = hasUsableAgeInfo(data);
    var errorCode = String((data && data.errorCode) || '');
    var outcome = classifySmartOutcome(data, bucket);
    var resultStatus = outcome.resultStatus;
    var deterministicFallback = Boolean(data && (data.deterministicFallbackUsed || data.deterministic_fallback_used))
      || /^deterministic-/.test(String((data && data.fallbackKind) || ''));
    var timeoutFallback = Boolean(data && (data.timeoutWithUsefulFallback || data.timeout_with_useful_fallback))
      || (ageAvailable && (errorCode === 'PROVIDER_TIMEOUT' || errorCode === 'TOTAL_DEADLINE'));
    return analytics.completeSmartAttempt(attempt, {
      result_status: resultStatus,
      outcome_reason: outcome.outcomeReason,
      year_signal: outcome.yearSignal,
      route_mode: outcome.routeMode || 'none',
      identity_level: smartIdentityLevel(data),
      brand: (data && (data.recognizedBrand || data.brand)) || 'unknown',
      category: (data && (data.category || data.itemCategory)) || 'unknown',
      evidence_type: smartEvidenceType(data),
      local_evidence_hit: Boolean(data && (data.localEvidenceHit || data.local_evidence_hit || data.source === 'local-db' || data.evidenceSource === 'local-db')),
      grounded_result: Boolean(data && (data.groundedResult || data.grounded_result)) || isGroundedProviderResult(data),
      deterministic_fallback_used: deterministicFallback,
      provider_attempted: Boolean(data && data.providerAttempted),
      age_result_available: ageAvailable,
      replacement_result_available: hasReplacementResult(data),
      clarification_recommended: Boolean(data && (data.clarificationRecommended || data.clarification_recommended || data.refinementSuggestion || (Array.isArray(data.recommendedIdentifiers) && data.recommendedIdentifiers.length))),
      conflict_detected: Boolean(data && (data.evidenceConflict || data.conflictDetected || data.conflict_detected)) || resultStatus === 'conflict',
      timeout_with_useful_fallback: timeoutFallback,
    });
  }

  function copyForAgeOutcome(bucket, data) {
    var base = AGE_OUTCOME_COPY[bucket] || AGE_OUTCOME_COPY['unavailable-generic'];
    if (bucket === 'product-family-recognized') {
      var brandPart = data && data.brand && data.brand !== 'Unknown' ? data.brand + ' ' : '';
      var familyPart = (data && data.productFamily) || 'Product family';
      if (!/\bseries$/i.test(familyPart)) familyPart += ' Series';
      return {
        heading: brandPart + familyPart + ' recognized',
        body: (data && data.notes) || base.body,
        tryNext: (data && data.refinementSuggestion) || base.tryNext,
      };
    }
    if (bucket === 'exact-model-insufficient') {
      return {
        heading: ((data && data.brand && data.brand !== 'Unknown' ? data.brand + ' ' : '') + ((data && data.exactModel) || 'Exact model')) + ' recognized',
        body: (data && data.notes) || base.body,
        tryNext: (data && data.refinementSuggestion) || base.tryNext,
      };
    }
    if (bucket === 'product-year-unverified') {
      return {
        heading: base.heading,
        body: (data && data.notes) || base.body,
        tryNext: (data && data.refinementSuggestion) || base.tryNext,
      };
    }
    if (bucket === 'unavailable-generic' && data && data.notes) {
      return { heading: base.heading, body: data.notes, tryNext: base.tryNext };
    }
    if (bucket === 'unusable-query') {
      return { heading: base.heading, body: (data && data.notes) || base.body, tryNext: base.tryNext };
    }
    if (bucket === 'brand-category-recognized') {
      return {
        heading: base.heading,
        body: (data && data.notes) || base.body,
        tryNext: (data && data.refinementSuggestion) || base.tryNext,
      };
    }
    if (bucket === 'rate-limited' && data && data.notes) {
      return { heading: base.heading, body: data.notes, tryNext: base.tryNext };
    }
    return base;
  }

  function getYearContext(data) {
    if (data && data.yearContext && data.yearContext.type !== 'unknown') return data.yearContext;
    if (data && data.individualManufactureYear) {
      return { value: data.individualManufactureYear, type: 'manufacture-year', label: 'Manufacture year', isExactUnitDate: true };
    }
    if (data && data.introductionYear) {
      return { value: data.introductionYear, type: 'market-introduction', label: 'Model introduced', isExactUnitDate: false };
    }
    if (data && data.productionRange && (data.productionRange.start || data.productionRange.end)) {
      return { startYear: data.productionRange.start, endYear: data.productionRange.end, type: 'production-range', label: 'Production range', isExactUnitDate: false };
    }
    return null;
  }

  function formatYearContext(context) {
    if (!context) return 'Not established';
    if (context.value) return String(context.value);
    if (context.startYear && context.endYear) {
      return context.startYear === context.endYear ? String(context.startYear) : context.startYear + '–' + context.endYear;
    }
    return 'Not established';
  }

  function primaryProductionRange(data) {
    var range = data && data.productionRange;
    var startYear = range && range.start;
    var endYear = range && range.end;
    var validRange = typeof startYear === 'number'
      && typeof endYear === 'number'
      && isFinite(startYear)
      && isFinite(endYear)
      && Math.floor(startYear) === startYear
      && Math.floor(endYear) === endYear
      && startYear > 0
      && endYear >= startYear;
    if (!validRange || endYear - startYear + 1 < 4) return null;
    return startYear + '–' + endYear;
  }

  function resultHeading(data) {
    var brand = data && data.evidenceConflict && data.recognizedBrand
      ? data.recognizedBrand
      : (data && data.brand && data.brand !== 'Unknown' ? data.brand : '');
    if (data && data.exactModel) return [brand, data.exactModel].filter(Boolean).join(' ');
    if (data && data.displayName) return data.displayName;
    if (data && data.productFamily) {
      if (brand === 'LG' && /^OLED\b/i.test(data.seriesLine || '')) return brand + ' ' + data.productFamily + ' OLED TV';
      return [brand, data.productFamily, data.category === 'television' ? 'TV' : ''].filter(Boolean).join(' ');
    }
    if (data && data.contextLevel === 'brand-category') {
      return [brand, data.category || data.itemCategory].filter(Boolean).join(' ') || 'Brand/category history';
    }
    if (data && data.contextLevel === 'category-history') {
      return ((data.category || data.itemCategory || 'Product category') + ' history').replace(/^\w/, function (letter) { return letter.toUpperCase(); });
    }
    return [brand, data && data.model].filter(Boolean).join(' ') || 'Smart Lookup result';
  }

  function providerName(value) {
    var source = String(value || '').toLowerCase();
    if (source === 'xai' || source === 'xai-ungrounded' || source === 'xai-web') return 'xAI Grok';
    if (source === 'groq' || source === 'groq-ungrounded') return 'Groq';
    if (source === 'gemini' || source === 'gemini-ungrounded') return 'Gemini';
    return '';
  }

  function estimateBasisLabel(value) {
    var labels = {
      'verified-model-generation': 'Verified exact-model generation',
      'verified-lineup-generation': 'Verified official-lineup generation',
      'serial-decode': 'Serial-number decode',
      'manufacturing-label': 'Manufacturing label',
    };
    return labels[value] || String(value || '').replace(/-/g, ' ').replace(/^\w/, function (letter) { return letter.toUpperCase(); });
  }

  function isGroundedProviderResult(data) {
    var evidence = data ? String(data.evidenceSource || '').toLowerCase() : '';
    return Boolean(data)
      && (evidence === 'gemini-grounded' || evidence === 'openai-web' || evidence === 'xai-web' || evidence === 'serper-extracted')
      && Array.isArray(data.sources)
      && data.sources.length > 0;
  }

  function isUngroundedProviderResult(data) {
    if (isGroundedProviderResult(data)) return false;
    var source = String((data && (data.evidenceSource || data.source || data.originSource)) || '').toLowerCase();
    // A grounded/web label without retrieved sources degrades to the honest
    // ungrounded wording rather than claiming live research.
    return source === 'gemini-ungrounded'
      || source === 'groq-ungrounded'
      || source === 'xai-ungrounded'
      || source === 'gemini-grounded'
      || source === 'openai-ungrounded'
      || source === 'openai-web'
      || source === 'xai-web'
      || source === 'gemini'
      || source === 'groq'
      || source === 'xai'
      || source === 'openai';
  }

  function retrievedDateLabel(data) {
    if (!data || !data.retrievedAt) return '';
    var parsed = new Date(data.retrievedAt);
    if (isNaN(parsed.getTime())) return '';
    return parsed.toISOString().slice(0, 10);
  }

  function isGroundedTimeoutFallbackResult(data) {
    // groundedFallback is reserved exclusively for a real AI
    // recovery of a timed-out grounded attempt (fallbackKind
    // 'ungrounded-provider') -- never for a deterministic, non-AI result.
    return Boolean(data) && data.groundedFallback === true && !isGroundedProviderResult(data);
  }

  // A DIFFERENT kind of degradation than isGroundedTimeoutFallbackResult:
  // no AI ever ran for this result -- a recognized
  // model-line/family/brand-category query's own registry/deterministic
  // data was substituted after a provider attempt failed or timed out. This
  // must never be worded as "AI-assisted" or "research completed".
  var DETERMINISTIC_DEGRADED_WORDING = {
    'deterministic-model-line': 'Live research did not finish in time, so this result uses the broader product-generation information available for this model line rather than a source-verified exact-model lookup.',
    'deterministic-family': 'Live research did not finish in time, so this result uses the broader product-generation information available for this product family rather than a source-verified exact-model lookup.',
    'deterministic-brand-category': 'Live research did not finish in time, so this result uses broader brand and category information rather than a source-verified lookup.',
    'deterministic-broad': 'Live research did not finish in time, so this result uses broader deterministic product information rather than a source-verified lookup.',
    // Exact-model reserve: identity is confirmed deterministically, but no
    // production-range evidence exists and research did not finish. This must
    // never read as an age estimate -- no year is claimed in this result.
    'deterministic-exact-model': 'We recognized this exact model number, but live research did not finish in time and no verified production range is on file for it. No manufacture year is estimated here; enter the serial number for a unit-specific date.',
  };

  function isDeterministicDegradedResult(data) {
    return Boolean(data) && Object.prototype.hasOwnProperty.call(DETERMINISTIC_DEGRADED_WORDING, data.fallbackKind);
  }

  function sourceQualifier(data) {
    if (!data) return '';
    if (data.evidenceSource === 'serper-extracted' && isGroundedProviderResult(data)) {
      return 'Identity checked against web sources retrieved by Smart Lookup; review the cited sources below.';
    }
    if (isGroundedProviderResult(data)) {
      var retrievedOn = retrievedDateLabel(data);
      // Provider-neutral wording: this path now serves OpenAI web search as
      // well as Gemini grounding, so naming one search engine would be wrong
      // for most results.
      return 'AI research grounded in live web search results'
        + (retrievedOn ? ' retrieved ' + retrievedOn : '')
        + '; review the cited web sources below.';
    }
    if (isDeterministicDegradedResult(data)) {
      return DETERMINISTIC_DEGRADED_WORDING[data.fallbackKind];
    }
    if (isGroundedTimeoutFallbackResult(data)) {
      return 'AI-assisted model research completed, but live web verification timed out. Review this as an estimate rather than a source-verified finding.';
    }
    if (isUngroundedProviderResult(data)) {
      var provider = providerName(data.evidenceSource || data.source || data.originSource);
      var prefix = provider ? provider + ' AI-assisted analysis' : 'AI-assisted analysis';
      return prefix + ' based on the information entered; no live manufacturer source was verified.';
    }
    if (data.source === 'cache' || data.cacheStatus === 'hit') {
      return 'Previously cached Smart Lookup result; review the details below before relying on it.';
    }
    if (data.source === 'decoder-verified' || data.evidenceSource === 'user-verified') {
      return 'Verified Decode My Item model evidence from a prior successful serial-number decode.';
    }
    if (data.source === 'static' || data.evidenceSource === 'heuristic') {
      return 'Deterministic Decode My Item model-family logic.';
    }
    if (data.source === 'local-db' || data.evidenceSource === 'local-db') {
      return 'Local Decode My Item model evidence.';
    }
    return '';
  }

  function evidenceHeading(data) {
    if (isGroundedProviderResult(data)) return 'Findings from current web sources';
    if (isUngroundedProviderResult(data)) return 'Analysis basis';
    if (data && (data.source === 'cache' || data.cacheStatus === 'hit')) return 'Information considered';
    return 'How this result was determined';
  }

  function renderGroundedSources(data) {
    if (!isGroundedProviderResult(data)) return '';
    var items = data.sources.slice(0, 5).map(function (item) {
      if (!item || !item.title) return '';
      var label = escapeHtml(item.title) + (item.domain ? ' (' + escapeHtml(item.domain) + ')' : '');
      if (item.uri && /^https:\/\//i.test(item.uri)) {
        return '<li><a href="' + escapeHtml(item.uri) + '" target="_blank" rel="noopener nofollow">' + label + '</a></li>';
      }
      return '<li>' + label + '</li>';
    }).filter(Boolean).join('');
    if (!items) return '';
    var heading = data.evidenceSource === 'serper-extracted' ? 'Web sources checked by Smart Lookup' : 'Web sources consulted';
    return '<details class="determination-details smart-lookup-sources"><summary>' + heading + '</summary><ul>' + items + '</ul></details>';
  }

  function renderLifecycleRows(data) {
    var supportLabels = {
      technical_support: 'Technical support',
      software_security_updates: 'Software/security updates',
      warranty_service: 'Warranty service',
      repair_parts_support: 'Repair-parts support',
    };
    function row(field, label) {
      if (!field || !label || !['high', 'medium'].includes(field.confidence)
        || !field.source || !/^https:\/\//i.test(field.source.uri || '')
        || !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(field.date || '')) return '';
      var detail = field.precision === 'year' ? field.date + ' (year only)'
        : (field.precision === 'month' ? field.date + ' (month only)' : field.date);
      detail += ' · ' + field.confidence.charAt(0).toUpperCase() + field.confidence.slice(1) + ' confidence';
      return '<div class="result-row"><span class="result-label">' + escapeHtml(label) +
        '</span><span class="result-value">' + escapeHtml(detail) +
        ' · <a href="' + escapeHtml(field.source.uri) + '" target="_blank" rel="noopener nofollow">' +
        escapeHtml(field.source.title || 'Source') + '</a></span></div>';
    }
    var retail = data && data.endOfRetailAvailability;
    var support = data && data.endOfManufacturerSupport;
    return row(retail, 'End of retail availability' + (retail && retail.market ? ' (' + retail.market + ')' : '')) +
      row(support, support && supportLabels[support.supportCategory]
        ? 'End of manufacturer support: ' + supportLabels[support.supportCategory] : '');
  }

  function serialDecoderHref(data) {
    var detected = data.serialDetected;
    var href = '/index.html?serial=' + encodeURIComponent(detected.token);
    var category = String(data.category || data.itemCategory || data.productType || '').toLowerCase();
    var decoderCategory = /hvac|furnace|heat pump|air conditioner/.test(category) ? 'hvac'
      : /water heater/.test(category) ? 'waterHeaters'
      : /tv|television|phone|computer|laptop|tablet/.test(category) ? 'electronics'
      : category ? 'appliances' : '';
    if (decoderCategory) href += '&cat=' + encodeURIComponent(decoderCategory);
    if (decoderCategory && data.brand && data.brand !== 'Unknown') href += '&brand=' + encodeURIComponent(data.brand.toLowerCase());
    if (category) href += '&itemType=' + encodeURIComponent(category);
    return href + '#decoder-tool';
  }

  function renderSerialDetected(data) {
    var detected = data && data.serialDetected;
    if (!detected || detected.action !== 'use-decoder' || !detected.token) return '';
    var href = serialDecoderHref(data);
    return '<div class="info-block smart-lookup-serial-notice">' +
      '<h4>Serial number detected</h4>' +
      '<p>Use the Serial Number Decoder for unit-specific manufacture-date decoding.</p>' +
      '<a class="smart-lookup-decoder-cta" href="' + escapeHtml(href) + '">Open Serial Number Decoder</a>' +
      '</div>';
  }

  function isSerialHandoffOnly(data) {
    return Boolean(data && data.serialDetected && data.serialDetected.action === 'use-decoder'
      && data.serialDetected.token && !data.likelyProduct && !data.displayName
      && !data.identifiedProduct && !data.exactModel && !data.model
      && !data.individualManufactureYear
      && !(data.manufactureDateAmbiguous && data.manufactureYearCandidates && data.manufactureYearCandidates.length));
  }

  function renderSerialHandoff(data) {
    var brand = data.brand && data.brand !== 'Unknown' ? data.brand : '';
    var category = String(data.category || data.itemCategory || data.productType || '').toLowerCase();
    var description = [brand, category].filter(Boolean).join(' ');
    return '<div class="info-block smart-lookup-status smart-lookup-serial-handoff">' +
      '<h4>Serial number detected</h4>' +
      '<p>You entered a serial number' + (description ? ' for a ' + escapeHtml(description) : '') +
        '. Serial numbers identify an individual unit and are handled by the Serial Number Decoder.</p>' +
      '<div class="smart-result-specs" aria-label="Serial number details">' +
        needsDetailRow('Brand', brand || 'Not identified') +
        needsDetailRow('Product type', category || 'Not identified') +
        needsDetailRow('Serial', data.serialDetected.token) +
      '</div>' +
      '<div class="smart-lookup-status-actions"><a class="smart-lookup-decoder-cta" href="' +
        escapeHtml(serialDecoderHref(data)) + '">Decode This Serial Number</a>' + editSearchButton() + '</div>' +
      '</div>';
  }

  function renderIdentifierClarification(data) {
    var token = data.identifierToken || '';
    var href = '/index.html?serial=' + encodeURIComponent(token) + '#decoder-tool';
    return '<div class="info-block smart-lookup-status smart-lookup-status--needsdetail">' +
      '<h4>This looks like an item identifier</h4>' +
      '<p>It may be a model number, serial number, service tag, or part number. Add the brand or product type so we can identify it safely.</p>' +
      '<p>If this is a serial number:</p><a class="smart-lookup-decoder-cta" href="' + escapeHtml(href) + '">Open Serial Number Decoder</a>' +
      '<p>If this is a model or part number, add the brand or product type. For example: GE microwave ' + escapeHtml(token) + ', Trane HVAC ' + escapeHtml(token) + ', or Samsung TV model ' + escapeHtml(token) + '.</p>' +
      editSearchButton() + '</div>';
  }

  function renderAge(data) {
    if (isSerialHandoffOnly(data)) return renderSerialHandoff(data);
    var context = getYearContext(data);
    var primaryYear = formatYearContext(context);
    var yearLabel = context && context.label ? context.label : 'Year context';
    var promotedProductionRange = primaryProductionRange(data);
    var estimatedYearForDetails = data && data.bestEstimateYear
      ? data.bestEstimateYear
      : (context && context.value ? context.value : null);
    var manufactureCandidates = Array.isArray(data && data.manufactureYearCandidates)
      ? data.manufactureYearCandidates
      : [];
    var manufactureAmbiguous = Boolean(data && data.manufactureDateAmbiguous && manufactureCandidates.length);
    if (manufactureAmbiguous) {
      primaryYear = manufactureCandidates.join(' or ');
      yearLabel = 'Ambiguous manufacture-year candidates';
    }
    var manufactureMessage = manufactureAmbiguous
      ? 'Ambiguous; model-era evidence is required to choose a candidate year'
      : (context && context.isExactUnitDate
        ? primaryYear
        : (data && data.productFamily
          ? 'Not available without serial or exact unit evidence'
          : 'Individual manufacture date requires serial number'));
    if (promotedProductionRange) {
      primaryYear = promotedProductionRange;
      yearLabel = 'PRODUCT FAMILY PRODUCTION RANGE';
    }
    var introductionEstimate = data && data.estimatedIntroductionYear;
    if (introductionEstimate) {
      primaryYear = String(data.estimatedIntroductionYear);
      yearLabel = 'Estimated introduction year of the model';
    }
    var exactModel = data && data.exactModel
      ? data.exactModel
      : (data && !data.productFamily && data.model ? data.model : 'Not provided');
    var productFamily = data && data.productFamily
      ? (data.brand === 'LG' && /^OLED\b/i.test(data.seriesLine || '') ? data.productFamily + ' OLED TV' : data.productFamily)
      : 'Not identified';
    var variants = Array.isArray(data && data.yearVariants) ? data.yearVariants : [];
    var variantsHtml = variants.length
      ? '<div class="smart-year-variants"><h4>Model-year variants</h4><ul>' + variants.map(function (item) {
          return '<li><strong>' + escapeHtml(item.name) + ':</strong> ' + escapeHtml(item.year) + ' model-year family</li>';
        }).join('') + '</ul></div>'
      : '';
    // A verified exact-alias hit resolved the entered value to a different
    // canonical model. Show both so the input never appears silently rewritten.
    var canonicalNote = '';
    if (data && data.canonicalModel && data.enteredModel
      && String(data.canonicalModel).toUpperCase() !== String(data.enteredModel).toUpperCase()) {
      canonicalNote = '<p class="smart-lookup-canonical-note">Entered model <strong>'
        + escapeHtml(data.enteredModel)
        + '</strong> is a verified label variant of canonical model <strong>'
        + escapeHtml(data.canonicalModel) + '</strong>.</p>';
    }
    // A brand/category conflict is disclosed, never silently corrected.
    var conflictNote = '';
    if (data && data.evidenceConflict) {
      var enteredBrand = data.enteredBrand || data.brand || 'the entered brand';
      var recognizedBrand = data.recognizedBrand || 'a different brand';
      conflictNote = '<div class="info-block smart-lookup-evidence-conflict"><h4>Check the '
        + (data.evidenceConflictKind === 'category' ? 'product type' : 'brand')
        + ' on the label</h4><p>'
        + escapeHtml(data.evidenceConflictKind === 'brand'
          ? 'The entered brand was ' + enteredBrand + ', but this model number matches ' + recognizedBrand + '. The entered values were preserved and were not silently changed.'
          : (data.notes || 'The entered details conflict with a verified record for this model number.'))
        + '</p></div>';
    }
    var evidence = Array.isArray(data && data.evidence) ? data.evidence.slice(0, 4) : [];
    var evidenceHtml = evidence.length
      ? '<details class="determination-details"><summary>' + escapeHtml(evidenceHeading(data)) + '</summary><ul>' + evidence.map(function (item) {
          return '<li>' + escapeHtml(item.detail || item.source || 'Evidence') + '</li>';
        }).join('') + '</ul></details>'
      : '';
    // fallbackUsed is real API metadata (which provider actually served this
    // result), not a guess -- safe to state plainly here.
    var fallbackNote = data && data.fallbackUsed
      ? '<p class="smart-lookup-fallback-note">A backup provider helped produce this result.</p>'
      : '';
    var qualifier = sourceQualifier(data);
    var qualifierHtml = qualifier
      ? '<p class="smart-lookup-source-note">' + escapeHtml(qualifier) + '</p>'
      : '';
    var serialDetectedHtml = renderSerialDetected(data);
    // Precision badge + plain-language "why is this broad" line -- shown
    // whenever the result is anything less than an exact model match.
    // Suppress the broad-guidance badge and note once research has actually
    // named a specific product: showing "Nintendo Switch 2" directly above
    // "not one specific model" contradicts the answer we just gave. The
    // badge still applies to genuinely broad results.
    // Computed here, ahead of the precision badge, because `var` hoisting
    // would otherwise leave it undefined at that point and let the
    // contradictory broad-guidance badge render anyway.
    var identifiedProduct = data && data.likelyProduct ? data.likelyProduct : '';
    var broadHistoricalTitle = !identifiedProduct && data && (data.historicalContext || data.inventionSummary)
      ? resultHeading(data)
      : '';
    var precisionLabel = data && !identifiedProduct && PRECISION_HEADINGS[data.precisionLevel];
    var precisionBadgeHtml = precisionLabel
      ? '<p class="smart-lookup-precision-badge">' + escapeHtml(precisionLabel) + '</p>'
      : '';
    var precisionNote = identifiedProduct ? "" : precisionExplanation(data);
    var precisionNoteHtml = precisionNote
      ? '<p class="smart-lookup-precision-note">' + escapeHtml(precisionNote) + '</p>'
      : '';
    // Concrete, itemized refinement guidance ("enter the code starting with
    // AN515...") takes priority over the single generic refinementSuggestion
    // sentence when the API supplied specific identifiers to ask for.
    var recommendedIdentifiers = Array.isArray(data && data.recommendedIdentifiers) ? data.recommendedIdentifiers : [];
    var refinementHtml = recommendedIdentifiers.length
      ? '<div class="smart-lookup-refinement"><p class="smart-lookup-try-next"><strong>To narrow this result:</strong></p><ul>' +
        recommendedIdentifiers.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') +
        '</ul></div>'
      : (data && data.refinementSuggestion
        ? '<p class="smart-lookup-try-next"><strong>Try this next:</strong> ' + escapeHtml(data.refinementSuggestion) + '</p>'
        : '');
    // Usefulness-first "best available result" block. Leads with WHAT the
    // product is when research identified one, so a researched identification
    // is never buried under a "complete model required" clarification.
    // identifiedProduct is computed above, ahead of the precision badge.
    var bestAvailableHtml = '';
    if ((identifiedProduct || broadHistoricalTitle) && !introductionEstimate) {
      var timingText = data.releaseDate || data.estimatedEra
        || data.generationRange
        || (data.lineIntroductionYear ? String(data.lineIntroductionYear) : '')
        || (data.familyIntroductionYear ? String(data.familyIntroductionYear) : '')
        || (data.categoryEntryYear ? String(data.categoryEntryYear) : '')
        || (data.introductionYear ? String(data.introductionYear) : '')
        || formatRange(data.productionRange, data.yearRange) || 'Not established';
      var confidenceText = data.contextConfidence || data.identityConfidence || data.confidenceLevel || '';
      var specificityText = data.contextLevel || data.querySpecificity || '';
      var contextText = data.historicalContext || data.inventionSummary || '';
      bestAvailableHtml = '<div class="info-block smart-lookup-best-result">' +
        '<h4>Best available result</h4>' +
        '<p class="smart-lookup-best-product"><strong>' + escapeHtml(identifiedProduct || broadHistoricalTitle) + '</strong></p>' +
        (data.productType ? '<p class="smart-lookup-best-type">' + escapeHtml(data.productType) + '</p>' : '') +
        '<div class="result-row"><span class="result-label">' + escapeHtml(identifiedProduct ? 'Estimated model timing' : 'Historical timing') + '</span><span class="result-value">' + escapeHtml(timingText) + '</span></div>' +
        (specificityText ? '<div class="result-row"><span class="result-label">Specificity</span><span class="result-value">' + escapeHtml(specificityText.replace(/-/g, ' ')) + '</span></div>' : '') +
        (confidenceText ? '<div class="result-row"><span class="result-label">Confidence</span><span class="result-value">' + escapeHtml(confidenceText.charAt(0).toUpperCase() + confidenceText.slice(1)) + '</span></div>' : '') +
        (contextText ? '<p><strong>Historical context:</strong> ' + escapeHtml(contextText) + '</p>' : '') +
        '<p class="smart-lookup-unit-caveat"><strong>Important:</strong> This describes ' + escapeHtml(identifiedProduct ? 'the product/model era' : 'historical context') + ', not the manufacture date of your individual unit.' +
        (data.serialNeededForExactUnitDate ? ' Enter the serial number to narrow it to your unit.' : '') +
        '</p>' +
        '</div>';
    }
    var caveats = Array.isArray(data && data.caveats) ? data.caveats.slice(0, 3) : [];
    var caveatsHtml = caveats.length
      ? '<div class="info-block smart-lookup-caveats"><h4>Things to keep in mind</h4><ul>' +
        caveats.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') + '</ul></div>'
      : '';
    // Candidates instead of a dead end when identity is genuinely ambiguous.
    var alternatives = Array.isArray(data && data.alternativeMatches) ? data.alternativeMatches.slice(0, 3) : [];
    var alternativesHtml = alternatives.length
      ? '<div class="info-block smart-lookup-alternatives"><h4>Other possible matches</h4><ul>' +
        alternatives.map(function (item) {
          return '<li><strong>' + escapeHtml(item.product) + '</strong>'
            + (item.confidence ? ' &mdash; ' + escapeHtml(item.confidence) + ' confidence' : '')
            + (item.reason ? '<br>' + escapeHtml(item.reason) : '')
            + '</li>';
        }).join('') + '</ul></div>'
      : '';
    return '<div class="smart-age-result smart-year-context-result">' +
      '<div class="smart-result-identity">' +
        '<span class="smart-result-kicker">Smart Lookup result</span>' +
        '<h3>' + escapeHtml(resultHeading(data)) + '</h3>' +
        precisionBadgeHtml +
        qualifierHtml +
      '</div>' +
      '<div class="smart-year-context-primary"><span class="smart-year-context-value">' + escapeHtml(primaryYear) + '</span><span class="smart-year-context-label">' + escapeHtml(yearLabel) + '</span></div>' +
      serialDetectedHtml +
      conflictNote +
      canonicalNote +
      precisionNoteHtml +
      fallbackNote +
      '<div class="smart-result-specs" aria-label="Result details">' +
      (introductionEstimate ? '<div class="result-row"><span class="result-label">Estimated introduction year</span><span class="result-value">' + escapeHtml(data.estimatedIntroductionYear) + '</span></div>' +
        '<div class="result-row"><span class="result-label">Estimate confidence</span><span class="result-value">' + escapeHtml(data.introductionYearConfidence.charAt(0).toUpperCase() + data.introductionYearConfidence.slice(1)) + '</span></div>' +
        (data.introductionYearReason ? '<div class="result-row"><span class="result-label">Why</span><span class="result-value">' + escapeHtml(data.introductionYearReason) + '</span></div>' : '') +
        (data.introductionYearEvidence ? '<div class="result-row"><span class="result-label">Evidence example</span><span class="result-value"><a href="' + escapeHtml(data.introductionYearEvidence.sourceUrl) + '">' + escapeHtml(data.introductionYearEvidence.description) + '</a></span></div>' : '') : '') +
      '<div class="result-row"><span class="result-label">Brand</span><span class="result-value">' + escapeHtml(data && data.brand && data.brand !== 'Unknown' ? data.brand : 'Not identified') + '</span></div>' +
      (data && data.evidenceConflict && data.recognizedBrand ? '<div class="result-row"><span class="result-label">Recognized model brand</span><span class="result-value">' + escapeHtml(data.recognizedBrand) + '</span></div>' : '') +
      (data && data.productFamily ? '<div class="result-row"><span class="result-label">Product family</span><span class="result-value">' + escapeHtml(productFamily) + '</span></div>' : '') +
      '<div class="result-row"><span class="result-label">Exact model</span><span class="result-value">' + escapeHtml(exactModel) + '</span></div>' +
      (data && (data.series || data.recognizedSeries || data.seriesLine) ? '<div class="result-row"><span class="result-label">Series</span><span class="result-value">' + escapeHtml(data.series || data.recognizedSeries || data.seriesLine) + '</span></div>' : '') +
      (data && data.screenSize ? '<div class="result-row"><span class="result-label">Screen size</span><span class="result-value">' + escapeHtml(data.screenSize) + ' inches</span></div>' : '') +
      (data && data.productionRange ? '<div class="result-row"><span class="result-label">Known production/availability</span><span class="result-value">' + escapeHtml(formatRange(data.productionRange, data.yearRange)) + '</span></div>' : '') +
      (data && !data.productionRange && data.openEndedRange && data.rangeLabel ? '<div class="result-row"><span class="result-label">Estimated availability</span><span class="result-value">' + escapeHtml(data.rangeLabel) + '</span></div>' : '') +
      (promotedProductionRange && estimatedYearForDetails ? '<div class="result-row"><span class="result-label">Estimated year</span><span class="result-value">Approximately ' + escapeHtml(estimatedYearForDetails) + '</span></div>' : (data && data.bestEstimateYear ? '<div class="result-row"><span class="result-label">Best estimate</span><span class="result-value">Approximately ' + escapeHtml(data.bestEstimateYear) + '</span></div>' : '')) +
      renderLifecycleRows(data) +
      (data && data.estimateBasis ? '<div class="result-row"><span class="result-label">Estimate basis</span><span class="result-value">' + escapeHtml(estimateBasisLabel(data.estimateBasis)) + '</span></div>' : '') +
      (data && data.identityConfidence ? '<div class="result-row"><span class="result-label">Product identification confidence</span><span class="result-value">' + escapeHtml(data.identityConfidence.charAt(0).toUpperCase() + data.identityConfidence.slice(1)) + '</span></div>' : '') +
      (data && data.timingConfidence && !introductionEstimate ? '<div class="result-row"><span class="result-label">Timing confidence</span><span class="result-value">' + escapeHtml(data.timingConfidence.charAt(0).toUpperCase() + data.timingConfidence.slice(1)) + '</span></div>' : '') +
      '<div class="result-row"><span class="result-label">Individual manufacture date</span><span class="result-value">' + escapeHtml(manufactureMessage) + '</span></div>' +
      '</div>' +
      (introductionEstimate ? '<p class="smart-lookup-unit-caveat">This estimates when the model entered the market. Your individual unit’s manufacture date may differ. Add the serial number to narrow the date.</p>' : '') +
      variantsHtml +
      bestAvailableHtml +
      (data && data.notes ? '<div class="info-block notes"><h4>What this year means</h4><p>' + escapeHtml(data.notes) + '</p></div>' : '') +
      caveatsHtml +
      alternativesHtml +
      refinementHtml +
      evidenceHtml +
      renderGroundedSources(data) +
      '</div>';
  }

  // "Needs detail": the product was recognized (or identified) but nothing here
  // can date it yet. Shown instead of "No result" so the user is told what to
  // add next. Never states a date it does not have.
  var NEEDS_DETAIL_DEFAULT_NEXT = 'Enter the model number, serial number, or additional identifying details from the product label.';

  function needsDetailRow(label, value) {
    return '<div class="result-row"><span class="result-label">' + escapeHtml(label) + '</span><span class="result-value">' + escapeHtml(value) + '</span></div>';
  }

  function renderNeedsDetail(data, copy) {
    data = data || {};
    if (isSerialHandoffOnly(data)) return renderSerialHandoff(data);
    if (data.resultType === 'identifier-clarification') return renderIdentifierClarification(data);
    var isGuidance = data.routeMode === 'general_guidance';
    var brand = data.brand && data.brand !== 'Unknown' ? data.brand : '';
    var category = String(data.productType || data.category || data.itemCategory || '').toLowerCase();
    var base = copy || AGE_OUTCOME_COPY['unavailable-generic'];
    var heading = data.likelyProduct && data.identityConfidence ? 'Product identified; date unverified'
      : (isGuidance || !base.heading ? 'General product match' : base.heading);
    var body = isGuidance && data.notes ? data.notes : (base.body || data.notes || '');
    var identifiers = Array.isArray(data.recommendedIdentifiers) ? data.recommendedIdentifiers.slice(0, 4) : [];
    var nextHtml = identifiers.length
      ? '<p class="smart-lookup-try-next"><strong>To narrow it down:</strong></p><ul>' +
        identifiers.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') + '</ul>'
      : '<p class="smart-lookup-try-next"><strong>To narrow it down:</strong> ' + escapeHtml(isGuidance ? NEEDS_DETAIL_DEFAULT_NEXT : (data.refinementSuggestion || base.tryNext || NEEDS_DETAIL_DEFAULT_NEXT)) + '</p>';
    var identified = !isGuidance && data.likelyProduct
      ? '<p class="smart-lookup-best-product"><strong>Identified as:</strong> ' + escapeHtml(data.likelyProduct) + '</p>'
      : '';
    var context = data.summary || data.historicalContext || '';
    var contextHtml = context
      ? '<p class="smart-lookup-general-context"><strong>' + (isGuidance ? 'General context:' : 'What we found:') + '</strong> ' + escapeHtml(context) + '</p>'
      : '';
    var qualifier = data.providerAttempted ? sourceQualifier(data) : '';
    var canRetry = Boolean(data.providerAttempted) && !isGuidance;
    var retryPart = canRetry
      ? '<button type="button" class="decode-btn" data-smart-lookup-retry="age">Research again</button> '
      : '';
    return '<div class="info-block smart-lookup-status smart-lookup-status--needsdetail">' +
      '<span class="smart-result-kicker">Smart Lookup</span>' +
      '<h4>' + escapeHtml(heading) + '</h4>' +
      '<p>' + escapeHtml(body) + '</p>' +
      identified +
      '<div class="smart-result-specs" aria-label="What we know">' +
        needsDetailRow('Manufacturer', brand || 'Not identified') +
        needsDetailRow('Product type', category || 'Not identified') +
        needsDetailRow('Exact model', data.exactModel || 'Not identified') +
        (data.model && !data.exactModel ? needsDetailRow('Model / part number', data.model) : '') +
        (data.originalIdentifier ? needsDetailRow('Supplied identifier', data.originalIdentifier) : '') +
        (data.identifierType ? needsDetailRow('Likely identifier type', data.identifierType) : '') +
        (data.identityConfidence ? needsDetailRow('Product identification confidence', data.identityConfidence) : '') +
        needsDetailRow('Estimate confidence', data.introductionYearConfidence && data.introductionYearConfidence !== 'unknown' ? data.introductionYearConfidence : 'Unverified') +
        needsDetailRow('Manufacture date', 'Needs more detail') +
      '</div>' +
      (data.identifierMatchExplanation ? '<p>' + escapeHtml(data.identifierMatchExplanation) + '</p>' : '') +
      contextHtml +
      (qualifier ? '<p class="smart-lookup-source-note">' + escapeHtml(qualifier) + '</p>' : '') +
      nextHtml +
      renderGroundedSources(data) +
      '<p class="smart-lookup-label-guide"><a href="/serial-number-location-guide">Where to find the model and serial number</a></p>' +
      '<div class="smart-lookup-status-actions">' + retryPart + editSearchButton() + '</div>' +
      '</div>';
  }

  function currentAgeStageMessage() {
    var idx = state.age.stageIndex || 0;
    var stage = AGE_LOADING_STAGES[Math.min(idx, AGE_LOADING_STAGES.length - 1)];
    return stage.message;
  }

  function clearAgeStageTimers() {
    (state.ageStageTimers || []).forEach(function (id) { clearTimeout(id); });
    state.ageStageTimers = [];
  }

  function scheduleAgeStages(sequence, query) {
    clearAgeStageTimers();
    var timers = [];
    var stageIndex;
    for (stageIndex = 1; stageIndex < AGE_LOADING_STAGES.length; stageIndex += 1) {
      (function (index) {
        var id = setTimeout(function () {
          if (sequence !== state.sequence || state.age.status !== 'loading') return;
          state.age.stageIndex = index;
          render(query);
        }, AGE_LOADING_STAGES[index].atMs);
        timers.push(id);
      }(stageIndex));
    }
    state.ageStageTimers = timers;
  }

  function render(query) {
    ensureShell();
    updateSearchSummary(query);
    if (state.age.status === 'loading') setAgePanel(loadingCard(currentAgeStageMessage()));
    if (state.age.status === 'success') {
      setAgePanel(renderAge(state.age.data));
      if (window.HomePageUI) window.HomePageUI.scrollToResults('ageResults', 'smart-' + state.sequence);
    }
    if (state.age.status === 'needs-detail') {
      setAgePanel(renderNeedsDetail(state.age.data, state.age.copy));
      if (window.HomePageUI) window.HomePageUI.scrollToResults('ageResults', 'smart-' + state.sequence);
    }
    if (state.age.status === 'error') setAgePanel(noResultCard(state.age.copy, 'age'));
    if (state.age.status === 'v2') setAgePanel(renderV2(state.age.data));
    if (state.age.status === 'success' || state.age.status === 'needs-detail' || state.age.status === 'error') mountUpsell(query, state.age);
    // Excluded from the 'error' branch on purpose: a CTA to estimate depreciation would
    // be misleading when Smart Lookup could not identify the item at all.
    if (state.age.status === 'success') mountRcvAcvLinkout(query, state.age);
    mountPartsFinderCard(state.age);
  }

  function acknowledgeRenderedResult(data, rawQuery) {
    if (!data || !data.auditId) return;
    var panel = $('smart-lookup-age-panel');
    if (!panel) return;
    var displayedText = typeof panel.innerText === 'string' ? panel.innerText : panel.textContent;
    if (!String(displayedText || '').trim()) return;
    var body = JSON.stringify({
      action: 'diagnostic_audit_ack',
      auditId: data.auditId,
      displayedResultText: String(displayedText || '').slice(0, 12000),
      displayStatus: state.age.status,
      rendererVersion: 'smart-lookup-controller-v1',
      rawQuery: String(rawQuery == null ? '' : rawQuery).slice(0, 1000),
    });
    function send(attempt) {
      return fetch('/api/age-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: body,
      }).then(function (response) {
        if (response.status === 202 && attempt === 0) setTimeout(function () { send(1).catch(function () {}); }, 200);
      });
    }
    try {
      send(0).catch(function () {});
    } catch (_) { /* audit must never affect the result */ }
  }

  // Saves the exact text the visitor typed for the owner's search log.
  function logSearchQuery(rawQuery, outcome) {
    try {
      fetch('/api/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          type: 'search',
          tool: 'smart-lookup',
          query: String(rawQuery == null ? '' : rawQuery).slice(0, 300),
          outcome: outcome,
          page: window.location.pathname,
        }),
      }).catch(function () {});
    } catch (_) { /* logging must never affect the result */ }
  }

  function fetchJson(url, body, signal) {
    var key = url + '|' + JSON.stringify(body || {});
    if (inflight.has(key)) return inflight.get(key);
    var recentHit = recent.get(key);
    if (recentHit && Date.now() - recentHit.startedAt < 1000) return recentHit.promise;
    var promise = fetch(url, {
      method: 'POST',
      headers: requestHeaders(),
      body: JSON.stringify(body || {}),
      signal: signal,
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (payload) {
        if (!response.ok && response.status !== 429) throw new Error(payload.error || 'Request failed');
        return payload;
      });
    }).finally(function () {
      inflight.delete(key);
    });
    inflight.set(key, promise);
    recent.set(key, { promise: promise, startedAt: Date.now() });
    setTimeout(function () {
      var current = recent.get(key);
      if (current && current.promise === promise) recent.delete(key);
    }, 1200);
    return promise;
  }

  function run(requestedQuery, options) {
    var rawQuery = requestedQuery != null ? requestedQuery : ($('smart-lookup-input') || {}).value;
    var query = normalize(rawQuery);
    var notes = normalizeNotes(options && options.notes != null ? options.notes : lookupNotes());
    if (!query) {
      if (state.controller) state.controller.abort();
      state.sequence += 1;
      clearAgeStageTimers();
      state.fingerprint = '';
      state.age = { status: 'error', data: null, error: null, stageIndex: 0, copy: AGE_OUTCOME_COPY['missing-input'] };
      setBusy(false);
      showResults();
      render('');
      var input = $('smart-lookup-input');
      if (input) input.focus();
      return;
    }
    var nextFingerprint = fingerprint(query, notes);
    var now = Date.now();
    // The short window absorbs an accidental double submit. An explicit Retry
    // click on a visible result is deliberate, so only an in-flight lookup blocks it.
    var isRetry = Boolean(options && options.retry);
    if (state.fingerprint === nextFingerprint && (state.age.status === 'loading' || (!isRetry && now - state.lastStartedAt < 750))) return;
    state.sequence += 1;
    var sequence = state.sequence;
    state.fingerprint = nextFingerprint;
    state.lastStartedAt = now;
    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    var analyticsAttempt = beginAnalyticsAttempt(normalize(query).toLowerCase());
    clearAgeStageTimers();
    state.age = { status: 'loading', data: null, error: null, stageIndex: 0, copy: null };
    setBusy(true);
    showResults();
    render(query);
    scheduleAgeStages(sequence, query);

    fetchJson('/api/age-lookup', requestBody(query, notes, Boolean(options && options.retry)), state.controller.signal).then(function (data) {
      if (sequence !== state.sequence || state.fingerprint !== nextFingerprint) return;
      clearAgeStageTimers();
      if (data && data.v2 === true) {
        state.age = { status: 'v2', data: data, error: null, copy: null };
        render(query);
        completeV2AnalyticsAttempt(analyticsAttempt, data);
        logSearchQuery(rawQuery, data.result_state || 'answered');
        return;
      }
      var bucket = classifyAgeOutcome(data);
      var outcome = classifySmartOutcome(data, bucket);
      if (outcome.resultStatus === 'needs-detail') {
        // Recognized, but not enough detail to date: guidance, never "No result".
        state.age = { status: 'needs-detail', data: data, error: null, copy: copyForAgeOutcome(bucket, data), outcome: outcome };
      } else if (bucket === 'success') {
        state.age = { status: 'success', data: data, error: null, copy: null };
      } else {
        state.age = { status: 'error', data: null, error: null, copy: copyForAgeOutcome(bucket, data) };
      }
      rememberNeedsDetail(normalize(query).toLowerCase(), outcome);
      render(query);
      acknowledgeRenderedResult(data, rawQuery);
      completeAnalyticsAttempt(analyticsAttempt, data, bucket);
      logSearchQuery(rawQuery, bucket);
    }).catch(function (error) {
      if (sequence !== state.sequence || error.name === 'AbortError') return;
      clearAgeStageTimers();
      state.age = { status: 'error', data: null, error: null, copy: AGE_OUTCOME_COPY['network-error'] };
      render(query);
      completeAnalyticsAttempt(analyticsAttempt, null, 'network-error');
      logSearchQuery(rawQuery, 'network-error');
    }).finally(function () {
      if (sequence === state.sequence && state.fingerprint === nextFingerprint) setBusy(false);
    });
  }

  function bind() {
    var input = $('smart-lookup-input');
    var buttons = [];
    var legacyButton = $('smartLookupBtn');
    if (legacyButton) buttons.push(legacyButton);
    Array.prototype.forEach.call(document.querySelectorAll('[data-smart-lookup-submit="1"]'), function (button) { buttons.push(button); });
    buttons.forEach(function (button) {
      if (button.getAttribute('data-smart-controller-bound') === '1') return;
      button.setAttribute('data-smart-controller-bound', '1');
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopImmediatePropagation();
        run();
      }, true);
    });
    if (input && input.getAttribute('data-smart-controller-bound') !== '1') {
      input.setAttribute('data-smart-controller-bound', '1');
      input.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        run();
      }, true);
    }
    document.addEventListener('click', function (event) {
      var retry = event.target && event.target.closest ? event.target.closest('[data-smart-lookup-retry]') : null;
      if (retry) {
        event.preventDefault();
        event.stopImmediatePropagation();
        run(undefined, { retry: true });
        return;
      }
      var editButton = event.target && event.target.closest ? event.target.closest('[data-smart-lookup-edit="1"]') : null;
      if (editButton) {
        event.preventDefault();
        event.stopImmediatePropagation();
        var searchInput = $('smart-lookup-input');
        if (searchInput) {
          searchInput.focus();
          if (searchInput.select) searchInput.select();
        }
      }
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  window.SmartLookupController = { run: run };
  window.runLKQLookup = function () { run(); };
}());
