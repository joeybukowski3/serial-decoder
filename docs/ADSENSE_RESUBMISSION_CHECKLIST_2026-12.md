# AdSense resubmission checklist — December 2026

Previous rejection reason: **Low value content**. Builds on `ADSENSE_FINAL_READINESS_2026-07.md` and
`ADSENSE_FINAL_ROUTE_DISPOSITIONS_2026-07.md`.

## Verified on 2026-12-10

| Check | Result |
|---|---|
| `ads.txt` live | `google.com, pub-5946778263750869, DIRECT, f08c47fec0942fa0` |
| AdSense tag | Same publisher ID on all 62 pages that load it |
| Sitemap | 56 URLs, all return HTTP 200 on production, none `noindex` |
| Robots | Internal/template routes and `/api/` disallowed; sitemap declared |
| Duplicate content | No near-duplicate pairs among sitemap pages (max 5-word-shingle Jaccard 0.27). The 17 old brand/category files that are ~91% alike are all 308-redirected to their canonical pages and are not in the sitemap |
| Titles / descriptions | No duplicates among served pages |
| Internal links | No broken root-relative links |
| Headings / images | Exactly one H1 on every indexable page; no images missing `alt` |
| Trust pages | About, Contact, Privacy Policy, Disclaimer, Security, Methodology all live and linked from the header/footer |
| Navigation | New header on every page; mobile menu fixed on 22 pages where it did nothing (PR #159) |
| July audit items | Thin landing pages set to `noindex`/redirected; homepage H1 softened; Item Assist-first heads removed; About claims removed |

## Fixed in this change

- **How Old Is My HVAC? / Water Heater? / Appliance?** These were among the thinnest indexable pages
  (about 380–600 words) and showed a generic "Brand-Specific Nuances" grid with Samsung, LG, Apple and
  Whirlpool on the HVAC and water heater pages. Replaced with category-specific content:
  - HVAC: serial-date formats by brand (Carrier/Bryant/Payne, Trane, Goodman, Rheem/Ruud), taken from the
    site's own brand pages and decoder, plus "manufacture date vs. installed age".
  - Water heater: date formats for A. O. Smith/State/American, Rheem/Ruud/Richmond and Bradford White
    (from the decoder's format definitions), plus install-date and service-life guidance.
  - Appliance: removed Carrier and Apple from the appliance brand grid.

## Owner actions before resubmitting

1. **About page identity.** Add who runs Decode My Item (your name or business name, location, why you
   built it, how to reach you). Google's reviewers look for a real, accountable publisher. Only add facts
   that are true and that you're comfortable publishing.
2. **EU/UK consent message.** In AdSense → Privacy & messaging, create the European regulations (GDPR)
   message. Google requires a certified consent tool to serve ads in the EEA, UK and Switzerland; the
   AdSense tag already on the site will show it. No code change needed.
3. **Search Console.** Resubmit `https://www.decodemyitem.com/sitemap.xml` and request indexing for the
   redesigned guides and age pages, so Google sees the current content.
4. **Wait for recrawl** (about 1–2 weeks after merging), then request review in AdSense → Sites.

## Remaining risks (not blocking)

- The two electrical guides hot-link five AI-generated placeholder images from
  `lh3.googleusercontent.com/aida-public`. They load today, but they are not hosted on this site and could
  disappear. Replace with site-hosted images when those guides are redesigned.
- Tool pages (`/smart-lookup` about 120 words, `/decoder-tool` about 270, `/assistant` about 190) have
  little explanatory text. They do not load the AdSense tag, so no ads are shown next to them.
- `sitemap.xml` has no `<lastmod>` dates.
