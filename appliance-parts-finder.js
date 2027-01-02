// The step-by-step finder on /appliance-parts-finder. The symptoms live in
// lib/parts-finder/tree.js and the link rules in lib/parts-finder/helpers.js.
// Everything a visitor types is added with textContent, never innerHTML.
import { APPLIANCES, GENERAL_SAFETY } from '/lib/parts-finder/tree.js';
import {
  BRANDS, PREFILL_KEY, buildOutboundUrl, buildPartsUrl, findSymptom, isAffiliateActive,
  normalizeModel, parsePrefill, symptomsFor,
} from '/lib/parts-finder/helpers.js';

const root = document.getElementById('partsFinder');
const tabs = document.getElementById('pfTabs');
const pageBody = document.getElementById('pfBody');

// Icon names from the Material Symbols font the site already loads.
const TABS = [...APPLIANCES, { id: 'microwave', label: 'Microwave' }];
const ICONS = {
  refrigerator: 'kitchen', washer: 'local_laundry_service', dryer: 'laundry',
  dishwasher: 'dishwasher_gen', range: 'oven_gen', microwave: 'microwave',
};

let state;
let steps; // the steps visited so far; the last one is on screen
let started = false;

function takePrefill() {
  let raw = null;
  try {
    raw = sessionStorage.getItem(PREFILL_KEY);
    sessionStorage.removeItem(PREFILL_KEY);
  } catch { /* storage is unavailable, so start empty */ }
  return parsePrefill(raw);
}

function track(name, reason) {
  const params = { category: state.appliance, source: state.source };
  if (reason) params.reason = reason;
  if (state.brand) params.brand = state.brand;
  try { window.ItemAssistAnalytics?.track(name, params); } catch { /* analytics is optional */ }
  try {
    if (typeof window.gtag === 'function' && /(^|\.)decodemyitem\.com$/.test(location.hostname)) window.gtag('event', name, params);
  } catch { /* analytics is optional */ }
}

// ── Small page builders ──

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (key === 'text') node.textContent = value;
    else if (key === 'onclick') node.addEventListener('click', value);
    else node.setAttribute(key, value);
  });
  node.append(...children);
  return node;
}

const para = (text) => el('p', { text });
const list = (items) => el('ul', {}, ...items.map((text) => el('li', { text })));
const button = (text, onclick, style = 'outline') => el('button', { type: 'button', class: `calc-btn calc-btn-${style}`, text, onclick });

function choices(items, selected, onPick) {
  return el('div', { class: 'pf-options' }, ...items.map(({ id, label }) => {
    const node = button(label, () => onPick(id));
    if (id === selected) node.setAttribute('aria-pressed', 'true');
    return node;
  }));
}

// ── Moving between steps ──

function show(moveFocus = true) {
  showTab();
  const heading = el('h2', { tabindex: '-1' });
  const { title, body } = SCREENS[steps[steps.length - 1]]();
  heading.textContent = title;
  const nav = el('div', { class: 'pf-nav' });
  if (steps.length > 2) nav.append(button('Back', () => { steps.pop(); show(); }), button('Start over', startOver));
  root.replaceChildren(...progress(), heading, ...body, ...(nav.childNodes.length ? [nav] : []));
  if (moveFocus) heading.focus();
}

function progress() {
  const order = [...(needsFuel() ? ['fuel'] : []), 'safety', 'model', 'symptom', 'checks', 'result'];
  const step = order.indexOf(steps[steps.length - 1]) + 1;
  if (!step) return [];
  return [el('div', { class: 'pf-progress' },
    el('span', { text: `Step ${step} of ${order.length}` }),
    el('progress', { value: step, max: order.length, 'aria-hidden': 'true' }))];
}

// ── Appliance tabs ──

