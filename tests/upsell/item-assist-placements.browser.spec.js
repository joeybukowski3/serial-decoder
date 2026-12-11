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

  test(`serial lookup page card under the decoder box at ${width}px, replaced by the result card after a decode`, async () => {
    const browser = await chromium.launch();
    const { page, errors } = await openPage(browser, '/goodman-serial-number-lookup.html', width);
    const card = page.locator('[data-ia-static-card]');
    await expect(card).toBeVisible();
    const [cta] = await expectCleanLinks(page, '[data-ia-static-card] a');
    expect(cta).toContain('placement=lookup-goodman');
    expect(await visibleCards(page)).toBe(1);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/lookup-goodman-${width}.png` });
    await page.selectOption('#brand', 'goodman');
    await page.fill('#serial', '1711054329');
    await page.click('#decodeBtn');
    await expect(page.locator('#itemAssistUpsellCard')).toBeVisible({ timeout: 15000 });
    await expect(card).toBeHidden();
    expect(await visibleCards(page)).toBe(1);
    expect(errors).toEqual([]);
    await browser.close();
  });

  test(`brand history page soft card and text link at ${width}px`, async () => {
    const browser = await chromium.launch();
    const { page, errors } = await openPage(browser, '/goodman-history.html', width);
    const card = page.locator('[data-ia-static-card]');
    await expect(card).toBeVisible();
    const [cta] = await expectCleanLinks(page, '[data-ia-static-card] a');
    expect(cta).toContain('placement=history-goodman');
    const textLink = page.locator('#dating a[data-ia-placement="history-goodman-link"]');
    await expect(textLink).toHaveText('have an Item Assist expert research it for $25');
    expect(await visibleCards(page)).toBe(1);
    expect(await overflow(page)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/history-goodman-${width}.png` });
    await browser.close();
  });
}
