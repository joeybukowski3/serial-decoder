# Smart Lookup V2 — design (2026-12-09)

Basis: benchmark run 1 (variant E: 42/45 useful, 0 confident errors, $0.0023 per paid lookup) vs production (16/45).

## Goals
1. Most accurate answer the evidence supports; never a confident wrong identity.
2. Lowest cost per *useful* answer: answer for free whenever possible, pay once per real question.
3. Bad or abusive input never reaches a paid provider, and total spend has a hard daily ceiling.

## Request flow (one paid lookup at most, usually ~$0.002)
```
input ─▶ 0. Gate (free) ─▶ 1. Free answers ─▶ 2. Cache ─▶ 3. Quota/budget ─▶ 4. Research ─▶ 5. Check claims ─▶ 6. Escalate? ─▶ answer
            │ reject/guide      │ decoder, local DB    │ hit = free      │ over = free guidance   │ Serper+Gemini        │ rule-based          │ OpenAI, rare
```

### 0. Input gate — free, deterministic, runs before anything else
Answer instantly with a short guidance card (no provider, no quota charge, negative-cached 24 h) when the input is:
- empty, <3 characters, >200 characters, or a URL / email / phone number;
- keyboard mash or a repeated character (low character variety, no vowel and digit pattern of a real code);
- digits only, 12+ long, with no brand or product word (barcodes, tracking numbers, GS1 strings without a brand);
- clearly not a product (profanity, prompt-injection phrases like "ignore previous instructions", code, long prose);
- a question with no product at all ("is this discontinued?", "specs of this appliance?") → targeted "what's the
  model number and where to find it" card, written per question type. Benchmark: the paid variants scored the same on these
  as a free card would.
Single alphanumeric codes with no brand are **not** gated: they can't be told apart from bare model numbers
(bare model numbers made up mostly of letters and digits were identified by research in the benchmark). Only digit-only strings are.

### 1. Free answers (existing deterministic code, kept)
- Brand + serial with a documented date format (Carrier, Goodman, Lennox, Trane, A. O. Smith, Rheem, …) → existing
  serial decoder / `decodeHvacSerial`. Production failed these (0/3) even though the decoder exists; V2 calls it first.
- Exact model in the local model-age DB or verified evidence store → answer from it.
- These are shown as "decoded" or "from our database", never "AI research".

### 2. Cache (new key space `smart-v2:`)
- Key = normalized query (case, spaces, dashes folded). Hits are free and never count toward quota.
- Cache only answers with result state confirmed / likely / product family **and** at least one retrieved source:
  90 days. "Insufficient evidence" answers: 24 h. Errors: never cached (fixes the repeat-failure problem in the audit).
- Store the retrieved sources with the answer so a cached answer carries the same evidence.

### 3. Quota and spend ceiling (reuse existing pieces, turn enforcement on for V2 only)
| Control | Existing? | V2 setting (env-configurable) |
|---|---|---|
| Per-IP burst limit | yes, 15/min | 6/min for paid V2 lookups |
| Per visitor/IP daily paid lookups | yes, shadow only (`QUOTA_*`, `QUOTA_IP_DAILY`) | **enforce**: 15/day anonymous visitor, 30/day per IP |
| Same query repeated | 10-min retry dedupe | served from cache; "Retry" bypasses cache at most once per query per day |
| Global daily paid lookups | yes (`reserveProviderBudget`) | keep, 500/day |
| **Global daily $ ceiling** | no | new Redis counter of estimated $ per UTC day; default $2/day; over it → free guidance only |
| OpenAI escalations | no | 25/day global, 2/day per IP |
| Fail closed if Redis is down | yes | keep for paid paths |
When a limit is hit the user still gets the free answer (gate card, decoder, cache) and a plain message, never an error page.
Optional later: Cloudflare Turnstile (free) only after an IP passes 10 paid lookups in a day.

### 4. Research (variant E, tightened)
1. Search Serper with the user's original text first (no planning call). Benchmark: the plan step mostly reproduced the input.
2. If fewer than 3 relevant results: one Gemini planning call (cheap, ~$0.0003) → one reformulated Serper query
   (brand spelling fixes, model-vs-serial split, 0↔O, i↔1). Max 2 Serper queries.
3. One synthesis call to Gemini 3.5 Flash-Lite with: original query, parser hints marked "may be wrong", retrieved
   results. JSON mode with schema; one retry on parse failure (fixes the 2 parse errors seen in D).
4. Second pass (Dec 2026): if the checked answer is still insufficient_evidence and step 2 did not run, one more
   planning call → one reformulated Serper query → one more synthesis over both result sets (new results first, up to 14).
   It replaces the first answer only if it is no longer insufficient_evidence; the same claim checks apply, so citations
   still come only from retrieved links. About $0.004 when it runs, only while today's spend is under the ceiling.
   `SMART_LOOKUP_V2_SECOND_PASS=off` turns it off. Reason: in GA4 for Dec 10–13, 18 of 38 V2 lookups ended
   insufficient_evidence, all without a brand (so escalation never ran) and all after a single search.
