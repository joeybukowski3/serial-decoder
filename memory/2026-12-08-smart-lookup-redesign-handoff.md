# Smart Lookup redesign — handoff (written 2026-12-08, end of a long session)

Start the new chat by pasting Joey's full "Smart Lookup Fundamental Redesign and Recovery" brief,
then read this file. The brief is the source of truth for goals, phases and deliverables.

## Decisions Joey made (2026-12-08)
- Credentials: **link his computer** (Claude desktop app, add the repo folder that holds `.env.local`).
  Run the diagnostics export and benchmarks on his machine; keys never go through chat or GitHub.
- Benchmark providers: **Gemini + Serper (production) and OpenAI.** No Anthropic key; no xAI/Groq in the benchmark.
- One-time benchmark spend cap: **$1 total.** Treat as a hard limit (see budget plan below).
- Work happens in a fresh chat (this one ran out of room).

## What is already known (verify, don't trust blindly)
- Route today (`docs/smart-lookup-estimate-first-routing.md`):
  `verified/local -> Redis -> shared Serper + Gemini -> one heavyweight provider -> deterministic estimate`.
  Total deadline 15,000 ms; Serper 3,000 ms aggregate (one query + one reformulation max); Gemini extraction 4,000 ms;
  heavy provider ≤6,500 ms (`SMART_LOOKUP_HEAVY_PROVIDER`, default `openai`, xAI alternative).
  Gemini model `gemini-2.5-flash` (`lib/smart-lookup/provider.js`). Grounded Gemini path in
  `lib/smart-lookup/gemini-search-provider.js` (9–10 s timeout).
- Cache: successful estimates `smart-age:v6:estimate-first-single-heavy-1`, 180 days; failed/substitute results
  negatively cached 15 minutes. Check for cache poisoning (brief, Phase 8).
- Main code: `api/age-lookup.js` (~2,000 lines), `lib/smart-lookup/*` (~45 modules: identity, normalize,
  route-mode, research-policy, retrieval-first, outcome, result-schema, family-registry, ...).
  Docs: `docs/smart-lookup-architecture.md`, `docs/smart-lookup-estimate-first-routing.md`,
  `docs/smart-lookup-diagnostic-audit.md`, `docs/provider-cost-controls.md`.
- Diagnostics: records exist only while `SMART_LOOKUP_DIAGNOSTIC_AUDIT=1` and expire after **7 days**.
  So most Nov 17–Dec 6 records are probably gone; check the flag and what remains first.
  Export: `node --env-file=.env.local scripts/export-smart-lookup-diagnostics.mjs YYYY-MM-DD ../review.csv ../restricted.csv`
  (outputs must be outside the repo).
- Browser side: `smart-lookup-controller.js`, `smart-lookup-summary-render.js`, `smart-lookup-normalizer.js`,
  `smart-lookup-bundle.js` (built: `npm run build:smart-browser`); home page also uses `home-page-ui.js`.

## Hard constraints
- **Repo is public.** Never commit real user queries, raw diagnostics or benchmark outputs that contain them.
  No GitHub Actions artifacts with real data either. Keep them on Joey's machine, outside the repo.
- **Vercel Hobby: 12 serverless functions in `api/` = the limit.** V2 must not add a new `api/*.js` file;
  route it through `api/age-lookup.js` behind a flag/query param (like the `diagnostic_audit_ack` action).
- V2 behind a feature flag with production as the control; preserve rollback.
- Don't touch the deterministic serial decoder (`script.js`, `decoder-data.js`) or its results UI except where needed.
- Ask Joey before merging to main / anything that goes live.
- Automated browsers: use the repo's Playwright analytics-blocking setup.
- Three specs (`item-history-decoder-integration`, `playwright-verify`, `serial-refinement-ui`) hardcode
  `channel: 'msedge'`; they fail under plain Chromium even on untouched main. Run them on Joey's machine if Edge exists.
- `test-results/.last-run.json` is tracked in git; restore it after Playwright runs.

## Budget plan for $1 (verify current prices before any call)
- Price-check first: Serper per search, Gemini 2.5 Flash tokens + Google Search grounding (free daily allowance?),
  OpenAI web-search tool per-call fee + tokens. Write the numbers into the benchmark config.
- Benchmark runner must estimate cost per call and **stop before exceeding $1** (plus log actual usage).
- Likely shape: ~30 dev + ~15 held-out cases; variants A (production pipeline, local, real providers),
  B (Gemini Flash, no search), C (Gemini grounded search), D (AI-directed Serper + Gemini synthesis),
  E (hybrid); OpenAI web search on a small sample only (it's the most expensive per call).
- Reuse cached Serper results across variants where the query is identical.
- Score with a written rubric (usefulness and correctness scored separately); a cheap evaluator model only if
  budget remains, otherwise manual review of the small set.

## Suggested first steps in the new chat
1. Confirm the computer link works (`.env.local` present; never print it).
2. Check `SMART_LOOKUP_DIAGNOSTIC_AUDIT` and export whatever diagnostics remain (outside the repo).
3. Trace 5–10 failed queries end to end through the current code (local run with real providers, within budget),
   recording where useful AI output was discarded (identity gates, normalization, presentation).
4. Build the eval dataset (anonymized/synthetic in repo; real queries stay local), then run the capped benchmark.
5. Only then design and implement V2 behind a flag.
