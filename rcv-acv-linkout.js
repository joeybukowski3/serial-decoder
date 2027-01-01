// Adds an "RCV / ACV Calculator" sidebar card directly under the Item Assist card in the
// Serial Decoder's right-side result column, deep-linking into /rcv-acv-calculator with a
// pre-filled item age (when one can be determined responsibly) and, occasionally, a
// matching item type.
//
// Smart Lookup's own equivalent sidebar card lives directly in
// src/browser/smart-lookup-controller.js (mountRcvAcvLinkout), next to the actual
// age-result renderer and its own Item Assist mount (#smartLookupItemAssistMount) — that
// is the code path smart-lookup.html and decoder-tool.html's embedded Smart Lookup
// actually use, confirmed via live browser QA.
//
// This file intentionally does not modify decoder logic, Smart Lookup scoring, or the
// verified Claims Pages rate dataset. It only reads already-rendered result data and
// appends a card. All matching/age/copy logic lives in lib/rcv-acv-linkout-helpers.js so
// it can be unit tested without a DOM.
import {
  hasSingleResolvedYear,
  parseCandidateYears,
  ageFromYear,
  mapDecoderCategoryToItemId,
  buildRcvAcvUrl,
  getRcvAcvSidebarCopy,
} from '/lib/rcv-acv-linkout-helpers.js';

// Same key as PREFILL_KEY in lib/parts-finder/helpers.js. Repeated here so decoder pages
// do not download the whole parts finder just to show one card.
const PARTS_PREFILL_KEY = 'dmiPartsFinder';

function buildRcvAcvSidebarCard(url, basis) {
  const card = document.createElement('div');
  card.className = 'rcv-acv-sidebar-card';
  card.innerHTML =
    '<div class="rcv-acv-sidebar-header">' +
      '<span class="rcv-acv-sidebar-icon" aria-hidden="true">🧮</span>' +
      '<h4 class="rcv-acv-sidebar-title">RCV / ACV CALCULATOR</h4>' +
    '</div>' +
    `<p class="rcv-acv-sidebar-body"></p>` +
    '<a class="rcv-acv-sidebar-cta">Estimate RCV / ACV</a>';
  card.querySelector('.rcv-acv-sidebar-body').textContent = getRcvAcvSidebarCopy(basis);
  const cta = card.querySelector('.rcv-acv-sidebar-cta');
  cta.href = url;
  return card;
}

// "Need a repair part?" card, shown under the RCV/ACV card for appliances. It shares that
// card's classes so the two look alike. The details go through sessionStorage rather than
// the link, because Google Analytics records page addresses. One brand covers several
// appliance types, so the type is left for the visitor to choose.
function buildPartsFinderCard() {
  const card = document.createElement('div');
  card.className = 'rcv-acv-sidebar-card parts-finder-card';
  card.innerHTML =
    '<div class="rcv-acv-sidebar-header">' +
      '<span class="rcv-acv-sidebar-icon" aria-hidden="true">🔧</span>' +
      '<h4 class="rcv-acv-sidebar-title">Need a repair part?</h4>' +
    '</div>' +
    '<p class="rcv-acv-sidebar-body">Answer a few questions to find possible parts for your model.</p>' +
    '<a class="rcv-acv-sidebar-cta" href="/appliance-parts-finder">Find repair parts</a>';
  const brand = document.getElementById('brand')?.value || '';
  const model = document.getElementById('modelNumber')?.value || '';
  card.querySelector('a').addEventListener('click', () => {
    try {
      sessionStorage.setItem(PARTS_PREFILL_KEY, JSON.stringify({ brand, model, source: 'serial-decoder' }));
    } catch { /* storage is unavailable, so the page opens empty */ }
  });
  return card;
}

// ─── Serial Decoder ───────────────────────────────────────────────────────────────

function getActiveDecoderCategory() {
  const activeTab = document.querySelector('.search-tab.active[data-cat]');
  return activeTab ? activeTab.getAttribute('data-cat') : '';
}

function handleDecoderResult(summaryLayerNode) {
  // #itemAssistMount is the right-column mount (see .rs-primary-row in result-shell.css)
  // that already holds the Item Assist card; the sidebar card is appended as its next
  // sibling so it reads as "directly underneath" that card, not a separate location.
  const mount = summaryLayerNode.querySelector('#itemAssistMount');
  if (!mount) return;

  mount.querySelectorAll('.rcv-acv-sidebar-card').forEach((existing) => existing.remove());

  const resultYearEl = document.getElementById('resultYear');
  const yearText = resultYearEl ? resultYearEl.textContent : '';
  if (!yearText || !yearText.trim()) return; // no-match / fallback state — card would be misleading

  let age = null;
  let basis = null;
  if (hasSingleResolvedYear(yearText)) {
    const computedAge = ageFromYear(parseCandidateYears(yearText)[0]);
    if (computedAge !== null) {
      age = computedAge;
      basis = 'deterministic';
    }
  }
  // Ambiguous / repeating-cycle / multi-year results fall through with age left null —
  // the card is still shown (still useful), just without a guessed age.

  const itemId = mapDecoderCategoryToItemId(getActiveDecoderCategory());
  const url = buildRcvAcvUrl({ age, item: itemId, source: 'serial-decoder', basis });

  mount.appendChild(buildRcvAcvSidebarCard(url, basis));
  if (getActiveDecoderCategory() === 'appliances') mount.appendChild(buildPartsFinderCard());
}

// #serialSummaryLayer is a persistent node that the decoder repopulates via innerHTML on
// every decode/refinement (it is not removed and re-added), so this observes that node's
// own subtree directly rather than waiting for the node itself to appear. The
// disconnect/reconnect pair around handleDecoderResult prevents the card we append from
// re-triggering this same observer.
function initDecoderObserver() {
  const layer = document.getElementById('serialSummaryLayer');
  if (!layer) return;
  try {
    let debounceTimer = null;
    const observer = new MutationObserver(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        observer.disconnect();
        handleDecoderResult(layer);
        observer.observe(layer, { childList: true, subtree: true });
      }, 60);
    });
    observer.observe(layer, { childList: true, subtree: true });
  } catch {
    // Never let card wiring break the decoder page.
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────────

function init() {
  initDecoderObserver();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