function buildTabs() {
  tabs.append(...TABS.map(({ id, label }) => el('button', {
    type: 'button', role: 'tab', class: 'pf-tab', id: `tab-${id}`, 'data-appliance': id, 'aria-controls': 'pfBody',
    onclick: () => { if (id !== state.appliance) pickAppliance(id); },
  }, el('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: ICONS[id] }), el('span', { text: label }))));
  // Arrow keys move between tabs; Enter or Space opens one.
  tabs.addEventListener('keydown', (event) => {
    const all = [...tabs.children];
    const now = all.indexOf(event.target.closest('.pf-tab'));
    const next = { ArrowRight: now + 1, ArrowLeft: now - 1, Home: 0, End: all.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    all[(next + all.length) % all.length].focus();
  });
  tabs.hidden = false;
}

// Colors the page for the chosen appliance and hides the lists for the others.
function showTab() {
  const { appliance } = state;
  [...tabs.children].forEach((tab, index) => {
    const selected = tab.dataset.appliance === appliance;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected || (!appliance && index === 0) ? 0 : -1;
  });
  document.querySelectorAll('.pf-ref').forEach((group) => {
    group.hidden = group.dataset.appliance !== 'any' && group.dataset.appliance !== appliance;
  });
  if (appliance) {
    pageBody.dataset.appliance = appliance;
    pageBody.setAttribute('role', 'tabpanel');
    pageBody.setAttribute('aria-labelledby', `tab-${appliance}`);
  } else {
    ['data-appliance', 'role', 'aria-labelledby'].forEach((name) => pageBody.removeAttribute(name));
  }
}

function go(step) {
  steps.push(step);
  show();
}

function startOver() {
  state = { appliance: '', fuel: '', brand: '', model: '', symptom: '', danger: '', source: state.source };
  steps = ['appliance'];
  started = false;
  show();
}

function start() {
  if (started) return;
  started = true;
  track('parts_finder_started');
}

function finish(reason, step) {
  track('parts_finder_completed', reason);
  go(step);
}

function pickAppliance(id) {
  // A model number belongs to one appliance, so drop it when the visitor changes tab.
  if (state.appliance) state.model = '';
  Object.assign(state, { appliance: id, fuel: '', symptom: '', danger: '' });
  steps = ['appliance'];
  start();
  if (id === 'microwave') {
    state.symptom = 'microwave-internal';
    finish(state.symptom, 'stop');
  } else {
    go(needsFuel() ? 'fuel' : 'safety');
  }
}

const needsFuel = () => APPLIANCES.some((a) => a.id === state.appliance && a.needsFuel);

function pickSymptom(id) {
  state.symptom = id;
  if (id === 'other') finish('other', 'result');
  else if (findSymptom(id).stop) finish(id, 'stop');
  else go('checks');
}

// ── Screens ──

const SCREENS = {
  appliance: () => ({
    title: 'Which appliance needs help?',
    body: [para('Pick one for step-by-step help and a list of common problems.')],
  }),

  fuel: () => ({
    title: 'Is it electric or gas?',
    body: [
      para('A gas appliance has a gas pipe or shutoff valve behind it.'),
      choices([
        { id: 'electric', label: 'Electric' },
        { id: 'gas', label: 'Gas' },
        { id: 'unsure', label: 'I am not sure' },
      ], state.fuel, (id) => {
        if (id !== state.fuel) state.symptom = '';
        state.fuel = id;
        go('safety');
      }),
    ],
  }),

  safety: () => ({
    title: 'Do you notice a gas smell, burning smell, smoke, sparks or a shock?',
    body: [choices([
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' },
    ], state.danger, (id) => {
      state.danger = id;
      if (id === 'yes') finish('danger', 'danger');
      else go('model');
    })],
  }),

  danger: () => ({
    title: 'Stop and get help now',
    body: ['danger-gas-smell', 'danger-electrical'].map((id) => stopBox(findSymptom(id), true)),
  }),

  model: () => {
    const brand = el('select', { id: 'pfBrand', class: 'calc-select' },
      el('option', { value: '', text: 'Not listed or not sure' }),
      ...BRANDS.map(([id, name]) => el('option', { value: id, text: name })));
    brand.value = state.brand;
    const model = el('input', {
      id: 'pfModel', class: 'calc-input', type: 'text', maxlength: '40',
      autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-describedby': 'pfModelHint pfModelError',
    });
    model.value = state.model;
    const error = el('p', { id: 'pfModelError', class: 'calc-error', role: 'alert' });
    error.hidden = true;

    const next = () => {
      const clean = normalizeModel(model.value);
      state.brand = brand.value;
      if (!clean) {
        error.textContent = 'That does not look like a full model number. It should have 4 to 25 letters and numbers, with at least one number.';
        error.hidden = false;
        model.setAttribute('aria-invalid', 'true');
        model.focus();
        return;
      }
      state.model = clean;
      go('symptom');
    };
    model.addEventListener('keydown', (event) => { if (event.key === 'Enter') next(); });

    const hint = el('p', { id: 'pfModelHint', class: 'calc-field-hint' });
    hint.append('The model number is the same for every unit of that design. It is not the serial number, which is unique to yours. ',
      el('a', { href: '/find-model-serial-number', text: 'See where to find the label' }), '.');

    return {
      title: 'What is the model number?',
      body: [
        el('div', { class: 'calc-field' }, el('label', { for: 'pfBrand', text: 'Brand (optional)' }), brand),
        el('div', { class: 'calc-field' }, el('label', { for: 'pfModel', text: 'Model number' }), model, hint, error),
        el('div', { class: 'pf-actions' },
          button('Continue', next, 'primary'),
          button("I can't find it", () => { state.brand = brand.value; state.model = ''; go('symptom'); })),
      ],
    };
  },

  symptom: () => {
    // When the visitor is not sure, treat it as gas, which is the safer choice.
    const gas = needsFuel() && state.fuel !== 'electric';
    return {
      title: 'What is it doing?',
      body: [choices([
        ...symptomsFor(state.appliance, gas ? 'gas' : 'electric'),
        { id: 'other', label: gas ? 'Something else, not about gas, lighting or heat' : 'Something else' },
      ], state.symptom, pickSymptom)],
    };
  },

  checks: () => ({
    title: 'Try these safe checks first',
    body: [
      safetyNote(findSymptom(state.symptom).safety),
      list(findSymptom(state.symptom).checks),
      el('div', { class: 'pf-actions' },
        button('Still not working', () => finish(state.symptom, 'result'), 'primary'),
        button('That fixed it', () => finish(state.symptom, 'fixed'))),
    ],
  }),

  fixed: () => ({
    title: 'Good news, no part needed',
    body: [para('If the problem comes back, start again and choose “Still not working” to see possible parts.')],
  }),

  stop: () => ({
    title: 'This one needs a professional',
    body: [stopBox(findSymptom(state.symptom))],
  }),

  result: () => {
    const entry = findSymptom(state.symptom);
    const body = [safetyNote(entry ? entry.safety : '')];
    if (entry) {
      body.push(para('Any of these could cause the problem. This list cannot confirm which one it is.'),
        el('ul', {}, ...entry.parts.map((part) => el('li', {}, el('strong', { text: `${part.name}: ` }), part.why))));
    } else {
      body.push(para('We do not have a checklist for this problem. Do not work on gas parts, refrigerant or the inside of a microwave yourself.'));
    }
    body.push(...retailerLink());
    const age = para('For an older appliance, compare the repair cost with the price of a new one. ');
    age.append(el('a', { href: '/how-old-is-my-appliance', text: 'Check how old it is' }), '.');
    body.push(para('Before you buy, confirm that the part fits your full model number.'), age);
    return { title: entry ? 'Possible parts' : 'Look up parts for your model', body };
  },
};

function safetyNote(extra) {
  const note = el('div', { class: 'pf-note' }, el('p', {}, el('strong', { text: 'Safety first. ' }), GENERAL_SAFETY));
  if (extra) note.append(para(extra));
  return note;
}

function stopBox(entry, withLabel = false) {
  const box = el('div', { class: 'pf-stop' });
  if (withLabel) {
    box.append(el('p', {}, el('strong', { text: `If ${entry.label.charAt(0).toLowerCase()}${entry.label.slice(1)}:` })));
  }
  box.append(el('p', {}, el('strong', { text: entry.stop })), list(entry.checks), para(entry.safety));
  return box;
}

function retailerLink() {
  const paid = isAffiliateActive();
  const link = el('a', {
    class: 'calc-btn calc-btn-primary',
    href: buildOutboundUrl(buildPartsUrl(state.model)),
    target: '_blank',
    rel: paid ? 'sponsored noopener' : 'noopener',
    text: state.model ? `See parts listed for model ${state.model}` : 'Find your model number',
    onclick: () => track('parts_retailer_clicked', state.symptom),
  });
  const notes = [para(paid
    ? 'We may earn a commission if you buy through this link, at no extra cost to you.'
    : 'Opens PartSelect, an independent retailer.')];
  if (state.model) notes.push(para("If the retailer doesn't recognize your model, check the number on the label and try again."));
  return [el('div', { class: 'pf-actions' }, link), ...notes];
}

// ── Start ──

buildTabs();
state = { fuel: '', symptom: '', danger: '', ...takePrefill() };
// A link such as #parts-dryer opens that tab.
if (!state.appliance) state.appliance = APPLIANCES.find((a) => location.hash === `#parts-${a.id}`)?.id || '';
steps = ['appliance'];
if (state.appliance) steps.push(needsFuel() ? 'fuel' : 'safety');
show(false);
if (state.appliance) start();
