// Ad-hoc browser pass for every Item Assist placement at 1280px and 390px, run against a static file server
// (UPSELL_BASE_URL, default http://localhost:4173). Analytics is blocked by createAnalyticsBlockingContext and
// ad hosts are aborted. Checks: one card per page, the placement and service in each link, no serial in any
// link, no horizontal overflow and no page errors. Screenshots go to test-results/item-assist-placements/.
import { test, expect, chromium, createAnalyticsBlockingContext } from '../helpers/playwright.mjs';

test.setTimeout(90000);

const BASE_URL = process.env.UPSELL_BASE_URL || 'http://localhost:4173';
const AD_HOSTS = /googlesyndication|doubleclick|adservice|googleadservices|adtrafficquality/;
const SHOTS = 'test-results/item-assist-placements';
const SERIAL = 'LA208110G';

async function openPage(browser, path, width) {
  const context = await createAnalyticsBlockingContext(browser, { viewport: { width, height: 900 } });
  await context.route(AD_HOSTS, (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'load' });
  await page.evaluate(() => { window.ITEM_ASSIST_RESULT_CARDS_ON = true; }); // paused on the live site
  return { context, page, errors };
}

async function overflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function visibleCards(page) {
  return page.locator('.ia-upsell-card:visible, [data-ia-static-card]:visible, #iaRcvCard:visible').count();
}

async function expectCleanLinks(page, selector) {
  const hrefs = await page.locator(selector).evaluateAll((links) => links.map((link) => link.href));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) {
    expect(href).not.toContain(SERIAL);
    expect(new URL(href).searchParams.has('serial')).toBe(false);
  }
  return hrefs;
}

for (const width of [1280, 390]) {
  test(`decoder result card at ${width}px`, async () => {
    const browser = await chromium.launch();
    const { page, errors } = await openPage(browser, '/index.html', width);
    await page.selectOption('#brand', 'ge');
    await page.fill('#serial', SERIAL);
    await page.click('#decodeBtn');
    const card = page.locator('#itemAssistUpsellCard');
    await expect(card).toBeVisible({ timeout: 15000 });
    await expect(card.locator('h4')).toHaveText(/^(Need this backed up for a claim\?|Let an expert pin down the exact year|Couldn't decode it\? We'll research it by hand)$/);
    const [cta] = await expectCleanLinks(page, '#itemAssistUpsellCard a');
    expect(cta).toContain('placement=result-decoder');
    expect(await visibleCards(page)).toBe(1);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/result-decoder-${width}.png` });
    await browser.close();
  });

  test(`Smart Lookup card offers the $35 LKQ service at ${width}px`, async () => {
    const browser = await chromium.launch();
    const { page, errors } = await openPage(browser, '/smart-lookup.html', width);
    await page.route('**/api/age-lookup', (route) => route.fulfill({
      json: { brand: 'GE', model: 'GDT695SSJSS', individualManufactureYear: 2018, itemCategory: 'Dishwasher' },
    }));
    await page.route('**/api/lkq-lookup', (route) => route.fulfill({ json: {} }));
    await page.locator('#smart-lookup-input').fill('GE GDT695SSJSS dishwasher');
    await page.locator('#smartLookupBtn').click();
    const card = page.locator('#smartLookupItemAssistCard');
    await expect(card).toBeVisible({ timeout: 15000 });
    await expect(card).toContainText('$35');
    const [cta] = await expectCleanLinks(page, '#smartLookupItemAssistCard a');
    expect(cta).toContain('service=lkq_pricing');
    expect(cta).toContain('placement=result-smart-lookup');
    expect(await visibleCards(page)).toBe(1);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/result-smart-lookup-${width}.png` });
    await browser.close();
  });

  test(`RCV / ACV calculator card appears under the estimate at ${width}px`, async () => {
    const browser = await chromium.launch();
    const { page, errors } = await openPage(browser, '/rcv-acv-calculator.html?age=6', width);
    const card = page.locator('#iaRcvCard');
    await expect(card).toBeHidden();
    await page.fill('#calcReplacementCost', '1200');
    await page.fill('#calcAgeYears', '6');
    const rate = page.locator('#calcAnnualRate');
    if (!(await rate.inputValue())) await rate.fill('10');
    await page.click('#calcCalculateBtn');
    await expect(page.locator('#calcResultBody')).toBeVisible();
    await expect(card).toBeVisible();
    await expect(card).toContainText('$49');
    const [cta] = await expectCleanLinks(page, '#iaRcvCard a');
    expect(cta).toContain('service=full_claim_report');
    expect(cta).toContain('placement=rcv-calculator');
    expect(await visibleCards(page)).toBe(1);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/rcv-calculator-${width}.png` });
    await browser.close();
  });

  test(`calculator pages show no Item Assist card or price while the offer is paused at ${width}px`, async () => {
    const browser = await chromium.launch();
    const { page } = await openPage(browser, '/rcv-acv-calculator.html?age=6', width);
    await page.evaluate(() => { window.ITEM_ASSIST_RESULT_CARDS_ON = false; });
    await page.fill('#calcReplacementCost', '1200');
    await page.fill('#calcAnnualRate', '10');
    await page.click('#calcCalculateBtn');
    await expect(page.locator('#calcResultBody')).toBeVisible();
    await expect(page.locator('#iaRcvCard')).toBeHidden();
    for (const path of ['/rcv-acv-calculator.html', '/sales-tax-decalculator.html', '/large-loss-decoder.html']) {
      if (!page.url().includes(path)) await page.goto(new URL(path, page.url()).href);
      expect(await page.locator('main').innerText()).not.toMatch(/Item Assist|starting at \$/i);
    }
    await browser.close();
  });

  // The $25 card is off these pages until Item Assist checkout opens (ITEM_ASSIST_CHECKOUT_OPEN in generate-seo-pages.js).
  for (const path of ['/goodman-serial-number-lookup.html', '/goodman-history.html']) {
    test(`${path} shows no Item Assist card or link before a decode at ${width}px`, async () => {
      const browser = await chromium.launch();
      const { page, errors } = await openPage(browser, path, width);
      expect(await visibleCards(page)).toBe(0);
      await expect(page.locator('a[data-ia-placement], [data-ia-static-card]')).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
      await browser.close();
    });
  }
}
