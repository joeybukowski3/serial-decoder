import { test, expect } from './helpers/playwright.mjs';

const baseUrl = 'http://localhost:3001';
const widths = [320, 375, 430, 768, 1024, 1080, 1081, 1140, 1290, 1440];
const representativePages = [
  '/samsung-tv-serial-number-decoder.html',
  '/sony.html',
  '/bosch.html',
  '/google-pixel.html',
  '/how-old-is-my-electronics.html'
];

for (const width of widths) {
  test(`electronics quality pages remain readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });

    for (const route of representativePages) {
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('h1')).toBeVisible();
      const overflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        elements: [...document.querySelectorAll('body *')]
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return { selector: `${element.tagName.toLowerCase()}.${element.className || ''}`, left: rect.left, right: rect.right, width: rect.width };
          })
          .filter((item) => item.right > window.innerWidth + 1 || item.left < -1)
          .slice(0, 8)
      }));
      expect(overflow.documentWidth, `${route} overflowed at ${width}px: ${JSON.stringify(overflow.elements)}`).toBeLessThanOrEqual(overflow.viewportWidth);
      expect(await page.locator('ins.adsbygoogle:visible, [data-ad-slot]:visible, .ad-container:visible').count(), `${route} exposed a visible ad unit`).toBe(0);
      expect((await page.locator('body').innerText()).trim().length, `${route} rendered an empty body`).toBeGreaterThan(500);
    }

    await page.goto(`${baseUrl}/samsung-tv-serial-number-decoder.html`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body > nav')).toHaveCount(1);
    await expect(page.locator('#hamburgerBtn')).toHaveCount(1);
    if (width <= 1080) {
      await expect(page.locator('#hamburgerBtn')).toBeVisible();
      await expect(page.locator('body > nav > ul')).toBeHidden();
    } else {
      await expect(page.locator('#hamburgerBtn')).toBeHidden();
      await expect(page.locator('body > nav > ul')).toBeVisible();
    }
  });
}

test('narrow and noindex pages expose honest interaction states', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });

  await page.goto(`${baseUrl}/sony.html`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Enter Sony TV Model Number')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check Model Year' })).toBeVisible();
  for (const [route, label, wrong, right, year] of [
    ['/sony.html', /Enter Sony TV Model Number/i, 'KDL-40EX500', 'XR65A90K', '2022'],
    ['/vizio.html', /Enter Vizio Model Number/i, 'LSPATBH4026090', 'E55-E2', '2017'],
  ]) {
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
    await expect(page.locator('label[for="serial"]')).toHaveText(label);
    await expect(page.locator('.serial-helper-text')).toContainText('not the serial number');
    await expect(page.locator('#modelNumber')).toBeHidden();
    await page.fill('#serial', wrong);
    await page.click('#decodeBtn');
    await expect(page.locator('.result-warning')).toContainText(/no year letter|serial number/i);
    await page.fill('#serial', right);
    await page.click('#decodeBtn');
    await expect(page.locator('#resultYear')).toHaveText(year);
    await expect(page.locator('.result-warning')).toBeHidden();
  }

  await page.goto(`${baseUrl}/sony.html`, { waitUntil: 'networkidle' });
  await page.fill('#serial', 'KDL-40V4100');
  await page.click('#decodeBtn');
  await expect(page.locator('#resultYear')).toHaveText('2008');

  await page.goto(`${baseUrl}/whirlpool-serial-number-lookup.html`, { waitUntil: 'networkidle' });
  await page.fill('#serial', '12345678901');
  await page.click('#decodeBtn');
  await expect(page.locator('.result-warning')).toContainText('may not be the serial number');

  await page.goto(`${baseUrl}/sony.html`, { waitUntil: 'domcontentloaded' });
  const sonyFaq = page.locator('.bp-faq-item').first();
  await sonyFaq.locator('summary').click();
  await expect(sonyFaq).toHaveAttribute('open', '');

  await page.goto(`${baseUrl}/google-pixel.html`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow');
  await expect(page.getByText(/Google has not documented the format/i)).toBeVisible();
});
