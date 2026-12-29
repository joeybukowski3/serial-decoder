// Browser checks for the repair parts finder. Like the other *.browser.spec.js files here,
// run it against a static server: node tests/helpers/static-server.mjs . 4173
import { test, expect } from '../helpers/playwright.mjs';

const BASE_URL = process.env.UPSELL_BASE_URL || 'http://localhost:4173';
const PAGE = `${BASE_URL}/appliance-parts-finder.html`;

test.use({ viewport: { width: 375, height: 800 } });

const pick = (page, name) => page.locator('#partsFinder').getByRole('button', { name, exact: true }).click();
const heading = (page) => page.locator('#partsFinder h2');
const retailer = (page) => page.locator('a[href*="partselect"]');

test('full path with the keyboard: checks, parts, retailer link and back', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(PAGE);
  await page.evaluate(() => {
    window.events = [];
    const { track } = window.ItemAssistAnalytics;
    window.ItemAssistAnalytics.track = (name, data) => { window.events.push([name, data]); track(name, data); };
  });
  await page.locator('#partsFinder').getByRole('button', { name: 'Dishwasher' }).focus();
  await page.keyboard.press('Enter');
  await expect(heading(page)).toBeFocused();
  await pick(page, 'No');

  await page.getByLabel('Model number', { exact: true }).fill('<img src=x>');
  await pick(page, 'Continue');
  await expect(page.locator('#pfModelError')).toBeVisible();
  await page.getByLabel('Brand (optional)').selectOption('bosch');
  await page.getByLabel('Model number', { exact: true }).fill('shp-878zd5n/01');
  await page.keyboard.press('Enter');

  await pick(page, 'It will not drain');
  await expect(retailer(page)).toHaveCount(0);
  await pick(page, 'Still not working');
  await expect(heading(page)).toHaveText('Possible parts');
  await expect(page.locator('#partsFinder')).toContainText('Drain pump');
  const link = page.getByRole('link', { name: 'See parts listed for model SHP878ZD5N01' });
  await expect(link).toHaveAttribute('href', 'https://www.partselect.com/Models/SHP878ZD5N01/Parts/');
  await expect(link).toHaveAttribute('rel', 'noopener');
  await expect(page.locator('#partsFinder')).toContainText('Opens PartSelect, an independent retailer.');
  await expect(page.locator('#partsFinder')).not.toContainText('commission');

  await link.evaluate((a) => { a.addEventListener('click', (e) => e.preventDefault()); a.click(); });
  const events = await page.evaluate(() => window.events);
  expect(events).toEqual([
    ['parts_finder_started', { category: 'dishwasher', source: 'direct' }],
    ['parts_finder_completed', { category: 'dishwasher', source: 'direct', reason: 'dishwasher-wont-drain', brand: 'bosch' }],
    ['parts_retailer_clicked', { category: 'dishwasher', source: 'direct', reason: 'dishwasher-wont-drain', brand: 'bosch' }],
  ]);

  for (let i = 0; i < 3; i += 1) await pick(page, 'Back');
  await expect(page.getByLabel('Model number', { exact: true })).toHaveValue('SHP878ZD5N01');
  await expect(page.getByLabel('Brand (optional)')).toHaveValue('bosch');
  await pick(page, "I can't find it");
  await pick(page, 'Something else');
  await expect(page.getByRole('link', { name: 'Find your model number' })).toHaveAttribute('href', 'https://www.partselect.com/Find-Your-Model-Number/');
  await pick(page, 'Start over');
  await expect(heading(page)).toHaveText('Which appliance needs help?');
  await expect(page.locator('#partsFinder [aria-pressed="true"]')).toHaveCount(0);

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect(errors).toEqual([]);
});

