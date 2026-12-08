# Growth and monetization initiative: December 2026

Branch: `growth/dec-2026-monetization`. Nothing on this branch is live.

## 1. Baseline (measured 2026-12-08, read-only)

| Source | Metric | Value |
|---|---|---|
| Search Console, 90 days to 12/6 | Clicks / impressions | 1,010 / 99,900 |
| | CTR / avg position | 1.0% / 11.6 |
| | Mobile / desktop / tablet clicks | 599 / 385 / 22 |
| GA4 (property 529322566), last 7 days | Sessions | ~720 (≈3,100/month) |
| | Bing / Google / direct | 207 / 128 / 234 |
| | teams.microsoft referral | 35 (links shared inside Teams, likely adjusters) |

Highest-impression pages with weak CTR (90 days): Samsung 15,992 impressions / 1.1%; GE 6,809 / 0.4%; Goodman 5,196 / 0.6%; LG 3,592 / 0.8%; Maytag 2,962 / 0.8%; Kenmore 1,661 / 1.1%.

Note: GA4's default property is the Bolt/ItemAssist property (546799616), which shows "no data". DMI data lives in 529322566.

## 2. Ranked strategy

| Rank | Channel | Why | Effort | Dependency |
|---|---|---|---|---|
| 1 | ItemAssist paid review ($25 / $75) | Highest value per visitor; professional traffic already present | Done (flagged) | Stripe Payment Links (Joey) |
| 2 | SEO CTR + Bing | 99.9K impressions at 1% CTR; Bing is the top organic source | Done (6 pages + IndexNow) | Merge to main |
| 3 | AdSense | Low at current traffic; code blockers from July audit verified fixed | None left in code | Joey resubmits in AdSense |
| 4 | Affiliate (parts, replacements) | Possible later; must not bias results | Not started | Program sign-ups (Joey) |
| 5 | $5–15 automated report | Not recommended yet: Smart Lookup resolves only 21.8% of results | — | Quality evidence first |

## 3. What was built

1. **Titles and descriptions** for the six pages above, in `scripts/generate-seo-pages.js` (the pages are generated, so editing the HTML directly would be overwritten).
2. **ItemAssist offer card:** now shows "$25 per item · $75 for up to 10 items". There's an optional **Pay $25 now** button, controlled by `ITEM_ASSIST_PAYMENT_LINK` in `script.js`. Empty means hidden. Only `https://buy.stripe.com/...` links are accepted.
3. **Tracking (GA4):** `item_assist_upsell_viewed` and `item_assist_upsell_clicked` already existed. Added `item_assist_checkout_started` (value 25 USD). Serial and model numbers are never sent to GA4.
4. **Content gap finder:** `node scripts/content-gap-finder.mjs --queries Queries.csv --pages Pages.csv`. It reports brands people search for that have no page, ranking pages with weak CTR, and non-brand searches past page one. It also writes a review brief per brand gap to `drafts/seo-pages/`. `drafts/` and `reports/` are excluded from deploys.
5. **IndexNow:** key file at the site root, `scripts/indexnow-submit.mjs`, and `.github/workflows/indexnow.yml`. After each push to main that changes pages, the workflow waits 3 minutes, then submits only the changed sitemap URLs.

## 4. Revenue scenarios (monthly, current traffic ≈3,100 sessions)

Assumptions are stated in each row. None of this is guaranteed.

| Channel | Conservative | Moderate | Optimistic | Assumption |
|---|---|---|---|---|
| ItemAssist | $90 | $280 | $560 | 0.1% / 0.3% / 0.6% of sessions buy; average order $30 |
| AdSense (if approved) | $12 | $32 | $60 | ~4,000 pageviews; RPM $3 / $8 / $15; ads kept off tool and result areas |
| SEO uplift (traffic, not $) | +85 clicks | +140 | +200 | CTR on the six pages moves from ~0.8% to 1.5% / 2% / 2.5% |
| **Total revenue** | **≈$100** | **≈$310** | **≈$620** | |

## 5. Validation

- `npm test`: 1,735 of 1,738 passed on the full run; the 3 failures were the title-pinning test, which passes (154/154) after updating the title-pinning test in `tests/refinement/seo-generator-reconciliation.test.mjs` to the new titles.
- New tests: `tests/upsell/item-assist-upsell-card.test.mjs` covers the pay link being off by default and rejecting non-Stripe links. `tests/lib/content-gap-finder.test.mjs` covers the gap finder.
- `npm run build` and `npm run build:seo` leave no unexpected diffs.
- Not yet done: a browser check of the card on mobile. Run it with the repo's analytics-blocking Playwright setup before launch.

## 6. Launch steps (need Joey)

1. Approve pushing the branch and opening a PR, which creates a Vercel preview.
2. Create a Stripe account and a $25 Payment Link. Collect the customer's email and an "item description" custom field. Paste the link into `ITEM_ASSIST_PAYMENT_LINK`.
3. Resubmit the site in AdSense.
4. Merge to main. The IndexNow workflow then pings Bing automatically.
5. Optional: verify the site in Bing Webmaster Tools.

## 7. Rollback

Each change is its own commit: `git revert <sha>`. The pay button can also be switched off by setting `ITEM_ASSIST_PAYMENT_LINK = ""`. The IndexNow workflow can be disabled in GitHub Actions.

## 8. Next 30 / 60 / 90 days

- **30 days:** compare Search Console CTR on the six pages against the baseline above; run the gap finder on a fresh export; check the checkout_started → paid ratio in Stripe.
- **60 days:** rewrite the next ten pages the gap finder flags; publish one or two new brand pages from reviewed briefs; consider adjuster-focused copy (the Teams traffic).
- **90 days:** decide on affiliates and a bulk/professional plan based on actual ItemAssist orders.