Output schema (as in the benchmark): answer, result_state, identification, facts[] with status and source_url,
uncertainty, next_step.

Diagnostics: every V2 response and the `smart_v2_lookup` log line carry `input_shape` (`mac-address`, `digits-only`,
`code-only`, `code-words`, `brand-code`, `brand-words`, `words-only`; never the text itself); research answers also carry
`search_hits` (results the answer was based on). Both go to GA4 on `smart_lookup_complete`.

### 5. Claim checks (rule-based, replaces the all-or-nothing identity gate)
- A `source_url` not among the retrieved links is removed and the fact is downgraded to "estimated".
- "verified" with no source → "estimated".
- Input echo: if product_name/model just repeats the input with no brand or type, identification is blanked.
- Conflict check (keeps the protection that blocked the bridal-hair-piece and Mercedes-radar answers): if the user named
  a category or brand and the identified product clearly contradicts it, drop the identification and show the answer
  as "insufficient evidence" with the candidates listed. Never reject for display-name differences.
- Year is optional. An identification without a date is a success.

### 6. Escalation to OpenAI (rare)
Only when: result is insufficient_evidence or multiple_candidates **and** a brand is known (typed or identified)
**and** the input has a model-like token **and** the escalation caps allow it. gpt-5.4-mini + web_search, ~$0.03. Benchmark: 6/6 correct on hard cases.
Estimated use: under 5% of paid lookups.

### 7. Production-year follow-up (cheap, cited)
Only when the result is confirmed_product/likely_product, names a model (with a brand or product name) and has no dated
fact, and today's spend stays under the ceiling: one Serper query (`"<brand> <model>" release date introduced year`) and
one small Gemini pick of a result number + start/end year. Code keeps the year only if the cited result was retrieved
and its own title/snippet contains the model and every year (1950–this year, start ≤ end); it is then added as a
verified `release_period` fact with its source. Otherwise nothing is added. About $0.0014 when it runs.
`SMART_LOOKUP_V2_YEAR_FOLLOWUP=off` turns it off.

## Expected cost
- Paid lookup: Serper $0.001 + synthesis ~$0.001 (+ planning/second query on ~30%) ≈ **$0.0023**.
- With the free gate, decoder and cache absorbing an estimated 30–40% of requests: ≈ $0.0015 per request on average.
- At current traffic (~100 Smart Lookups/week): about $0.20/week. Worst-case abuse is capped by the $2/day ceiling.

## Presentation
Analytics: V2 results send the existing `smart_lookup_complete` event with `route_mode=v2` and
`outcome_reason` like `v2-research-confirmed_product`, `v2-card-number-only` or `v2-limit-visitor-daily`.

Render from result_state: direct answer first, then identification (if any), facts with "Verified · source" /
"Estimated" labels, uncertainty, one next step, sources. Hide empty fields. Never label an input echo as identified.

## Rollout
- `SMART_LOOKUP_V2=off|shadow|on` plus `?v2=1` for preview; routed inside `api/age-lookup.js` (no new function, 12-function limit).
- New code in `lib/smart-lookup/v2/` (gate, research, claims, cache, spend). Existing pipeline untouched as the control and rollback.
- Shadow mode (later): run V2 after the production answer, capped by the same $ ceiling, and log both.
- Gate: V2 must beat production on the held-out set and keep 0 confident wrong identities before `on`.
- Ask Joey before merging to main.

## Limit reached → contact
When a visitor or network reaches its daily paid-lookup limit, the answer says so and links to
`/contact.html?topic=usage-increase`, which preselects "Smart Lookup Usage Increase" and prefills the message.
Requests for more usage arrive through the existing contact form email.

## Settings (env vars)
| Var | Default |
|---|---|
| `SMART_LOOKUP_V2` | off (`preview` = only `?v2=1` sessions, `on` = everyone) |
| `SMART_LOOKUP_V2_VISITOR_DAILY` / `_IP_DAILY` | 15 / 30 paid lookups |
| `SMART_LOOKUP_V2_BURST_PER_MINUTE` | 6 |
| `SMART_LOOKUP_V2_DAILY_USD` | 2 |
| `SMART_LOOKUP_V2_OPENAI` | on (needs `OPENAI_API_KEY`); `off` disables escalation |
| `SMART_LOOKUP_V2_OPENAI_MODEL` / `_GEMINI_MODEL` | gpt-5.4-mini / gemini-3.5-flash-lite |
| `SMART_LOOKUP_V2_ESCALATION_DAILY` / `_ESCALATION_IP_DAILY` | 25 / 2 |
| `SMART_LOOKUP_V2_CACHE_TTL_SECONDS` | 7776000 (90 days) |
| `SMART_LOOKUP_V2_SECOND_PASS` | on; `off` disables the second search on insufficient answers |