test('danger, gas heat, microwave and refrigerant paths never reach a retailer', async ({ page }) => {
  await page.goto(PAGE);
  await pick(page, 'Refrigerator');
  await pick(page, 'Yes');
  await expect(page.locator('#partsFinder')).toContainText('Leave the building now');
  await expect(retailer(page)).toHaveCount(0);

  for (const fuel of ['Gas', 'I am not sure']) {
    await page.goto(PAGE);
    await pick(page, 'Range or oven');
    await pick(page, fuel);
    await pick(page, 'No');
    await pick(page, "I can't find it");
    await pick(page, 'A burner or the oven will not light, heat or hold its temperature');
    await expect(heading(page)).toHaveText('This one needs a professional');
    await expect(retailer(page)).toHaveCount(0);
  }

  await page.goto(PAGE);
  await pick(page, 'Microwave');
  await expect(page.locator('.pf-stop')).toContainText('Do not open it');
  await expect(retailer(page)).toHaveCount(0);

  await page.goto(PAGE);
  await pick(page, 'Refrigerator');
  await pick(page, 'No');
  await pick(page, "I can't find it");
  await pick(page, 'Refrigerant leak, oily residue or a failed compressor');
  await expect(page.locator('.pf-stop')).toBeVisible();
  await expect(retailer(page)).toHaveCount(0);
});

test('Smart Lookup card opens the finder with details filled in and a clean address', async ({ page }) => {
  await page.route('**/api/age-lookup', (route) => route.fulfill({
    json: { brand: 'GE', model: 'GDT695SSJSS', individualManufactureYear: 2018, itemCategory: 'Dishwasher' },
  }));
  await page.route('**/api/lkq-lookup', (route) => route.fulfill({ json: {} }));
  await page.goto(`${BASE_URL}/smart-lookup.html`);
  await page.locator('#smart-lookup-input').fill('GE GDT695SSJSS dishwasher');
  await page.locator('#smartLookupBtn').click();
  await expect(page.locator('.parts-finder-card')).toHaveCount(1);
  await page.locator('.parts-finder-card a').click();
  await page.waitForURL('**/appliance-parts-finder');
  await expect(heading(page)).toContainText('gas smell');
  await pick(page, 'No');
  await expect(page.getByLabel('Model number', { exact: true })).toHaveValue('GDT695SSJSS');
  await expect(page.getByLabel('Brand (optional)')).toHaveValue('ge');
  expect(await page.evaluate(() => sessionStorage.getItem('dmiPartsFinder'))).toBeNull();
});

test('Smart Lookup shows no parts card for a microwave', async ({ page }) => {
  await page.route('**/api/age-lookup', (route) => route.fulfill({
    json: { brand: 'GE', model: 'JVM3160RFSS', individualManufactureYear: 2018, itemCategory: 'Microwave Oven' },
  }));
  await page.route('**/api/lkq-lookup', (route) => route.fulfill({ json: {} }));
  await page.goto(`${BASE_URL}/smart-lookup.html`);
  await page.locator('#smart-lookup-input').fill('GE JVM3160RFSS microwave');
  await page.locator('#smartLookupBtn').click();
  await expect(page.locator('.rcv-acv-sidebar-card')).toHaveCount(1);
  await expect(page.locator('.parts-finder-card')).toHaveCount(0);
});

test.describe('Serial Decoder', () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  async function decode(page, brand, serial, category) {
    await page.goto(`${BASE_URL}/decoder-tool.html`);
    if (category) await page.click(`[data-cat="${category}"]`);
    await page.selectOption('#brand', brand);
    await page.fill('#serial', serial);
    await page.click('#decodeBtn');
    await page.locator('.rcv-acv-sidebar-card').first().waitFor();
  }

  test('appliance results get the card, without guessing the type', async ({ page }) => {
    await decode(page, 'ge', 'GM028928Q');
    await expect(page.locator('#itemAssistMount .rcv-acv-sidebar-card').last()).toHaveClass(/parts-finder-card/);
    await page.locator('.parts-finder-card a').click();
    await page.waitForURL('**/appliance-parts-finder');
    await expect(heading(page)).toHaveText('Which appliance needs help?');
    await pick(page, 'Washer');
    await pick(page, 'No');
    await expect(page.getByLabel('Brand (optional)')).toHaveValue('ge');
  });

  test('water heater results do not', async ({ page }) => {
    await decode(page, 'rheem', '0314123456', 'waterHeaters');
    await expect(page.locator('.parts-finder-card')).toHaveCount(0);
  });
});
