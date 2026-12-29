import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { APPLIANCES, GENERAL_SAFETY, SYMPTOMS } from '../../lib/parts-finder/tree.js';
import {
  BRANDS, PARTS_AFFILIATE_TEMPLATE, PREFILL_KEY, buildOutboundUrl, buildPartsUrl, isAffiliateActive,
  matchApplianceType, normalizeModel, parsePrefill, renderReferenceHtml, resolveBrandId, symptomsFor,
} from '../../lib/parts-finder/helpers.js';

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const HELP = 'https://www.partselect.com/Find-Your-Model-Number/';

test('model cleanup', () => {
  assert.equal(normalizeModel('106.52583201'), '10652583201');
  assert.equal(normalizeModel('  wrf 555-sdfz/04 '), 'WRF555SDFZ04');
  for (const bad of ['', null, undefined, 'A1', 'REFRIGERATOR', '1'.repeat(26)]) assert.equal(normalizeModel(bad), '');
  assert.match(normalizeModel('<script>alert(1)</script>'), /^[A-Z0-9]*$/);
});

test('both result cards use the storage key the finder reads', () => {
  assert.ok(read('rcv-acv-linkout.js').includes(`const PARTS_PREFILL_KEY = '${PREFILL_KEY}'`));
  assert.ok(read('smart-lookup-controller.js').includes(PREFILL_KEY));
  assert.doesNotMatch(read('rcv-acv-linkout.js'), /from '\/lib\/parts-finder/);
});

test('retailer addresses', () => {
  assert.equal(buildPartsUrl('106.52583201'), 'https://www.partselect.com/Models/10652583201/Parts/');
  assert.equal(buildPartsUrl(''), HELP);
  assert.equal(buildPartsUrl('../../evil'), HELP);
});

test('affiliate template: empty, valid and invalid', () => {
  const url = buildPartsUrl('WRF555SDFZ');
  assert.equal(PARTS_AFFILIATE_TEMPLATE, '');
  assert.equal(isAffiliateActive(), false);
  assert.equal(buildOutboundUrl(url), url);
  const good = 'https://www.example-affiliate.com/click?id=FAKE123&url={url}';
  assert.equal(isAffiliateActive(good), true);
  assert.equal(buildOutboundUrl(url, good), `https://www.example-affiliate.com/click?id=FAKE123&url=${encodeURIComponent(url)}`);
  for (const bad of ['http://example.com/?u={url}', 'https://example.com/?u=', 'javascript:alert(1)//{url}', 'https://', null]) {
    assert.equal(isAffiliateActive(bad), false, String(bad));
    assert.equal(buildOutboundUrl(url, bad), url);
  }
});

test('every tree entry is complete, and stop entries list no parts', () => {
  assert.equal(new Set(SYMPTOMS.map((s) => s.id)).size, SYMPTOMS.length);
  for (const s of SYMPTOMS) {
    assert.ok(s.label && s.safety, s.id);
    assert.ok(s.checks.length > 0, `${s.id} needs checks`);
    assert.ok(new Set(s.sources).size >= 2 && s.sources.every((u) => u.startsWith('https://')), `${s.id} needs two sources`);
    if (s.stop) assert.equal(s.parts.length, 0, `${s.id} must not list parts`);
    else assert.ok(s.parts.length > 0 && s.parts.every((p) => p.name && p.why), `${s.id} needs parts`);
  }
});

test('gas heat problems and dangers always stop', () => {
  for (const s of SYMPTOMS) if (s.fuel === 'gas' || s.appliance === 'any') assert.ok(s.stop, s.id);
  assert.ok(symptomsFor('range', 'gas').every((s) => s.stop));
  // The electric-only heating rows never reach a gas owner.
  assert.ok(symptomsFor('dryer', 'gas').filter((s) => !s.stop).every((s) => !/heat|burner|igniter/i.test(s.parts.map((p) => p.name).join())));
});

const MATCHES = [
  ['Dishwasher', 'dishwasher'], ['Top Load Washer', 'washer'], ['Washing Machine', 'washer'],
  ['Refrigerator', 'refrigerator'], ['French Door Refrigerator', 'refrigerator'], ['Gas Dryer', 'dryer'],
  ['Electric Range', 'range'], ['Wall Oven', 'range'], ['Range / Oven', 'range'],
  ['Microwave', null], ['Microwave Oven', null], ['Over-the-Range Microwave', null], ['Range Hood', null],
  ['Washer/Dryer Combo', null], ['Pressure Washer', null], ['Hair Dryer', null], ['Wine Refrigerator', null],
  ['WiFi Range Extender', null], ['Television', null], ['', null],
];

test('appliance matching, including the copy built into Smart Lookup', () => {
  const source = read('src/browser/smart-lookup-controller.js').match(/ {2}function matchPartsAppliance[\s\S]*?\n {2}}\n/)[0];
  const smartLookup = vm.runInNewContext(`${source}; matchPartsAppliance`);
  for (const [text, expected] of MATCHES) {
    assert.equal(matchApplianceType(text), expected, text);
    assert.equal(smartLookup(text), expected, `Smart Lookup: ${text}`);
  }
});

test('brands resolve only to known decoder ids', () => {
  assert.equal(resolveBrandId('maytag_post_2006'), 'maytag');
  assert.equal(resolveBrandId('Jenn-Air'), 'jenn_air');
  assert.equal(resolveBrandId('My secret text'), '');
  const context = {};
  context.window = context;
  vm.runInNewContext(read('decoder-data.js'), context);
  const known = new Set(context.decoderData.appliances.brands.map((b) => b.id.replace(/_(post|pre)_\d{4}$/, '')));
  for (const [id] of BRANDS) assert.ok(known.has(id), id);
});

test('stored details are cleaned before use', () => {
  const empty = { brand: '', model: '', appliance: '', source: 'direct' };
  for (const raw of [null, 'not json', '5', '{"brand":"<b>","model":"106","appliance":"microwave","source":"x"}']) assert.deepEqual(parsePrefill(raw), empty);
  assert.deepEqual(parsePrefill('{"brand":"LG","model":"wm-3900h","appliance":"washer","source":"smart-lookup"}'),
    { brand: 'lg', model: 'WM3900H', appliance: 'washer', source: 'smart-lookup' });
});

test('the plain HTML copy matches the tree', () => {
  const html = read('appliance-parts-finder.html');
  assert.ok(html.includes(renderReferenceHtml()), 'Run npm run build:parts-finder');
  assert.ok(html.includes(GENERAL_SAFETY));
  assert.equal([...html.matchAll(/data-symptom="/g)].length, SYMPTOMS.length);
  for (const a of APPLIANCES) assert.ok(html.includes(`id="parts-${a.id}"`));
});

test('page rules', () => {
  const html = read('appliance-parts-finder.html');
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.decodemyitem\.com\/appliance-parts-finder">/);
  assert.doesNotMatch(html, /adsbygoogle|FAQPage|rcv-acv-calculator#|partselect\.com/i);
  for (const type of ['WebPage', 'BreadcrumbList']) assert.ok(html.includes(`"@type":"${type}"`));
  assert.doesNotMatch(read('appliance-parts-finder.js'), /\.(innerHTML|outerHTML|insertAdjacentHTML)\b/);
});
