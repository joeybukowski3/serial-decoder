export const PLAYWRIGHT_CONTEXT_OPTIONS = Object.freeze({
  serviceWorkers: 'block',
});

const BLOCKED_ANALYTICS_DOMAINS = [
  'google-analytics.com',
  'googletagmanager.com',
];

export function isBlockedAnalyticsUrl(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    return BLOCKED_ANALYTICS_DOMAINS.some((domain) => (
      hostname === domain || hostname.endsWith(`.${domain}`)
    ));
  } catch {
    return false;
  }
}

export async function installAnalyticsBlocking(context) {
  await context.route(
    (url) => isBlockedAnalyticsUrl(url.href),
    async (route) => route.abort('blockedbyclient'),
  );
  // Each finished decode posts to the search log. The static test server has no API
  // routes, so an unmocked call logs an error in the page console.
  await context.route('**/api/alerts', (route) => route.fulfill({ json: { stored: true } }));
}

export async function createAnalyticsBlockingContext(browser, options = {}) {
  const context = await browser.newContext({
    ...options,
    ...PLAYWRIGHT_CONTEXT_OPTIONS,
  });
  await installAnalyticsBlocking(context);
  return context;
}
