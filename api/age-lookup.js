import { buildSmartAgeCacheKey, chooseSmartAgeTtl, hashCanonicalQuery, matchesSmartAgeCacheRequest, prepareResultForCache } from '../lib/smart-lookup/cache.js';
import { hasCachedExactModelEvidence, isSmartAgeProductCompatible, matchesOnlyByFormatting, withoutYearClaims, withoutYearSentences } from '../lib/smart-lookup/age-identity.js';
import { providerAttemptCountFromMetadata, recordProviderAttemptMetrics, reserveGuidanceBudget, reserveProviderBudget } from '../lib/smart-lookup/budget.js';
import { chooseSmartLookupRoute, ROUTE_MODES } from '../lib/smart-lookup/route-mode.js';
import { buildGeneralGuidance } from '../lib/smart-lookup/guidance.js';
import { callGuidanceProvider, getGuidanceModel, isGuidanceEnrichmentEnabled } from '../lib/smart-lookup/guidance-provider.js';
import { classifySmartOutcome } from '../lib/smart-lookup/outcome.js';
import { shouldUseV2 } from '../lib/smart-lookup/v2/config.js';
import { handleSmartLookupV2 } from '../lib/smart-lookup/v2/handler.js';
import { buildOutcomeCounterEntries } from '../lib/smart-lookup/outcome-counters.js';
import { sharedEvidenceToSmartLookupInput } from '../lib/model-evidence/adapters.js';
import { lookupModelEvidence } from '../lib/model-evidence/service.js';
import {
  isShadowModeEnabled,
  observeSmartLookupShadow,
  startShadowTask,
} from '../lib/model-evidence/shadow.js';
import { createDeadline, isTimeoutError } from '../lib/smart-lookup/deadline.js';
import { applyEraHints, decodeHvacSerial, findLocalModelAgeResult, findVerifiedExactEvidenceRecord } from '../lib/smart-lookup/age-legacy.js';
import { classifySmartLookupQuery, getVerifiedModelKey, normalizeSmartLookupNotes, normalizeWhitespace, SMART_LOOKUP_NOTES_MAX_LENGTH } from '../lib/smart-lookup/normalize.js';
import {
  callGeminiAgeProvider,
  callSmartLookupAgeProviderGroqOnly,
  GEMINI_AGE_MODEL,
  callSmartLookupGroundedAgeProvider,
  getSmartLookupProviderMetadata,
  isGroundedAgeEnabled,
  SmartLookupProviderError,
} from '../lib/smart-lookup/provider.js';
import {
  callSmartLookupOpenAiAgeProvider,
  getOpenAiSmartLookupModel,
  isOpenAiSmartLookupEnabled,
} from '../lib/smart-lookup/openai-provider.js';
import { callSmartLookupXaiAgeProvider, getXaiSmartLookupModel, isXaiSmartLookupEnabled } from '../lib/smart-lookup/xai-provider.js';
import { heavyProviderStageBudgetMs } from '../lib/smart-lookup/heavy-provider-budget.js';
import {
  buildGeminiSearchPrompt,
  callGeminiSearchProvider,
  GeminiSearchProviderError,
} from '../lib/smart-lookup/gemini-search-provider.js';
import { LIFECYCLE_PROVENANCE, LIFECYCLE_RESEARCH_PROMPT } from '../lib/smart-lookup/lifecycle.js';
// Shared with Serial Refinement so both features enable, and address, the
// native research provider through one definition.
import {
  NATIVE_MODEL_RESEARCH_MODEL,
  isNativeModelResearchEnabled,
} from '../lib/model-evidence/native-model-research.js';
import {
  createSmartLookupTimings,
  createUnavailableSmartAgeResult,
  normalizeCachedSmartAgeResult,
  normalizeSmartAgeResult,
  SmartLookupValidationError,
} from '../lib/smart-lookup/result-schema.js';
import {
  boundedRateLimit,
  boundedRedisGet,
  boundedRedisSet,
  createProviderRateLimiter,
  createRedisClient,
  getClientIp,
} from '../lib/smart-lookup/redis.js';
import { buildDeterministicBroadResult, buildExactModelReserveResult } from '../lib/smart-lookup/static-results.js';
import { createRequestId, logSmartLookup, routeDecisionCounterEntries, routeDecisionTelemetryFields } from '../lib/smart-lookup/telemetry.js';
import {
  classifyProviderFailure,
  createAttemptRecorder,
  getActiveAttemptRecorder,
  isProviderRateLimitError,
  runWithAttemptRecorder,
  withAttemptAccounting,
} from '../lib/smart-lookup/provider-attempts.js';
import { recordProviderUsage, recordUsageEvent, recordUsageEventCounts } from '../lib/smart-lookup/provider-usage.js';
import { auditEnabled, createDiagnosticAudit } from '../lib/smart-lookup/diagnostic-audit.js';
import { handleDiagnosticAuditAck, isDiagnosticAuditAck } from '../lib/smart-lookup/diagnostic-ack.js';
import { createGeminiCooldown } from '../lib/smart-lookup/gemini-cooldown.js';
import { createQuotaMeter } from '../lib/quota/meter.js';
import { containsIdentifier, isRetrievalFirstEligible, retrievalFirstLookup, retrievalFirstResponseInput, retrievalFirstSerperTimeoutMs } from '../lib/smart-lookup/retrieval-first.js';

const TOTAL_BUDGET_MS = 15000;
const PROVIDER_BUDGET_MS = 6500;
const REDIS_PHASE_BUDGET_MS = 500;
const REDIS_CALL_BUDGET_MS = 250;
const CACHE_WRITE_BUDGET_MS = 175;
const PROVIDER_RATE_LIMIT_REQUESTS = 15;
// Grounded search is bounded below the full PROVIDER_BUDGET_MS ceiling so a
// genuine reserve remains, inside the SAME route deadline, for a bounded
// ungrounded fallback if grounding times out. The total deadline never
// changes and no fresh timeout chain is started.
const GROUNDED_STAGE_BUDGET_MS = 4200;
const GROUNDED_FALLBACK_MIN_REMAINING_MS = 1200;
const GROUNDED_FALLBACK_RESERVE_MS = 300;
const NATIVE_GEMINI_SEARCH_RESULT = Symbol('native-gemini-search-result');
const RETRIEVAL_FIRST_RESULT = Symbol('retrieval-first-result');

const isNativeGeminiSearchEnabled = isNativeModelResearchEnabled;

function nativePrecisionMapping(precision) {
  return ({
    individual_unit: {
      querySpecificity: 'exact-model', specificityLevel: 'specific', precisionLevel: 'exact',
      contextLevel: 'exact-model', estimateBasis: 'manufacturing-label',
    },
    exact_model: {
      querySpecificity: 'exact-model', specificityLevel: 'specific', precisionLevel: 'exact',
      contextLevel: 'exact-model', estimateBasis: 'model-introduction',
    },
    model_line: {
      querySpecificity: 'model-line', specificityLevel: 'partial', precisionLevel: 'model-line-range',
      contextLevel: 'model-line', estimateBasis: 'model-line-generation',
    },
    generation: {
      querySpecificity: 'model-line', specificityLevel: 'partial', precisionLevel: 'narrow-range',
      contextLevel: 'model-line', estimateBasis: 'model-line-generation',
    },
    product_family: {
      querySpecificity: 'product-family', specificityLevel: 'partial', precisionLevel: 'family-range',
      contextLevel: 'product-family', estimateBasis: 'product-family-introduction',
    },
    category_era: {
      querySpecificity: 'brand-category', specificityLevel: 'brand-only', precisionLevel: 'broad-range',
      contextLevel: 'category-history', estimateBasis: 'category-era',
    },
  })[precision];
}

function nativeGroundingSources(sources) {
  return (Array.isArray(sources) ? sources : []).map((source) => {
    let domain = '';
    try { domain = new URL(source.url).hostname; } catch (_) {}
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(source.title || '')) domain = source.title.toLowerCase();
    return { title: source.title, domain, uri: source.url,
      ...(source.evidenceText?.length ? { evidenceText: source.evidenceText } : {}) };
  });
}

// Only what the provider itself said about identity and dating. Normalization
// writes the request's own model back into the result, so identity must be
// judged on this payload first -- never on the normalized result alone.
function nativeProviderIdentityPayload(nativeResult) {
  const range = nativeResult.estimatedRange || {};
  const hasRange = Number.isInteger(range.startYear) || Number.isInteger(range.endYear);
  return {
    brand: nativeResult.brand,
    model: nativeResult.model,
    likelyProduct: nativeResult.product,
    displayName: nativeResult.product,
    bestEstimateYear: nativeResult.bestEstimateYear,
    ...(hasRange ? { estimatedRange: { start: range.startYear, end: range.endYear } } : {}),
    endOfRetailAvailability: nativeResult.endOfRetailAvailability,
    endOfManufacturerSupport: nativeResult.endOfManufacturerSupport,
  };
}

// A punctuation-only match ("WF-7200" for "WF7200") makes the provider's
// identity compatible, but it is not evidence that the product exists. Its
// dated claims are kept only when independent text names the code: a cited
// page's own title or URL, or the title/snippet of a row retrieval-first
// already fetched. A source's evidenceText is a slice of the provider's own
// answer, so it never counts, and a search-results page only echoes the query.
// Each field is checked alone so two adjacent fields cannot spell the code.
const SEARCH_PAGE_PATH = /(?:^|\/)(?:s|sch|search[^/]*)(?:\/|$)/i;
const SEARCH_PAGE_PARAMS = ['q', 'k', '_nkw', 'query', 'keyword', 'keywords', 'search', 'searchterm', 'st'];

function isSearchPageUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  let url;
  try { url = new URL(value); } catch (_) { return false; }
  return SEARCH_PAGE_PATH.test(url.pathname)
    || [...url.searchParams.keys()].some((key) => SEARCH_PAGE_PARAMS.includes(key.toLowerCase()));
}

function textsNameIdentifier(texts, identifier) {
  return texts.some((text) => typeof text === 'string' && containsIdentifier(text, identifier));
}

function hasUnsupportedFormattingOnlyMatch(payload, queryInfo, sources, retrievedRows = []) {
  const identifier = queryInfo.modelIdentity || queryInfo.model;
  return matchesOnlyByFormatting(payload, queryInfo)
    && !(Array.isArray(sources) ? sources : []).some((source) => source
      && !isSearchPageUrl(source.url || source.uri)
      && textsNameIdentifier([source.title, source.url, source.uri], identifier))
    && !retrievedRows.some((row) => row && !isSearchPageUrl(row.url)
      && textsNameIdentifier([row.title, row.snippet], identifier));
}

function withoutNativeYearClaims(nativeResult) {
  return { ...nativeResult, bestEstimateYear: null, estimatedRange: null, isIndividualUnitDate: false,
    endOfRetailAvailability: null, endOfManufacturerSupport: null, confidence: 'low',
    summary: withoutYearSentences(nativeResult.summary), estimateBasis: withoutYearSentences(nativeResult.estimateBasis),
    caveats: withoutYearSentences(nativeResult.caveats) };
}

function mapNativeGeminiSearchResult(nativeResult, queryInfo, options = {}) {
  const mapping = nativePrecisionMapping(nativeResult.precision);
  const range = nativeResult.estimatedRange || {};
  const hasCompleteRange = Number.isInteger(range.startYear) && Number.isInteger(range.endYear);
  const groundedSources = nativeGroundingSources(nativeResult.sources);
  const bestEstimateYear = nativeResult.bestEstimateYear;
  // Open-ended timing ("introduced 2015, still produced") arrives as a start
  // year with no end and often no best estimate. The start year is the same
  // value the normalizer reports as bestEstimateYear, so it anchors the
  // precision-specific introduction fields instead of being discarded.
  // Never used for an individual-unit date, which needs an explicit best year.
  const anchorYear = bestEstimateYear ?? (Number.isInteger(range.startYear) ? range.startYear : null);
  const isIndividualUnitDate = nativeResult.isIndividualUnitDate === true;
  const raw = {
    brand: nativeResult.brand,
    model: nativeResult.model,
    category: nativeResult.category,
    itemCategory: nativeResult.category,
    likelyProduct: nativeResult.product,
    displayName: nativeResult.product,
    specificityLevel: mapping.specificityLevel,
    querySpecificity: mapping.querySpecificity,
    precisionLevel: mapping.precisionLevel,
    confidence: nativeResult.confidence,
    confidenceLevel: nativeResult.confidence,
    identityConfidence: nativeResult.confidence,
    timingConfidence: nativeResult.confidence,
    contextLevel: mapping.contextLevel,
    estimateBasis: hasCompleteRange && nativeResult.precision === 'exact_model'
      ? 'production-range'
      : mapping.estimateBasis,
    bestEstimateYear,
    estimatedRange: {
      start: range.startYear,
      end: range.endYear,
      current: Number.isInteger(range.startYear) && !Number.isInteger(range.endYear),
      basis: mapping.estimateBasis,
    },
    productionRange: hasCompleteRange
      ? { start: range.startYear, end: range.endYear, basis: mapping.estimateBasis }
      : null,
    summary: nativeResult.summary,
    notes: nativeResult.estimateBasis,
    caveats: nativeResult.caveats,
    endOfRetailAvailability: nativeResult.endOfRetailAvailability,
    endOfManufacturerSupport: nativeResult.endOfManufacturerSupport,
    serialNeededForExactUnitDate: !isIndividualUnitDate,
  };

  if (isIndividualUnitDate) {
    raw.individualManufactureYear = bestEstimateYear;
    raw.estimatedYear = bestEstimateYear;
    raw.estimatedYearType = 'individual-manufacture';
  } else if (nativeResult.precision === 'model_line' || nativeResult.precision === 'generation') {
    raw.lineIntroductionYear = anchorYear;
    raw.modelLineRange = raw.estimatedRange;
  } else if (nativeResult.precision === 'product_family') {
    raw.familyIntroductionYear = anchorYear;
    raw.familyRange = raw.estimatedRange;
  } else if (nativeResult.precision === 'category_era') {
    raw.categoryEntryYear = anchorYear;
  } else {
    raw.introductionYear = anchorYear;
  }

  const nativeQueryInfo = {
    ...queryInfo,
    brand: nativeResult.brand || queryInfo.brand,
    specificityLevel: mapping.specificityLevel,
    querySpecificity: mapping.querySpecificity,
    modelIdentity: mapping.querySpecificity === 'exact-model' ? nativeResult.model : queryInfo.modelIdentity,
    exactModel: mapping.querySpecificity === 'exact-model' ? nativeResult.model : queryInfo.exactModel,
  };
  return normalizeSmartAgeResult(raw, {
    queryInfo: nativeQueryInfo,
    source: 'gemini',
    originSource: 'gemini',
    evidenceSource: groundedSources.length ? 'gemini-grounded' : 'gemini-ungrounded',
    groundedSources,
    webSearchUsed: groundedSources.length > 0,
    retrievedAt: groundedSources.length ? new Date().toISOString() : null,
    cacheStatus: options.cacheStatus,
    providerAttempted: true,
    fallbackUsed: false,
    timings: options.timings,
    currentYear: options.currentYear,
    allowIndividualManufactureYear: isIndividualUnitDate,
  });
}

// Which bucket a request that never reached a paid provider falls into, for the
// daily traffic counters (local / cache / deterministic answers are unlimited
// and never touch a quota counter).
function classifyLookupOutcome(payload, statusCode) {
  if (!payload || statusCode === 400 || statusCode === 405) return null;
  // Cheap ungrounded guidance is its own bucket: it is neither a free local
  // answer nor a metered AI research lookup.
  if (payload.routeMode === ROUTE_MODES.GENERAL_GUIDANCE) return 'guidance';
  if (payload.source === 'local-db' || payload.source === 'decoder-verified' || payload.evidenceSource === 'local-db') return 'local';
  if (payload.source === 'cache' || payload.cacheStatus === 'hit') return 'cache';
  if (payload.source === 'static' || payload.evidenceSource === 'heuristic'
    || String(payload.fallbackKind || '').startsWith('deterministic-')) return 'deterministic';
  return 'other';
}

// Shown only when enforcement is switched on (SMART_LOOKUP_QUOTA_ENFORCE). It
// deliberately names only AI-assisted lookups: serial decoding is not limited.
const AI_QUOTA_NOTE = 'You have used the AI-assisted Smart Lookup allowance for now. Serial number decoding and previously found results are still available.';

// Failures where paid research was refused for capacity/safety reasons rather
// than attempted: the user is told to retry later and no provider call ran.
const CAPACITY_ERROR_CODES = new Set([
  'GLOBAL_BUDGET_EXHAUSTED',
  'BUDGET_STORE_UNAVAILABLE',
  'RATE_LIMIT_STORE_UNAVAILABLE',
]);

function validateRequestBody(body) {
  const query = normalizeWhitespace(body?.query);
  const notes = normalizeSmartLookupNotes(body?.notes);
  if (!query) return { error: 'MISSING_QUERY' };
  if (query.length > 200) return { error: 'QUERY_TOO_LONG' };
  if (notes.length > SMART_LOOKUP_NOTES_MAX_LENGTH) return { error: 'NOTES_TOO_LONG' };
  // A Retry asks for fresh research instead of a short-lived cached answer.
  return { value: { query, notes, retry: body?.retry === true } };
}

function normalizeLegacyResult(raw, queryInfo, options = {}) {
  const source = options.source || 'fallback';
  const copy = { ...raw };
  if (copy.estimatedYear && !copy.estimatedYearType) {
    copy.estimatedYearType = options.allowIndividualManufactureYear
      ? 'individual-manufacture'
      : 'model-introduction';
  }
  if (options.allowIndividualManufactureYear && copy.estimatedYear && copy.individualManufactureYear == null) {
    copy.individualManufactureYear = copy.estimatedYear;
  }
  return normalizeSmartAgeResult(copy, {
    queryInfo,
    source,
    originSource: source,
    evidenceSource: options.evidenceSource || 'none',
    cacheStatus: options.cacheStatus || 'bypass',
    providerAttempted: Boolean(options.providerAttempted),
    fallbackUsed: Boolean(options.fallbackUsed),
    timings: options.timings,
    errorCode: options.errorCode || null,
    allowIndividualManufactureYear: Boolean(options.allowIndividualManufactureYear),
    allowSerialEvidence: Boolean(options.allowSerialEvidence),
    currentYear: options.currentYear,
  });
}

function buildVerifiedResult(record, queryInfo, timings) {
  const year = Number(record?.estimatedYear || record?.yearStart || record?.yearEnd);
  const productionRange = Number.isInteger(year)
    ? { start: year, end: year, basis: 'user-verified-serial-example' }
    : null;
  return normalizeSmartAgeResult({
    brand: record?.brand || queryInfo.brand,
    model: record?.model || queryInfo.modelIdentity,
    category: record?.category || null,
    specificityLevel: 'specific',
    productionRange,
    notes: record?.notes || 'A prior serial decode confirms that this exact model existed in the recorded year; it does not establish the manufacture date of another unit.',
    refinementSuggestion: 'Use the physical unit serial number to determine an individual manufacture date.',
    evidence: [{
      detail: 'Exact model observed in a prior successful serial-number decode.',
      source: 'Decode My Item user-verified serial record',
    }],
  }, {
    queryInfo,
    source: 'decoder-verified',
    originSource: 'decoder-verified',
    evidenceSource: 'user-verified',
    cacheStatus: 'bypass',
    providerAttempted: false,
    timings,
  });
}

function finalizeTimings(result, timings, deadline) {
  timings.totalMs = deadline.elapsedMs();
  result.timings = { ...timings };
  return result;
}

// Same classification the browser reports to GA4, so logs, counters and GA agree.
function outcomeTelemetryFields(result) {
  if (!result) return {};
  const outcome = classifySmartOutcome(result);
  return { resultStatus: outcome.resultStatus, outcomeReason: outcome.outcomeReason, yearSignal: outcome.yearSignal };
}

function logResult(logger, requestId, queryInfo, result, extra = {}) {
  const grounded = extra.groundedTelemetry || {};
  const routing = extra.routingTelemetry || {};
  logSmartLookup(logger, {
    event: 'smart_age_lookup',
    requestId,
    canonicalQuery: queryInfo.canonicalQuery,
    specificityLevel: queryInfo.specificityLevel,
    source: result?.source,
    evidenceSource: result?.evidenceSource,
    cacheStatus: result?.cacheStatus,
    providerAttempted: result?.providerAttempted,
    fallbackUsed: result?.fallbackUsed,
    timeoutStage: extra.timeoutStage || null,
    errorCode: result?.errorCode,
    routeType: 'age',
    identityLevel: queryInfo?.querySpecificity || null,
    providerEligible: queryInfo?.providerEligible,
    groundedEligible: queryInfo?.groundedEligible,
    localEvidenceHit: result?.source === 'local-db' || result?.source === 'decoder-verified',
    remainingMsAfterGrounded: extra.remainingMsAfterGrounded ?? grounded.remainingMsAfterGrounded ?? null,
    inFlightShared: extra.inFlightShared ?? null,
    deterministicFallbackUsed: typeof result?.fallbackKind === 'string'
      ? result.fallbackKind.startsWith('deterministic-')
      : null,
    resultEvidenceType: result?.evidenceSource || null,
    grounded: result?.evidenceSource === 'gemini-grounded',
    groundedSourceCount: Array.isArray(result?.sources) ? result.sources.length : 0,
    groundedAttempted: grounded.attempted || false,
    groundedSucceeded: grounded.succeeded || false,
    groundedFailureCode: grounded.failureCode || null,
    groundedDurationMs: grounded.durationMs ?? null,
    fallbackAttempted: grounded.fallbackAttempted || false,
    fallbackProvider: grounded.fallbackProvider || null,
    fallbackSucceeded: grounded.fallbackSucceeded ?? null,
    fallbackDurationMs: grounded.fallbackDurationMs ?? null,
    budgetStatus: extra.budgetStatus || result?.budgetStatus || null,
    logicalLookupCount: extra.logicalLookupCount ?? result?.logicalLookupCount ?? null,
    actualProviderAttemptCount: extra.actualProviderAttemptCount ?? result?.actualProviderAttemptCount ?? null,
    sharedEvidenceAttempted: routing.sharedEvidenceAttempted || false,
    sharedEvidenceAccepted: routing.sharedEvidenceAccepted || false,
    sharedEvidenceFailureCode: routing.sharedEvidenceFailureCode || null,
    sharedEvidenceDurationMs: routing.sharedEvidenceDurationMs ?? null,
    retrievalFirstAttempted: routing.retrievalFirstAttempted || false,
    retrievalFirstSucceeded: routing.retrievalFirstSucceeded || false,
    retrievalFirstPrimaryQuality: routing.retrievalFirstPrimaryQuality || null,
    retrievalFirstSecondaryUsed: routing.retrievalFirstSecondaryUsed || false,
    retrievalFirstSerperRequests: routing.retrievalFirstSerperRequests ?? 0,
    retrievalFirstGeminiRequests: routing.retrievalFirstGeminiRequests ?? 0,
    retrievalFirstFailureReason: routing.retrievalFirstFailureReason || null,
    retrievalFirstIdentityAnchor: routing.retrievalFirstIdentityAnchor || null,
    retrievalFirstLatencyMs: routing.retrievalFirstLatencyMs ?? null,
    serperDurationMs: routing.serperDurationMs ?? null,
    geminiDurationMs: routing.geminiDurationMs ?? null,
    heavyProviderSelected: routing.heavyProviderSelected || null,
    heavyProviderAttempted: routing.heavyProviderAttempted || false,
    heavyProviderDurationMs: routing.heavyProviderDurationMs ?? null,
    secondaryHeavyProviderSkipped: routing.secondaryHeavyProviderSkipped || false,
    estimateBasis: result?.estimateBasis || null,
    estimatePrecision: result?.precisionLevel || null,
    ...outcomeTelemetryFields(result),
    routeMode: result?.routeMode || null,
    isRetry: routing.isRetry,
    retryBypassedCache: routing.retryBypassedCache,
    guidanceEnrichment: routing.guidanceEnrichment || null,
    guidanceFailureCode: routing.guidanceFailureCode || null,
    guidanceModel: routing.guidanceModel || null,
    ...attemptTelemetryFields(),
    ...(getActiveAttemptRecorder()?.telemetryExtras() || {}),
    geminiCooldownActive: extra.geminiCooldownActive,
    timings: result?.timings,
  });
}

// Per-request provider-attempt roll-up for the request log line (calls per
// logical lookup, 429s, fallbacks, models, tokens). Only counts/categories.
function attemptTelemetryFields() {
  const recorder = getActiveAttemptRecorder();
  if (!recorder) return {};
  const summary = recorder.summary();
  return {
    route: recorder.route,
    providerAttemptCount: recorder.totalCount(),
    geminiAttemptCount: summary.geminiAttemptCount,
    groqAttemptCount: summary.groqAttemptCount,
    otherProviderAttemptCount: summary.otherAttemptCount,
    providerRateLimitCount: summary.providerRateLimitCount,
    fallbackAttemptCount: summary.fallbackAttemptCount,
    attemptModels: summary.attemptModels,
    inputTokens: summary.inputTokens,
    outputTokens: summary.outputTokens,
    thinkingTokens: summary.thinkingTokens,
    groundedAttemptCount: summary.groundedAttemptCount,
    providerSearchQueryCount: summary.searchQueryCount,
  };
}

function recordSharedProviderAttempts(providerPromise, recordAttempts, redis, kind, attempts, deadline, options = {}) {
  if (!attempts) return Promise.resolve({ actualProviderAttemptCount: 0 });
  if (!providerPromise.__smartAttemptMetricsPromise) {
    providerPromise.__smartAttemptMetricsPromise = recordAttempts(redis, kind, attempts, deadline, options);
  }
  return providerPromise.__smartAttemptMetricsPromise;
}

export function createAgeLookupHandler(dependencies = {}) {
  const localLookup = dependencies.localLookup || findLocalModelAgeResult;
  const providerLookup = dependencies.providerLookup || callGeminiAgeProvider;
  const groundedProviderLookup = dependencies.groundedProviderLookup || callSmartLookupGroundedAgeProvider;
  const nativeGeminiSearchLookup = dependencies.nativeGeminiSearchLookup || callGeminiSearchProvider;
  const retrievalLookup = dependencies.retrievalFirstLookup || retrievalFirstLookup;
  const retrievalFirstEnabled = dependencies.retrievalFirstEnabled
    ?? ['1', 'true', 'yes', 'on'].includes(String((dependencies.env || process.env).SMART_LOOKUP_RETRIEVAL_FIRST_ENABLED || '').trim().toLowerCase());
  // OpenAI is the default heavyweight provider; xAI can be selected directly.
  // The normal route never chains one after the other.
  const openAiProviderLookup = dependencies.openAiProviderLookup || callSmartLookupOpenAiAgeProvider;
  const xaiProviderLookup = dependencies.xaiProviderLookup || callSmartLookupXaiAgeProvider;
  const modelEvidenceLookup = dependencies.modelEvidenceLookup || lookupModelEvidence;
  const sharedEvidenceEnabled = dependencies.sharedEvidenceEnabled
    ?? dependencies.sharedExactEnabled
    ?? ['1', 'true', 'yes', 'on'].includes(
      String((dependencies.env || process.env).SMART_LOOKUP_SHARED_MODEL_EVIDENCE_ENABLED || '')
        .trim()
        .toLowerCase(),
    );
  const sharedEvidenceShadowEnabled = dependencies.sharedEvidenceShadowEnabled
    ?? isShadowModeEnabled(
      (dependencies.env || process.env).SMART_LOOKUP_SHARED_MODEL_EVIDENCE_SHADOW_ENABLED,
    );
  const openAiEnabled = dependencies.openAiEnabled
    ?? (isOpenAiSmartLookupEnabled(dependencies.env || process.env)
      && Boolean((dependencies.env || process.env).OPENAI_API_KEY));
  const xaiEnabled = dependencies.xaiEnabled
    ?? (isXaiSmartLookupEnabled(dependencies.env || process.env)
      && Boolean((dependencies.env || process.env).XAI_API_KEY));
  const groundedEnabled = dependencies.groundedEnabled ?? isGroundedAgeEnabled(dependencies.env);
  const nativeGeminiSearchEnabled = dependencies.nativeGeminiSearchEnabled
    ?? isNativeGeminiSearchEnabled(dependencies.env || process.env);
  const reserveBudget = dependencies.reserveProviderBudget || reserveProviderBudget;
  const recordAttempts = dependencies.recordProviderAttemptMetrics || recordProviderAttemptMetrics;
  const redisFactory = dependencies.redisFactory || createRedisClient;
  const rateLimiterFactory = dependencies.rateLimiterFactory || ((redis) => createProviderRateLimiter(redis, {
    requests: PROVIDER_RATE_LIMIT_REQUESTS,
    window: '1 m',
    prefix: 'smart-age-provider-v2',
  }));
  const logger = dependencies.logger || console;
  const now = dependencies.now || Date.now;
  const totalBudgetMs = dependencies.totalBudgetMs || TOTAL_BUDGET_MS;
  const providerBudgetMs = dependencies.providerBudgetMs || PROVIDER_BUDGET_MS;
  const groundedStageBudgetMs = dependencies.groundedStageBudgetMs || GROUNDED_STAGE_BUDGET_MS;
  const groundedFallbackMinRemainingMs = dependencies.groundedFallbackMinRemainingMs || GROUNDED_FALLBACK_MIN_REMAINING_MS;
  const groundedFallbackReserveMs = dependencies.groundedFallbackReserveMs || GROUNDED_FALLBACK_RESERVE_MS;
  const inflightProviderRequests = new Map();
  // Paid access fails closed when the limiter/budget store is unavailable.
  const failClosedRateLimit = dependencies.failClosedRateLimit !== false;
  const geminiCooldown = dependencies.geminiCooldown
    || createGeminiCooldown({ now, env: dependencies.env || process.env });
  const usageSink = dependencies.recordProviderUsage || recordProviderUsage;
  const groqOnlyLookup = dependencies.groqOnlyLookup || callSmartLookupAgeProviderGroqOnly;
  // GENERAL_GUIDANCE: optional cheap UNGROUNDED model enrichment (default off).
  // The deterministic guidance card is served either way.
  const guidanceEnabled = dependencies.guidanceEnabled
    ?? isGuidanceEnrichmentEnabled(dependencies.env || process.env);
  const guidanceProviderLookup = dependencies.guidanceProviderLookup || callGuidanceProvider;
  const guidanceBudgetReserve = dependencies.reserveGuidanceBudget || reserveGuidanceBudget;
  // Logical AI-lookup metering (shadow by default; both flags are off unless set).
  const quotaMeter = dependencies.quotaMeter
    || createQuotaMeter({ env: dependencies.env || process.env, now, accountResolver: dependencies.accountResolver });

  async function handleAgeRequest(req, res, recorder, session, setRouteDecision, audit) {
    const requestId = recorder.requestId;
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const validation = validateRequestBody(req.body || {});
    if (validation.error) {
      return res.status(400).json({
        error: validation.error === 'MISSING_QUERY'
          ? 'Missing query'
          : (validation.error === 'NOTES_TOO_LONG' ? 'Notes too long' : 'Query too long'),
        errorCode: validation.error,
      });
    }

    const deadline = createDeadline({ totalMs: totalBudgetMs, now });
    const timings = createSmartLookupTimings();
    const queryInfo = {
      ...classifySmartLookupQuery(validation.value.query),
      userNotes: validation.value.notes,
      notesHash: validation.value.notes ? hashCanonicalQuery(validation.value.notes) : '',
    };
    recorder.setContext({ queryHash: hashCanonicalQuery(queryInfo.canonicalQuery || queryInfo.normalizedQuery || '') });
    const currentYear = new Date().getFullYear();
    // Decided once, up front, from the classified query and notes. Uncertainty routes to
    // PRECISION_RESEARCH; see lib/smart-lookup/route-mode.js.
    const route = chooseSmartLookupRoute(queryInfo);
    audit?.setClassification(queryInfo, route);
    const routeDecision = routeDecisionTelemetryFields(queryInfo, route);
    logSmartLookup(logger, { event: 'smart_lookup_route_decision', queryInfo, route });
    setRouteDecision(routeDecision);
    const isRetry = validation.value.retry === true;
    let redis = null;
    let cacheStatus = 'bypass';
    // Shared by the recorder hook and the provider chain: once any Gemini call
    // returns 429 (or a cooldown is active) no further Gemini call is made.
    const geminiState = { rateLimited: false, cooldownActive: false };
    let shadowTask = null;
    let shadowObserved = false;
    // Rows retrieval-first fetched for this request; independent support for
    // the formatting-only year gate. A request sharing another's in-flight
    // provider call has none, so its gate fails closed.
    let retrievalEvidenceRows = [];
    const routingTelemetry = {
      sharedEvidenceAttempted: false,
      retrievalFirstAttempted: false,
      retrievalFirstSucceeded: false,
      retrievalFirstPrimaryQuality: null,
      retrievalFirstSecondaryUsed: false,
      retrievalFirstSerperRequests: 0,
      retrievalFirstGeminiRequests: 0,
      retrievalFirstFailureReason: null,
      retrievalFirstIdentityAnchor: null,
      retrievalFirstLatencyMs: null,
      sharedEvidenceAccepted: false,
      sharedEvidenceFailureCode: null,
      sharedEvidenceDurationMs: null,
      serperDurationMs: null,
      geminiDurationMs: null,
      heavyProviderSelected: null,
      heavyProviderAttempted: false,
      heavyProviderDurationMs: null,
      secondaryHeavyProviderSkipped: false,
      isRetry,
      retryBypassedCache: false,
      guidanceEnrichment: null,
      guidanceFailureCode: null,
      guidanceModel: null,
    };

    function logFinalResult(result, extra = {}) {
      logResult(logger, requestId, queryInfo, result, {
        routingTelemetry,
        geminiCooldownActive: geminiState.cooldownActive,
        ...extra,
      });
      if (shadowTask && !shadowObserved) {
        shadowObserved = true;
        observeSmartLookupShadow(shadowTask, {
          requestId,
          brand: queryInfo.brand,
          model: queryInfo.exactModel || queryInfo.modelIdentity || queryInfo.model,
          primary: result,
          logger,
        });
      }
    }

    // A recognized product-family/model-line/brand-category query always
    // has a safe, instant, deterministic answer ready as a fallback --
    // built once here and re-normalized (cheap, no I/O) with fresh timings
    // at whichever point below actually uses it. This is what lets a
    // grounded-research timeout degrade to a useful card instead of an
    // empty result, for any of the three deterministic-eligible tiers.
    const hasDeterministicFallback = Boolean(queryInfo.productFamily) || queryInfo.querySpecificity === 'brand-category';
    const deterministicFallbackRaw = hasDeterministicFallback ? buildDeterministicBroadResult(queryInfo) : null;
    // "Local deterministic results still win when they are stronger."
    // A registry/seed-backed family card that already carries a
    // high-confidence production range (e.g. Samsung Q60 Series 2019-2024,
    // LG C3) is a better answer than anything research would add, and
    // researching it would both spend paid provider budget and risk a weaker
    // model-authored range displacing verified local evidence. Only weak
    // deterministic cards (the low-confidence brand-category "we recognized
    // the brand, now give us a model number" shape) fall through to research.
    const deterministicIsStrong = deterministicFallbackRaw?.yearContext?.confidence === 'high';
    const buildDeterministicFallback = () => (deterministicFallbackRaw
      ? normalizeLegacyResult(deterministicFallbackRaw, queryInfo, {
          source: 'static', evidenceSource: 'heuristic', timings, currentYear,
        })
      : null);
    // Which deterministic evidence kind backs this query's fallback, used
    // ONLY when actually substituting for a failed/timed-out provider
    // attempt below (never on the always-fast path) -- see the
    // FALLBACK_KINDS comment in result-schema.js for why this must never be
    // confused with groundedFallback (reserved for real AI recovery).
    const deterministicFallbackKind = queryInfo.querySpecificity === 'model-line'
      ? 'deterministic-model-line'
      : (queryInfo.querySpecificity === 'exact-model'
        ? 'deterministic-exact-model'
        : (queryInfo.querySpecificity === 'brand-category' ? 'deterministic-brand-category' : 'deterministic-family'));
    // An exact-model query previously had no reserve at all, so a research
    // timeout returned an empty result for a fully identified product. This
    // reserve is intentionally kept OUT of deterministicFallbackRaw: that
    // value drives two fast paths above/below, and feeding it an exact-model
    // card would answer every exact-model query without ever consulting the
    // local model database or the provider. It is only ever substituted here,
    // after a provider attempt has actually failed.
    const exactModelReserveRaw = queryInfo.querySpecificity === 'exact-model'
      ? buildExactModelReserveResult(queryInfo)
      : null;
    // `substitutedErrorCode` keeps the failure this card stands in for visible
    // on the response, so telemetry attribution and retry-gating can still tell
    // a substituted timeout/budget/outage from a query that never attempted
    // research at all. It never changes what the card claims.
    // A broad deterministic card (partial-model or category-only) for a
    // research-eligible query. Previously this card was *returned* outright,
    // which is what dead-ended a bare model token like "H4080BM" into
    // "brand: Unknown / enter the complete model number" without any
    // research attempt. It is now assigned below and held here purely as a
    // last-resort reserve, on the same substitution path as every other
    // deterministic reserve. Declared with `let` because it is computed
    // later in the flow than this closure is defined; the closure is only
    // ever invoked after that assignment has happened.
    let broadReserveRaw = null;
    const degradeToDeterministicFallback = (substitutedErrorCode = null) => {
      const raw = deterministicFallbackRaw || exactModelReserveRaw || broadReserveRaw;
      if (!raw) return null;
      // The broad reserve is not tier-specific, so it reports its own kind
      // rather than borrowing the tier-derived one.
      const fallbackKind = (!deterministicFallbackRaw && !exactModelReserveRaw && broadReserveRaw)
        ? 'deterministic-broad'
        : deterministicFallbackKind;
      const fallback = normalizeLegacyResult(raw, queryInfo, {
        source: 'static', evidenceSource: 'heuristic', timings, currentYear,
      });
      // A capacity failure still has actionable timing guidance ("try again
      // tomorrow") that the deterministic card must not swallow: the user
      // needs both what we recognized AND when research can be retried.
      const capacityNote = substitutedErrorCode === 'RATE_LIMIT'
        ? 'Smart Lookup provider capacity is temporarily limited. Local and cached lookups remain available.'
        : ((CAPACITY_ERROR_CODES.has(substitutedErrorCode))
          ? 'Smart Lookup provider capacity is temporarily limited. Please try again tomorrow.'
          : (substitutedErrorCode === 'PROVIDER_RATE_LIMIT'
            ? 'Live research is briefly rate limited. Please try again in a minute.'
            : (substitutedErrorCode === 'AI_QUOTA_EXCEEDED' ? AI_QUOTA_NOTE : null)));
      return {
        ...fallback,
        fallbackKind,
        groundedFallback: false,
        errorCode: substitutedErrorCode || fallback.errorCode || null,
        notes: [fallback.notes, capacityNote].filter(Boolean).join(' '),
      };
    };

    try {
      // A query with no recognizable product signal at all (empty,
      // keyboard-mash, pure noise) gets a deterministic clarification and
      // never reaches the provider.
      if (queryInfo.querySpecificity === 'unusable') {
        const result = finalizeTimings(normalizeLegacyResult(buildDeterministicBroadResult(queryInfo), queryInfo, {
          source: 'static', evidenceSource: 'heuristic', timings, currentYear,
        }), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      // A recognized product-family/brand-category query must stay
      // classified as such. In particular, do not let a short legacy alias
      // such as "C3" promote the request to one arbitrary screen-size model
      // from the local database. When grounded research is not enabled or
      // not eligible for this specificity tier, this deterministic result
      // IS the answer -- same fast, safe behavior as before this change,
      // and fallbackKind stays 'none' (this was never a degraded result).
      // Otherwise, fall through to attempt research within the same route
      // deadline, with this result held in reserve as the fallback for any
      // failure/timeout.
      //
      // Deliberately gated on `researchEligible` and NOT on `groundedEnabled`:
      // whether live web grounding is configured decides *how* the provider
      // is called, never *whether* a query with real product signal is
      // allowed to be researched at all. Coupling the two meant that with
      // SMART_LOOKUP_GROUNDED_AGE unset (its default), every brand-category
      // query -- "Nintendo Switch 2" included -- returned a clarification
      // card without any provider attempt. Closed-book research is still far
      // more useful than "enter a complete model number", and it degrades
      // back to exactly this reserve on any failure.
      if (deterministicFallbackRaw && (!queryInfo.researchEligible || deterministicIsStrong)) {
        const result = finalizeTimings(buildDeterministicFallback(), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      const localStart = now();
      let localResult = null;
      try {
        localResult = await deadline.run('local-model-lookup', () => localLookup(queryInfo.query, queryInfo.normalizedQuery), {
          maxMs: 400,
          reserveMs: 700,
        });
      } catch (error) {
        logSmartLookup(logger, {
          event: 'smart_age_local_error', requestId, canonicalQuery: queryInfo.canonicalQuery,
          specificityLevel: queryInfo.specificityLevel, source: 'local-db',
          errorCode: error?.code || 'LOCAL_LOOKUP_ERROR', timings,
        });
      }
      timings.localLookupMs = Math.max(0, now() - localStart);

      if (!localResult && String(queryInfo.brand || queryInfo.enteredBrand || '').toLowerCase() === 'vizio'
        && queryInfo.modelIdentity) {
        logSmartLookup(logger, {
          event: 'smart_age_vizio_registry_miss',
          requestId,
          canonicalQuery: queryInfo.canonicalQuery,
          specificityLevel: queryInfo.specificityLevel,
          source: 'local-vizio-registry',
          timings,
        });
      }

      if (localResult) {
        // A UNIQUE verified exact-evidence hit (canonical model or a verified
        // exactAlias) is the strongest identity signal available, and it is
        // strictly stronger than the text-shape classification that ran before
        // the database was consulted. Promote the query to exact-model so the
        // result is not stripped back to a partial/brand-only shape -- without
        // this, `normalizeSmartAgeResult` discards the production range for a
        // bare model number, which is why "GFW850SPN0DG" returned no range.
        //
        // This is NOT prefix or family inference: it fires only on strict
        // equality against a verified record (see
        // lib/model-evidence/exact-model-match.js), so "GFW850", "WM3900", or
        // "Q60" can never reach it.
        let localQueryInfo = queryInfo;
        const recordBrand = localResult.brand && localResult.brand !== 'Unknown' ? localResult.brand : '';
        const recordCategory = localResult.category || localResult.itemCategory || '';
        // A brand or category the user actually supplied is never overwritten
        // by the record; a conflict is surfaced instead of silently corrected.
        const brandConflict = Boolean(queryInfo.brand && recordBrand
          && queryInfo.brand.toLowerCase() !== recordBrand.toLowerCase());
        const categoryConflict = Boolean(queryInfo.genericCategory && recordCategory
          && queryInfo.genericCategory.toLowerCase() !== recordCategory.toLowerCase());
        const evidenceConflict = brandConflict || categoryConflict;

        if (localResult.verifiedExact && !evidenceConflict && recordBrand && recordCategory) {
          localQueryInfo = {
            ...queryInfo,
            brand: queryInfo.brand || recordBrand,
            genericCategory: queryInfo.genericCategory || recordCategory,
            productType: queryInfo.productType || recordCategory,
            specificityLevel: 'specific',
            querySpecificity: 'exact-model',
            exactModel: localResult.canonicalModel || queryInfo.exactModel,
            modelCompleteness: 'exact',
            providerEligible: false,
            recognizedBrand: queryInfo.brand || recordBrand,
            recognizedCategory: queryInfo.genericCategory || recordCategory,
          };
        }

        const result = finalizeTimings(normalizeLegacyResult(localResult, localQueryInfo, {
          source: 'local-db',
          evidenceSource: 'local-db',
          timings,
          currentYear,
        }), timings, deadline);
        // Diagnostics that let the browser show the entered value alongside the
        // canonical model instead of appearing to silently rewrite the input.
        result.enteredModel = localResult.enteredModel || null;
        result.canonicalModel = localResult.canonicalModel || null;
        result.matchedBy = localResult.matchedBy || null;
        result.normalizationApplied = Array.isArray(localResult.normalizationApplied)
          ? localResult.normalizationApplied
          : [];
        result.localEvidenceHit = true;
        result.evidenceConflict = evidenceConflict || false;
        if (evidenceConflict) {
          result.evidenceConflictKind = brandConflict ? 'brand' : 'category';
          result.refinementNeeded = true;
        }
        logResult(logger, requestId, localQueryInfo, result);
        return res.status(200).json(result);
      }

      // No brand-scoped local hit, but the user supplied a brand: check whether
      // the model is a verified exact match for a DIFFERENT brand. Researching
      // a contradictory identity would waste a paid call and could return a
      // confident answer for a product that does not exist. The user's brand is
      // preserved and the conflict is disclosed rather than silently corrected.
      const enteredConflictBrand = queryInfo.enteredBrand || queryInfo.brand;
      if (enteredConflictBrand) {
        let conflictEvidence = null;
        try {
          conflictEvidence = await deadline.run('local-evidence-conflict-check', () => findVerifiedExactEvidenceRecord(queryInfo.query), {
            maxMs: 300, reserveMs: 700,
          });
        } catch (_) { conflictEvidence = null; }
        const conflictBrand = conflictEvidence?.record?.brand || '';
        if (conflictBrand && conflictBrand.toLowerCase() !== enteredConflictBrand.toLowerCase()) {
          const verifiedModel = conflictEvidence.localResult || {};
          if (['verified-model-generation', 'verified-lineup-generation'].includes(verifiedModel.estimateBasis)
            && verifiedModel.productionRange) {
            const recognizedProduct = [conflictBrand, conflictEvidence.record.model, conflictEvidence.record.category]
            .filter(Boolean)
            .join(' ');
            const conflictWarning = `The entered brand was ${enteredConflictBrand}, but the model number matches ${recognizedProduct}. The entered values were preserved and were not silently changed.`;
            const result = finalizeTimings(normalizeLegacyResult({
              ...verifiedModel,
              // The normalized brand remains what the user entered so the
              // schema's anti-rewrite guard stays intact. recognizedBrand is
              // the independently verified model identity shown alongside it.
              brand: enteredConflictBrand,
              model: conflictEvidence.enteredModel || queryInfo.modelIdentity || null,
              specificityLevel: 'specific',
              exactModel: conflictEvidence.record.model || null,
              recognizedBrand: conflictBrand,
              recognizedCategory: conflictEvidence.record.category || verifiedModel.category || null,
              recognizedModel: conflictEvidence.record.model || null,
              likelyProduct: recognizedProduct,
              refinementNeeded: true,
              refinementSuggestion: 'Confirm the brand and serial number on the product label. A supported serial decode or dated manufacturing label may narrow the individual unit date.',
              notes: [verifiedModel.notes, conflictWarning].filter(Boolean).join(' '),
              evidence: [
                ...(Array.isArray(verifiedModel.evidence) ? verifiedModel.evidence : []),
                {
                  detail: `Model number matches a verified ${conflictBrand} record, which conflicts with the entered brand (${enteredConflictBrand}).`,
                  source: 'Decode My Item verified local model evidence',
                },
              ],
            }, queryInfo, {
              source: 'local-db', evidenceSource: 'local-db', timings, currentYear,
            }), timings, deadline);
            result.enteredBrand = enteredConflictBrand;
            result.recognizedBrand = conflictBrand;
            result.enteredModel = conflictEvidence.enteredModel || null;
            result.canonicalModel = conflictEvidence.record.model || null;
            result.matchedBy = conflictEvidence.matchedBy || null;
            result.normalizationApplied = Array.isArray(verifiedModel.normalizationApplied)
              ? verifiedModel.normalizationApplied
              : [];
            result.evidenceConflict = true;
            result.evidenceConflictKind = 'brand';
            result.refinementNeeded = true;
            result.localEvidenceHit = true;
            logResult(logger, requestId, queryInfo, result);
            return res.status(200).json(result);
          }

          const result = finalizeTimings(normalizeLegacyResult({
            brand: enteredConflictBrand,
            model: conflictEvidence.enteredModel || queryInfo.modelIdentity || null,
            itemCategory: null,
            category: null,
            specificityLevel: 'partial',
            refinementSuggestion: `Confirm the brand on the product label. This model number matches a verified ${conflictBrand} record.`,
            notes: `The entered brand (${enteredConflictBrand}) does not match the brand on the verified record for this model number (${conflictBrand}). No age estimate is given, because the brand and model number describe different products. The entered values were not changed.`,
            evidence: [{
              detail: `Model number matches a verified ${conflictBrand} record, which conflicts with the entered brand.`,
              source: 'Decode My Item verified local model evidence',
            }],
          }, queryInfo, {
            source: 'static', evidenceSource: 'heuristic', timings, currentYear,
          }), timings, deadline);
          result.evidenceConflict = true;
          result.evidenceConflictKind = 'brand';
          result.refinementNeeded = true;
          result.localEvidenceHit = false;
          logResult(logger, requestId, queryInfo, result);
          return res.status(200).json(result);
        }
      }

      const hvacQuick = decodeHvacSerial(queryInfo.query, queryInfo.normalizedQuery, queryInfo, { currentYear });
      if (hvacQuick) {
        const result = finalizeTimings(normalizeLegacyResult(hvacQuick, queryInfo, {
          source: 'static',
          evidenceSource: 'heuristic',
          timings,
          currentYear,
          allowSerialEvidence: true,
        }), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      // Skip this for a product-family/model-line/brand-category query that
      // reached here on purpose (grounding is enabled and eligible -- see
      // the branch above): buildDeterministicBroadResult would just rebuild
      // the same deterministicFallbackRaw and short-circuit, defeating the
      // whole point of continuing on to attempt grounded research below.
      const broadResult = deterministicFallbackRaw ? null : buildDeterministicBroadResult(queryInfo);
      // Hold the broad card in reserve rather than returning it when the
      // query still deserves research -- see broadReserveRaw above.
      if (broadResult && queryInfo.researchEligible) {
        broadReserveRaw = broadResult;
      } else if (broadResult) {
        const result = finalizeTimings(normalizeLegacyResult(broadResult, queryInfo, {
          source: 'static',
          evidenceSource: 'heuristic',
          timings,
          currentYear,
        }), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      redis = dependencies.redis || redisFactory();
      session.setRedis(redis);
      recorder.setRedis(redis);
      recorder.setUsageSink(usageSink);
      recorder.setGeminiRateLimitHook((attempt) => {
        geminiState.rateLimited = true;
        return geminiCooldown.mark(redis, deadline, { retryAfterSeconds: attempt.retryAfterSeconds });
      });
      // Grounded research covers exact-model queries (as before) plus
      // model-line and product-family queries when grounding is enabled and
      // eligible for this specificity tier -- see queryInfo.groundedEligible.
      const useGrounded = groundedEnabled
        && queryInfo.providerEligible
        && queryInfo.groundedEligible;
      const cacheKey = buildSmartAgeCacheKey(queryInfo, {
        grounded: useGrounded || nativeGeminiSearchEnabled,
        routeMode: route.mode,
      });
      const scheduleAgeCacheWrite = (result) => {
        const ttlSeconds = chooseSmartAgeTtl(result);
        if (ttlSeconds <= 0 || !deadline.hasTime(50)) return;
        const cachePayload = prepareResultForCache(result, queryInfo);
        boundedRedisSet(redis, cacheKey, cachePayload, ttlSeconds, deadline, {
          stage: 'age-cache-write',
          maxMs: CACHE_WRITE_BUDGET_MS,
        }).then((writeResult) => {
          timings.cacheWriteMs = writeResult.elapsedMs || 0;
        }).catch(() => {});
      };
      const verifiedKey = getVerifiedModelKey(queryInfo);
      let cacheRead = { status: 'unavailable', value: null, elapsedMs: 0 };
      let verifiedRead = { status: 'unavailable', value: null, elapsedMs: 0 };

      const redisPhaseStart = now();
      try {
        [cacheRead, verifiedRead] = await deadline.run('redis-phase', () => Promise.all([
          boundedRedisGet(redis, cacheKey, deadline, {
            stage: 'age-cache-read',
            maxMs: REDIS_CALL_BUDGET_MS,
            reserveMs: 650,
          }),
          verifiedKey
            ? boundedRedisGet(redis, verifiedKey, deadline, {
                stage: 'verified-model-read',
                maxMs: REDIS_CALL_BUDGET_MS,
                reserveMs: 650,
              })
            : Promise.resolve({ status: 'miss', value: null, elapsedMs: 0 }),
        ]), {
          maxMs: REDIS_PHASE_BUDGET_MS,
          reserveMs: 650,
        });
      } catch (_) {}
      // Retry means "research again": a short-lived cached needs-detail or
      // yearless answer must not be replayed. The verified-evidence read above
      // is unaffected, and the logical-lookup de-dup in the quota meter still
      // treats this as the same user action.
      if (isRetry && cacheRead.status === 'hit') {
        cacheRead = { ...cacheRead, status: 'miss', value: null };
        routingTelemetry.retryBypassedCache = true;
      }
      if (cacheRead.status === 'hit' && (!matchesSmartAgeCacheRequest(cacheRead.value, queryInfo)
        || !isSmartAgeProductCompatible(cacheRead.value, queryInfo)
        || !hasCachedExactModelEvidence(cacheRead.value, queryInfo)
        || (!retrievalFirstEnabled && String(cacheRead.value?.resultType || '').startsWith('retrieval-')))) {
        cacheRead = { ...cacheRead, status: 'miss', value: null };
      }
      const redisPhaseElapsed = Math.max(0, now() - redisPhaseStart);
      timings.cacheReadMs = Math.min(redisPhaseElapsed, cacheRead.elapsedMs || redisPhaseElapsed);
      timings.verifiedLookupMs = verifiedRead.elapsedMs || 0;
      cacheStatus = cacheRead.status === 'hit' ? 'hit' : (cacheRead.status === 'miss' ? 'miss' : 'error');

      if (verifiedRead.status === 'hit' && verifiedRead.value) {
        try {
          const result = finalizeTimings(buildVerifiedResult(verifiedRead.value, queryInfo, timings), timings, deadline);
          logResult(logger, requestId, queryInfo, result);
          return res.status(200).json(result);
        } catch (_) {}
      }

      if (cacheRead.status === 'hit' && cacheRead.value) {
        try {
          const result = normalizeCachedSmartAgeResult(cacheRead.value, { queryInfo, currentYear, cacheRequestIdentityValidated: true });
          result.providerAttempted = false;
          result.timings = { ...timings, totalMs: deadline.elapsedMs() };
          logResult(logger, requestId, queryInfo, result);
          return res.status(200).json(result);
        } catch (_) {
          cacheStatus = 'error';
        }
      }

      // GENERAL_GUIDANCE: a brand and/or category with nothing to date. No
      // grounded search, no research credit, no global research budget. The
      // deterministic card is the answer; the cheap ungrounded model call is an
      // optional, separately budgeted enrichment of it.
      if (route.mode === ROUTE_MODES.GENERAL_GUIDANCE) {
        queryInfo.routeMode = ROUTE_MODES.GENERAL_GUIDANCE;
        const guidance = await buildGeneralGuidance({
          queryInfo,
          timings,
          currentYear,
          cacheStatus,
          deadline,
          redis,
          rateLimiter: dependencies.rateLimiter || rateLimiterFactory(redis),
          clientId: getClientIp(req),
          env: dependencies.env || process.env,
          enabled: guidanceEnabled,
          providerLookup: guidanceProviderLookup,
          reserveBudget: guidanceBudgetReserve,
          apiKey: dependencies.guidanceApiKey || dependencies.geminiApiKey || dependencies.apiKey,
          fetchImpl: dependencies.guidanceFetchImpl || dependencies.fetchImpl,
        });
        routingTelemetry.guidanceEnrichment = guidance.enrichment;
        routingTelemetry.guidanceFailureCode = guidance.failureCode;
        routingTelemetry.guidanceModel = guidance.model;
        const result = finalizeTimings(guidance.result, timings, deadline);
        // Only an answer the model actually contributed to is worth caching.
        if (guidance.enrichment === 'ok' || guidance.enrichment === 'ok-partial') scheduleAgeCacheWrite(result);
        logFinalResult(result, {});
        return res.status(200).json(result);
      }

      if (!queryInfo.providerEligible || !deadline.hasTime(900, 300)) {
        // These are two different failures and must not share a message: a
        // query that is not provider-eligible genuinely lacks product signal
        // (insufficient detail), but a provider-eligible query that simply
        // ran out of route deadline before research could start is a system
        // timing issue, not a user-input issue -- misreporting it as
        // "insufficient detail" tells the user to add information that would
        // not have helped.
        const deadlineExhausted = queryInfo.providerEligible && !deadline.hasTime(900, 300);
        const preProviderErrorCode = deadlineExhausted ? 'TOTAL_DEADLINE' : 'INSUFFICIENT_QUERY_DETAIL';
        const degraded = degradeToDeterministicFallback(preProviderErrorCode);
        const result = finalizeTimings(degraded
          || createUnavailableSmartAgeResult(queryInfo, {
              source: 'fallback',
              evidenceSource: 'none',
              cacheStatus,
              providerAttempted: false,
              timings,
              errorCode: preProviderErrorCode,
              notes: deadlineExhausted
                ? 'Smart Lookup ran out of time to research this before responding. Please try again.'
                : undefined,
            }), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      // This request is about to use (or share) a paid provider: it is ONE
      // logical AI lookup no matter how many internal attempts follow, and a
      // retry of the same query is not counted again. Shadow mode only logs.
      // From here on every result this request builds is PRECISION_RESEARCH.
      queryInfo.routeMode = ROUTE_MODES.PRECISION_RESEARCH;
      const quotaDecision = await session.admit({
        redis,
        queryKey: hashCanonicalQuery(`${queryInfo.canonicalQuery || queryInfo.normalizedQuery || ''}|${queryInfo.notesHash || ''}`),
      });
      if (quotaDecision?.blocked) {
        const degraded = degradeToDeterministicFallback('AI_QUOTA_EXCEEDED');
        const result = finalizeTimings(degraded
          || createUnavailableSmartAgeResult(queryInfo, {
              source: 'fallback',
              evidenceSource: 'none',
              cacheStatus,
              providerAttempted: false,
              timings,
              errorCode: 'AI_QUOTA_EXCEEDED',
              notes: AI_QUOTA_NOTE,
            }), timings, deadline);
        logResult(logger, requestId, queryInfo, result);
        return res.status(200).json(result);
      }

      const providerStart = now();
      let rawProvider;
      let providerPromise = inflightProviderRequests.get(cacheKey);
      // True when this request attached to an already-running provider
      // call instead of starting one. Distinguishes "slow provider" from
      // "waited behind someone else's slow provider" in latency analysis.
      const inFlightShared = Boolean(providerPromise);
      let budgetResult = null;
      const groundedTelemetry = {
        attempted: false,
        succeeded: false,
        failureCode: null,
        durationMs: null,
        fallbackAttempted: false,
        fallbackProvider: null,
        fallbackSucceeded: null,
        fallbackDurationMs: null,
        recovered: false,
      };
      if (!providerPromise) {
        providerPromise = (async () => {
          const rateLimiter = dependencies.rateLimiter || rateLimiterFactory(redis);
          const rateResult = await boundedRateLimit(rateLimiter, getClientIp(req), deadline, {
            stage: 'age-provider-rate-limit',
            maxMs: REDIS_CALL_BUDGET_MS,
            reserveMs: 400,
            failClosed: failClosedRateLimit,
          });
          timings.rateLimitMs = rateResult.elapsedMs || 0;
          if (!rateResult.success) {
            const code = rateResult.storeUnavailable ? 'RATE_LIMIT_STORE_UNAVAILABLE' : 'RATE_LIMIT';
            const error = new Error(code);
            error.code = code;
            throw error;
          }
          budgetResult = await reserveBudget(redis, 'age', deadline, {
            stage: 'age-provider-global-budget',
            maxMs: REDIS_CALL_BUDGET_MS,
            reserveMs: 400,
            now,
            env: dependencies.env,
          });
          if (!budgetResult.allowed) {
            const error = new Error(budgetResult.errorCode || 'BUDGET_STORE_UNAVAILABLE');
            error.code = budgetResult.errorCode || 'BUDGET_STORE_UNAVAILABLE';
            error.budgetResult = budgetResult;
            throw error;
          }

          recorder.setContext({
            resultSource: 'provider',
            cacheStatus,
            localEvidenceHit: false,
            deterministicReserveAvailable: Boolean(deterministicFallbackRaw || exactModelReserveRaw || broadReserveRaw),
          });
          await recordUsageEvent(redis, 'age', 'paid_lookup');
          // A recent Gemini 429 (any instance) means skip Gemini entirely.
          geminiState.cooldownActive = await geminiCooldown.isActive(redis, deadline);
          if (geminiState.cooldownActive) {
            geminiState.rateLimited = true;
            await recordUsageEvent(redis, 'age', 'gemini_cooldown_skip');
          }
          if (retrievalFirstEnabled && isRetrievalFirstEligible(queryInfo, route)
            && !geminiState.rateLimited && deadline.hasTime(retrievalFirstSerperTimeoutMs(dependencies.env || process.env), 6500)) {
            routingTelemetry.retrievalFirstAttempted = true;
            const retrievalStart = now();
            let report;
            try {
              report = await retrievalLookup(queryInfo.query, {
                serperApiKey: dependencies.serperApiKey || (dependencies.env || process.env).SERPER_API_KEY,
                geminiApiKey: dependencies.geminiApiKey || dependencies.apiKey || (dependencies.env || process.env).GEMINI_API_KEY,
                serperFetchImpl: dependencies.serperFetchImpl || dependencies.fetchImpl,
                geminiFetchImpl: dependencies.geminiFetchImpl || dependencies.fetchImpl,
                env: dependencies.env || process.env,
                synthesisTimeoutMs: 2500,
              });
            } catch (_) { report = { failureReason: 'RETRIEVAL_ERROR' }; }
            routingTelemetry.retrievalFirstLatencyMs = Math.max(0, now() - retrievalStart);
            routingTelemetry.retrievalFirstPrimaryQuality = report.primaryRetrievalQuality || null;
            routingTelemetry.retrievalFirstSecondaryUsed = Boolean(report.secondarySearchQuery);
            routingTelemetry.retrievalFirstSerperRequests = Math.min(2, report.serperRequestCount || 0);
            routingTelemetry.retrievalFirstGeminiRequests = Math.min(1, report.geminiRequestCount || 0);
            for (let index = 0; index < routingTelemetry.retrievalFirstSerperRequests; index += 1) {
              await recorder.record({ provider: 'serper', model: 'search', providerStatus: report.failureReason?.startsWith('SERPER_') && index === routingTelemetry.retrievalFirstSerperRequests - 1
                ? classifyProviderFailure({ code: report.failureReason }) : 'ok', durationMs: routingTelemetry.retrievalFirstLatencyMs, usableResponse: Boolean(report.evidencePackage?.topResults?.length) });
            }
            if (routingTelemetry.retrievalFirstGeminiRequests) await recorder.record({ provider: 'gemini', model: report.geminiModel || 'retrieval-synthesis',
              providerStatus: report.failureReason?.startsWith('GEMINI_') ? classifyProviderFailure({ code: report.failureReason }) : 'ok',
              inputTokens: report.providerUsage?.gemini?.inputTokens, outputTokens: report.providerUsage?.gemini?.outputTokens,
              thinkingTokens: report.providerUsage?.gemini?.thinkingTokens, grounded: false,
              durationMs: routingTelemetry.retrievalFirstLatencyMs, usableResponse: Boolean(report.validation?.accepted) });
            routingTelemetry.retrievalFirstIdentityAnchor = report.validation?.identityAnchor || null;
            retrievalEvidenceRows = report.evidencePackage?.topResults || [];
            const mapped = retrievalFirstResponseInput(report);
            if (mapped) {
              try {
                const result = normalizeSmartAgeResult(mapped, { queryInfo, currentYear, source: 'serper', evidenceSource: 'serper-extracted',
                  groundedSources: mapped.sources, cacheStatus, providerAttempted: true, timings });
                routingTelemetry.retrievalFirstSucceeded = true;
                return { [RETRIEVAL_FIRST_RESULT]: result };
              } catch (mappingError) {
                routingTelemetry.retrievalFirstFailureReason = 'RESULT_MAPPING_REJECTED';
                audit?.setDecision({ retrievalFirstErrorCode: mappingError?.code || mappingError?.name || 'UNKNOWN' });
              }
            }
            if (!routingTelemetry.retrievalFirstSucceeded) routingTelemetry.retrievalFirstFailureReason ||= report.failureReason || 'NO_USEFUL_RESULT';
            audit?.setDecision({ retrievalFirstValidationReason: report.validation?.reason || null,
              retrievalFirstFailureReason: routingTelemetry.retrievalFirstFailureReason });
          }
          // Why the next paid call is a fallback; recorded on that attempt.
          let fallbackReason = geminiState.cooldownActive ? 'gemini_cooldown' : null;

          if (nativeGeminiSearchEnabled && !geminiState.rateLimited) {
            const nativeStart = now();
            groundedTelemetry.attempted = true;
            try {
              const nativeResult = await withAttemptAccounting(
                { provider: 'gemini', model: dependencies.nativeGeminiModel || NATIVE_MODEL_RESEARCH_MODEL, grounded: true },
                () => nativeGeminiSearchLookup(
                  queryInfo.providerQuery || queryInfo.query,
                  {
                    apiKey: dependencies.nativeGeminiApiKey
                      || dependencies.geminiApiKey
                      || dependencies.apiKey
                      || (dependencies.env || process.env).GEMINI_API_KEY,
                    fetchImpl: dependencies.nativeGeminiFetchImpl || dependencies.fetchImpl,
                    model: dependencies.nativeGeminiModel || NATIVE_MODEL_RESEARCH_MODEL,
                    prompt: `${buildGeminiSearchPrompt(queryInfo.providerQuery || queryInfo.query)}\n${LIFECYCLE_RESEARCH_PROMPT}`,
                    timeoutMs: Math.min(providerBudgetMs, deadline.remainingMs(350)),
                  },
                ),
              );
              groundedTelemetry.durationMs = Math.max(0, now() - nativeStart);
              groundedTelemetry.succeeded = Array.isArray(nativeResult.sources) && nativeResult.sources.length > 0;
              return { [NATIVE_GEMINI_SEARCH_RESULT]: nativeResult };
            } catch (nativeError) {
              groundedTelemetry.durationMs = Math.max(0, now() - nativeStart);
              groundedTelemetry.failureCode = nativeError?.code || null;
              if (!(nativeError instanceof GeminiSearchProviderError)) throw nativeError;
              // A 429 ends all Gemini use for this request: no second Gemini model.
              // Malformed/unusable/5xx/timeouts may still use the fallbacks below.
              if (isProviderRateLimitError(nativeError)) {
                geminiState.rateLimited = true;
                fallbackReason = 'gemini_rate_limited';
              } else {
                fallbackReason = `native_${classifyProviderFailure(nativeError)}`;
              }
            }
          }

          const sharedResearchTerm = queryInfo.querySpecificity === 'exact-model'
            ? (queryInfo.exactModel || queryInfo.modelIdentity || queryInfo.model)
            : (queryInfo.querySpecificity === 'model-line'
              ? (queryInfo.modelLineName || queryInfo.modelIdentity || queryInfo.productFamily)
              : (queryInfo.brand
                ? (queryInfo.providerQuery.toLowerCase().startsWith(`${queryInfo.brand.toLowerCase()} `)
                  ? queryInfo.providerQuery.slice(queryInfo.brand.length).trim()
                  : queryInfo.providerQuery)
                : (queryInfo.modelIdentity || queryInfo.providerQuery)));
          const sharedTierEligible = ['exact-model', 'model-line', 'product-family'].includes(queryInfo.querySpecificity)
            || Boolean(queryInfo.modelIdentity);
          const sharedEvidenceEligible = sharedEvidenceEnabled
            && !geminiState.rateLimited
            && queryInfo.researchEligible
            && sharedTierEligible
            && Boolean(sharedResearchTerm)
            && deadline.hasTime(500);

          if (sharedEvidenceEligible) {
            routingTelemetry.sharedEvidenceAttempted = true;
            const sharedStart = now();
            const sharedEvidence = await modelEvidenceLookup({
              brand: queryInfo.brand,
              model: sharedResearchTerm,
              category: queryInfo.genericCategory || queryInfo.productType || null,
              querySpecificity: queryInfo.querySpecificity,
              purpose: 'smart_lookup',
              deadline,
              requestContext: {
                consumer: 'smart_lookup',
                requestId,
                scoringPath: `shared-${queryInfo.querySpecificity}`,
              },
            }, {
              redis,
              deadline,
              localLookup: dependencies.modelEvidenceLocalLookup,
              serperApiKey: dependencies.serperApiKey
                || (dependencies.env || process.env).SERPER_API_KEY,
              serperFetchImpl: dependencies.serperFetchImpl || dependencies.fetchImpl,
              geminiApiKey: dependencies.geminiApiKey
                || (dependencies.env || process.env).GEMINI_API_KEY,
              geminiFetchImpl: dependencies.geminiFetchImpl || dependencies.fetchImpl,
              geminiTimeoutMs: dependencies.sharedGeminiBudgetMs || 4000,
              serperTotalBudgetMs: dependencies.sharedSerperBudgetMs || 3000,
              logger,
            });
            const sharedResult = sharedEvidenceToSmartLookupInput(sharedEvidence, queryInfo);
            routingTelemetry.sharedEvidenceDurationMs = Math.max(0, now() - sharedStart);
            routingTelemetry.serperDurationMs = sharedEvidence?.timings?.searchMs ?? null;
            routingTelemetry.geminiDurationMs = sharedEvidence?.timings?.extractionMs ?? null;
            routingTelemetry.sharedEvidenceAccepted = Boolean(sharedResult);
            routingTelemetry.sharedEvidenceFailureCode = sharedResult
              ? null
              : (sharedEvidence?.failureCategory || 'EVIDENCE_INSUFFICIENT');
            if (sharedResult) return sharedResult;
          }

          if (sharedEvidenceShadowEnabled
            && !sharedEvidenceEnabled
            && queryInfo.querySpecificity === 'exact-model'
            && queryInfo.brand
            && (queryInfo.exactModel || queryInfo.modelIdentity || queryInfo.model)
            && deadline.hasTime(500)) {
            shadowTask = startShadowTask(async () => {
              const sharedEvidence = await modelEvidenceLookup({
                brand: queryInfo.brand,
                model: queryInfo.exactModel || queryInfo.modelIdentity || queryInfo.model,
                category: queryInfo.genericCategory || queryInfo.productType || null,
                purpose: 'smart_lookup_shadow',
                deadline,
                requestContext: {
                  consumer: 'smart_lookup_shadow',
                  requestId,
                  scoringPath: 'shadow-shared-exact-model',
                },
              }, {
                redis,
                deadline,
                localLookup: dependencies.modelEvidenceLocalLookup,
                serperApiKey: dependencies.serperApiKey
                  || (dependencies.env || process.env).SERPER_API_KEY,
                serperFetchImpl: dependencies.serperFetchImpl || dependencies.fetchImpl,
                geminiApiKey: dependencies.geminiApiKey
                  || (dependencies.env || process.env).GEMINI_API_KEY,
                geminiFetchImpl: dependencies.geminiFetchImpl || dependencies.fetchImpl,
                logger,
              });
              return {
                sharedEvidence,
                result: sharedEvidenceToSmartLookupInput(sharedEvidence, queryInfo),
              };
            }, { now });
          }

          // Ordinary requests select exactly one heavyweight web provider.
          // A timeout or schema failure degrades directly to the deterministic
          // reserve; the other heavyweight provider is selected on a future
          // request/configuration change, never chained after a full attempt.
          const configuredHeavyProvider = String(
            (dependencies.env || process.env).SMART_LOOKUP_HEAVY_PROVIDER || 'openai',
          ).trim().toLowerCase();
          const heavyProviderSelected = configuredHeavyProvider === 'xai' && xaiEnabled
            ? 'xai'
            : (openAiEnabled ? 'openai' : (xaiEnabled ? 'xai' : null));
          routingTelemetry.heavyProviderSelected = heavyProviderSelected;
          routingTelemetry.secondaryHeavyProviderSkipped = Boolean(heavyProviderSelected && openAiEnabled && xaiEnabled);
          if (heavyProviderSelected) {
            groundedTelemetry.attempted = true;
            routingTelemetry.heavyProviderAttempted = true;
            const heavyStart = now();
            try {
              const commonOptions = {
                deadline,
                reserveMs: 350,
                fetchImpl: dependencies.fetchImpl,
                env: dependencies.env || process.env,
                enableXaiFallback: false,
              };
              // Default 6500 ms; SMART_LOOKUP_HEAVY_PROVIDER_TIMEOUT_MS tunes it (validated + clamped).
              const heavyStageCapMs = heavyProviderStageBudgetMs(commonOptions.env);
              // Telemetry sink the provider fills in (budget, status, usable response);
              // read by the attempt recorder, never used for control flow.
              const heavyDiagnostics = { stageCapMs: heavyStageCapMs };
              const value = await withAttemptAccounting({
                provider: heavyProviderSelected,
                model: heavyProviderSelected === 'xai'
                  ? getXaiSmartLookupModel(commonOptions.env)
                  : getOpenAiSmartLookupModel(commonOptions.env),
                fallbackReason,
                grounded: true,
                diagnostics: heavyDiagnostics,
              }, () => (heavyProviderSelected === 'xai'
                ? xaiProviderLookup(queryInfo, {
                    ...commonOptions,
                    xaiMaxMs: Math.min(heavyStageCapMs, deadline.remainingMs(350)),
                  })
                : openAiProviderLookup(queryInfo, {
                    ...commonOptions,
                    openAiMaxMs: Math.min(heavyStageCapMs, deadline.remainingMs(350)),
                    diagnostics: heavyDiagnostics,
                  })));
              routingTelemetry.heavyProviderDurationMs = Math.max(0, now() - heavyStart);
              groundedTelemetry.durationMs = routingTelemetry.heavyProviderDurationMs;
              return value;
            } catch (heavyError) {
              routingTelemetry.heavyProviderDurationMs = Math.max(0, now() - heavyStart);
              groundedTelemetry.durationMs = routingTelemetry.heavyProviderDurationMs;
              groundedTelemetry.failureCode = isTimeoutError(heavyError)
                ? 'STAGE_TIMEOUT'
                : (heavyError instanceof SmartLookupProviderError ? heavyError.code : 'PROVIDER_UNAVAILABLE');
              throw heavyError;
            }
          }

          // Gemini is rate limited (429 this request, or an active cooldown):
          // answer from Groq closed-book or fall back to the deterministic
          // reserve. Never make another Gemini request just to fail again.
          if (geminiState.rateLimited) {
            const groqEnv = dependencies.env || process.env;
            const groqMaxMs = Math.min(providerBudgetMs, deadline.remainingMs(350));
            const groqFallbackReason = geminiState.cooldownActive ? 'gemini_cooldown' : 'gemini_rate_limited';
            try {
              return await deadline.run('age-provider-call-groq-only', () => withAttemptAccounting(
                { provider: 'groq', model: groqEnv.GROQ_MODEL || null, fallbackReason: groqFallbackReason },
                () => groqOnlyLookup(queryInfo, {
                  deadline,
                  groqMaxMs,
                  reserveMs: 350,
                  fetchImpl: dependencies.fetchImpl,
                  env: groqEnv,
                  groqApiKey: dependencies.groqApiKey,
                  fallbackReason: groqFallbackReason,
                }),
              ), { maxMs: groqMaxMs, reserveMs: 350 });
            } catch (groqError) {
              throw new SmartLookupProviderError(
                'PROVIDER_RATE_LIMIT',
                'Gemini is rate limited and no alternate provider produced a result.',
                {
                  provider: 'gemini',
                  primaryErrorCode: 'PROVIDER_RATE_LIMIT',
                  fallbackErrorCode: groqError?.code || 'GROQ_UNAVAILABLE',
                },
              );
            }
          }

          if (sharedEvidenceEnabled) {
            throw new SmartLookupProviderError(
              'PROVIDERS_UNAVAILABLE',
              'No heavyweight Smart Lookup provider is configured.',
            );
          }

          if (!useGrounded) {
            return deadline.run('age-provider-call', () => withAttemptAccounting(
              { provider: 'gemini', model: GEMINI_AGE_MODEL, fallbackReason },
              () => providerLookup(queryInfo, {
                deadline,
                maxMs: Math.min(providerBudgetMs, deadline.remainingMs(350)),
                reserveMs: 350,
                fetchImpl: dependencies.fetchImpl,
                apiKey: dependencies.apiKey,
                fallbackReason,
              }),
            ), {
              maxMs: Math.min(providerBudgetMs, deadline.remainingMs(350)),
              reserveMs: 350,
            });
          }

          // Grounded path: bound the grounded attempt below the full provider
          // ceiling so a genuine reserve remains for a same-deadline,
          // same-budget-reservation ungrounded fallback if it times out.
          // Every other grounded failure (400/429/5xx/malformed/empty) is
          // already resolved inside the legacy Gemini provider's bounded
          // internal fallback before it can reach this catch block, so only
          // a genuine stage timeout is handled here -- this targets exactly
          // the demonstrated gap (grounded timeouts never got any fallback)
          // without duplicating already-working failure handling.
          groundedTelemetry.attempted = true;
          const groundedMaxMs = Math.min(groundedStageBudgetMs, deadline.remainingMs(350));
          const groundedStart = now();
          let groundedValue;
          try {
            groundedValue = await deadline.run('age-provider-call-grounded', () => withAttemptAccounting(
              { provider: 'gemini', model: GEMINI_AGE_MODEL, fallbackReason, grounded: true },
              () => groundedProviderLookup(queryInfo, {
                deadline,
                maxMs: groundedMaxMs,
                reserveMs: 350,
                fetchImpl: dependencies.fetchImpl,
                apiKey: dependencies.apiKey,
                fallbackReason,
              }),
            ), {
              maxMs: groundedMaxMs,
              reserveMs: 350,
            });
          } catch (groundedError) {
            groundedTelemetry.durationMs = Math.max(0, now() - groundedStart);
            groundedTelemetry.failureCode = isTimeoutError(groundedError)
              ? 'STAGE_TIMEOUT'
              : (groundedError instanceof SmartLookupProviderError ? groundedError.code : 'PROVIDER_UNAVAILABLE');

            // Captured BEFORE the hasTime gate so a grounded timeout that
            // skips recovery still reports how much budget was actually left --
            // "no time remained" and "recovery ran and failed" are different
            // problems and were previously indistinguishable in logs.
            groundedTelemetry.remainingMsAfterGrounded = deadline.remainingMs(0);
            if (!isTimeoutError(groundedError)) throw groundedError;
            if (!deadline.hasTime(groundedFallbackMinRemainingMs, groundedFallbackReserveMs)) throw groundedError;

            groundedTelemetry.fallbackAttempted = true;
            const fallbackMaxMs = Math.min(providerBudgetMs, deadline.remainingMs(groundedFallbackReserveMs));
            const fallbackStart = now();
            try {
              const fallbackValue = await deadline.run('age-provider-call-fallback', () => withAttemptAccounting(
                { provider: 'gemini', model: GEMINI_AGE_MODEL, fallbackReason: 'grounded_timeout' },
                () => providerLookup(queryInfo, {
                  deadline,
                  maxMs: fallbackMaxMs,
                  reserveMs: groundedFallbackReserveMs,
                  fetchImpl: dependencies.fetchImpl,
                  apiKey: dependencies.apiKey,
                  fallbackReason: 'grounded_timeout',
                }),
              ), {
                maxMs: fallbackMaxMs,
                reserveMs: groundedFallbackReserveMs,
              });
              groundedTelemetry.fallbackDurationMs = Math.max(0, now() - fallbackStart);
              groundedTelemetry.fallbackSucceeded = true;
              groundedTelemetry.fallbackProvider = getSmartLookupProviderMetadata(fallbackValue).provider;
              groundedTelemetry.recovered = true;
              // Mark the shared resolved value itself (not just this
              // request's local groundedTelemetry) so a concurrent
              // "hitchhiker" request awaiting the same in-flight promise --
              // which never runs this branch itself -- still labels the
              // result as recovered instead of defaulting to false.
              if (fallbackValue && typeof fallbackValue === 'object') fallbackValue.__groundedFallbackRecovered = true;
              return fallbackValue;
            } catch (fallbackError) {
              groundedTelemetry.fallbackDurationMs = Math.max(0, now() - fallbackStart);
              groundedTelemetry.fallbackSucceeded = false;
              groundedTelemetry.fallbackProvider = fallbackError instanceof SmartLookupProviderError ? fallbackError.provider : null;
              // Preserve the original grounded timeout as the reported
              // error; the fallback attempt failing too still means "the
              // deadline could not produce a useful result."
              throw groundedError;
            }
          }

          groundedTelemetry.durationMs = Math.max(0, now() - groundedStart);
          const groundedMeta = getSmartLookupProviderMetadata(groundedValue);
          groundedTelemetry.succeeded = Boolean(groundedMeta.grounded)
            && Array.isArray(groundedMeta.groundedSources)
            && groundedMeta.groundedSources.length > 0;
          return groundedValue;
        })();
        if (audit) providerPromise.then(
          () => { providerPromise.__auditDiagnostics = recorder.diagnostics; },
          () => { providerPromise.__auditDiagnostics = recorder.diagnostics; },
        );
        inflightProviderRequests.set(cacheKey, providerPromise);
        providerPromise.finally(() => {
          if (inflightProviderRequests.get(cacheKey) === providerPromise) inflightProviderRequests.delete(cacheKey);
        }).catch(() => {});
      }

      try {
        // Ungrounded-only requests keep the existing providerBudgetMs
        // (6500ms) outer ceiling, sized for one provider call. A grounded
        // request's inner sequence -- rate limit, budget reserve, the
        // bounded grounded stage, and (on a grounded timeout) the bounded
        // same-deadline fallback -- is already self-limiting at each stage
        // via this same deadline, so the outer wait only needs to track the
        // true remaining route budget, not re-impose a shorter, single-call
        // sized ceiling on top of an already-bounded multi-stage sequence.
        // This never extends the total deadline: if the true 8500ms is
        // exhausted, the inner stages' own deadline.run calls (and this
        // outer wait, now watching the same remaining time) time out at
        // that same real boundary either way.
        const providerWaitMaxMs = useGrounded || nativeGeminiSearchEnabled || (retrievalFirstEnabled && isRetrievalFirstEligible(queryInfo, route))
          ? deadline.remainingMs(300)
          : Math.min(providerBudgetMs, deadline.remainingMs(300));
        rawProvider = await deadline.run('provider-result-wait', () => providerPromise, {
          maxMs: providerWaitMaxMs,
          reserveMs: 300,
        });
        if (inFlightShared && audit) {
          for (const item of providerPromise.__auditDiagnostics || []) recorder.captureDiagnostic(item);
        }
      } catch (error) {
        if (inFlightShared && audit) {
          for (const item of providerPromise.__auditDiagnostics || []) recorder.captureDiagnostic(item);
        }
        timings.providerMs = Math.max(0, now() - providerStart);
        // No AI result was produced: the logical lookup does not spend allowance.
        await session.refundUnproduced(redis);
        const errorCode = error?.code === 'RATE_LIMIT'
          ? 'RATE_LIMIT'
          : (CAPACITY_ERROR_CODES.has(error?.code)
            ? error.code
          : (isTimeoutError(error)
            ? 'PROVIDER_TIMEOUT'
            : (error instanceof SmartLookupProviderError ? error.code : 'PROVIDER_UNAVAILABLE')));
        // The aggregate PROVIDERS_UNAVAILABLE hides WHICH provider failed and
        // why, which makes a production provider outage undiagnosable from the
        // response alone. These are stable internal codes only -- never a raw
        // provider body, credential, query, or URL.
        const primaryProviderErrorCode = error?.primaryErrorCode || null;
        const fallbackProviderErrorCode = error?.fallbackErrorCode || null;
        const fallbackProviderStatus = error?.fallbackStatus || null;
        const fallbackProviderLatencyMs = error?.fallbackLatencyMs ?? null;
        const fallbackProviderModel = error?.fallbackModel || null;
        // Every real provider request this lookup made, including failed native
        // calls that fell through and calls still in flight when the route
        // deadline fired (recorded by the providers themselves).
        const actualAttempts = recorder.totalCount();
        const attemptMetrics = actualAttempts
          ? await recordSharedProviderAttempts(providerPromise, recordAttempts, redis, 'age', actualAttempts, deadline, {
              stage: 'age-provider-attempt-metrics',
              maxMs: CACHE_WRITE_BUDGET_MS,
              now,
            })
          : { actualProviderAttemptCount: 0 };
        // PROVIDERS_UNAVAILABLE means the xAI fallback was actually attempted
        // (and also failed) before this error surfaced; every other code means
        // xAI was never reached, so fallbackUsed must stay false here.
        // A recognized product-family/model-line/brand-category query
        // degrades to its deterministic card instead of an empty
        // "unavailable" result -- this is the graceful-degradation fix: the
        // provider attempt failing (timeout, rate limit, or budget
        // exhaustion) never erases evidence the classifier already had.
        // This is a purely deterministic, non-AI result, so fallbackKind
        // (not groundedFallback) is what labels it -- see
        // degradeToDeterministicFallback above.
        const degraded = degradeToDeterministicFallback(errorCode);
        const result = finalizeTimings(degraded
          || createUnavailableSmartAgeResult(queryInfo, {
              source: 'fallback',
              evidenceSource: 'none',
              cacheStatus,
              providerAttempted: errorCode !== 'RATE_LIMIT'
                && !CAPACITY_ERROR_CODES.has(errorCode)
                && (errorCode !== 'PROVIDER_RATE_LIMIT' || actualAttempts > 0),
              fallbackUsed: errorCode === 'PROVIDERS_UNAVAILABLE',
              timings,
              errorCode,
              notes: errorCode === 'RATE_LIMIT'
                ? 'Smart Lookup provider capacity is temporarily limited. Local and cached lookups remain available.'
                : (CAPACITY_ERROR_CODES.has(errorCode)
                  ? 'Smart Lookup provider capacity is temporarily limited. Please try again tomorrow.'
                  : (errorCode === 'PROVIDER_RATE_LIMIT'
                    ? 'Live research is briefly rate limited. Local and cached lookups remain available; please try again in a minute.'
                    : undefined)),
            }), timings, deadline);
        if (primaryProviderErrorCode) result.providerErrorCode = primaryProviderErrorCode;
        if (fallbackProviderErrorCode) result.fallbackProviderErrorCode = fallbackProviderErrorCode;
        if (fallbackProviderStatus) result.fallbackProviderStatus = fallbackProviderStatus;
        if (fallbackProviderLatencyMs != null) result.fallbackProviderLatencyMs = fallbackProviderLatencyMs;
        if (fallbackProviderModel) result.fallbackProviderModel = fallbackProviderModel;
        scheduleAgeCacheWrite(result);
        logFinalResult(result, {
          timeoutStage: isTimeoutError(error) ? 'provider' : null,
          budgetStatus: error.budgetResult?.status || budgetResult?.status || null,
          logicalLookupCount: error.budgetResult?.logicalLookupCount ?? budgetResult?.logicalLookupCount ?? null,
          actualProviderAttemptCount: attemptMetrics.actualProviderAttemptCount ?? actualAttempts,
          groundedTelemetry,
        inFlightShared,
        });
        return res.status(degraded ? 200 : (errorCode === 'RATE_LIMIT' ? 429 : 200)).json(result);
      }
      timings.providerMs = Math.max(0, now() - providerStart);

      const retrievalResult = rawProvider?.[RETRIEVAL_FIRST_RESULT];
      if (retrievalResult) {
        audit?.setDecision({ resultBranch: 'retrieval-first' });
        session.markAiProduced();
        const actualAttempts = recorder.totalCount();
        const attemptMetrics = await recordSharedProviderAttempts(providerPromise, recordAttempts, redis, 'age', actualAttempts, deadline, {
          stage: 'age-provider-attempt-metrics', maxMs: CACHE_WRITE_BUDGET_MS, now,
        });
        if (retrievalResult.resultType === 'retrieval-identity' && retrievalResult.identityConfidence === 'high'
          && retrievalResult.sources.length) scheduleAgeCacheWrite(retrievalResult);
        finalizeTimings(retrievalResult, timings, deadline);
        logFinalResult(retrievalResult, { budgetStatus: budgetResult?.status || null,
          logicalLookupCount: budgetResult?.logicalLookupCount ?? null,
          actualProviderAttemptCount: attemptMetrics.actualProviderAttemptCount ?? actualAttempts,
          inFlightShared });
        return res.status(200).json(retrievalResult);
      }

      const nativeResult = rawProvider?.[NATIVE_GEMINI_SEARCH_RESULT];
      if (nativeResult) {
        session.markAiProduced();
        const postStart = now();
        // The provider-only payload is judged before normalization can echo the
        // request's identity into the result; the normalized result is then
        // checked again as defense in depth.
        const nativeIdentity = nativeProviderIdentityPayload(nativeResult);
        const nativeInput = hasUnsupportedFormattingOnlyMatch(nativeIdentity, queryInfo, nativeResult.sources, retrievalEvidenceRows)
          ? withoutNativeYearClaims(nativeResult) : nativeResult;
        const providerIdentityOk = isSmartAgeProductCompatible(nativeIdentity, queryInfo);
        let result = providerIdentityOk
          ? mapNativeGeminiSearchResult(nativeInput, queryInfo, {
            cacheStatus,
            timings,
            currentYear,
          })
          : null;
        audit?.setDecision({ resultBranch: 'native' });
        if (!result || !isSmartAgeProductCompatible(result, queryInfo)) {
          audit?.setDecision({ nativeRejectionReason: providerIdentityOk
            ? 'UNRELATED_MODEL:normalized-result' : 'UNRELATED_MODEL:provider-identity' });
          result = degradeToDeterministicFallback('UNRELATED_MODEL')
            || createUnavailableSmartAgeResult(queryInfo, { cacheStatus, errorCode: 'UNRELATED_MODEL', timings });
        }
        timings.postProcessMs = Math.max(0, now() - postStart);
        const nativeAttempts = recorder.totalCount();
        const attemptMetrics = await recordSharedProviderAttempts(providerPromise, recordAttempts, redis, 'age', nativeAttempts, deadline, {
          stage: 'age-provider-attempt-metrics',
          maxMs: CACHE_WRITE_BUDGET_MS,
          now,
        });
        scheduleAgeCacheWrite(result);
        finalizeTimings(result, timings, deadline);
        logFinalResult(result, {
          actualProviderAttemptCount: attemptMetrics.actualProviderAttemptCount ?? nativeAttempts,
          groundedTelemetry,
          inFlightShared,
        });
        return res.status(200).json(result);
      }

      const postStart = now();
      let result;
      let providerMetadata = null;
      audit?.setDecision({ resultBranch: 'legacy' });
      try {
        // Read which provider actually served this result instead of assuming
        // the primary provider succeeded.
        providerMetadata = getSmartLookupProviderMetadata(rawProvider);
        const groundedWithSources = Boolean(providerMetadata.grounded)
          && Array.isArray(providerMetadata.groundedSources)
          && providerMetadata.groundedSources.length > 0;
        // Read the marker off the resolved value itself (not the local
        // groundedTelemetry object): a concurrent request that shared this
        // provider call without running the fallback branch itself still
        // needs to label the shared result correctly.
        const groundedFallbackRecovered = Boolean(rawProvider && rawProvider.__groundedFallbackRecovered);
        const providerOptions = {
          queryInfo,
          source: providerMetadata.provider,
          originSource: providerMetadata.provider,
          // An OpenAI answer counts as web-researched ONLY when the search
          // tool actually returned citations; otherwise it is labelled as an
          // ungrounded estimate so the card never claims web verification it
          // does not have. SOURCES is a separate gate in result-schema.js.
          evidenceSource: providerMetadata.provider === 'xai'
            ? (groundedWithSources ? 'xai-web' : 'xai-ungrounded')
            : (providerMetadata.provider === 'openai'
              ? (groundedWithSources ? 'openai-web' : 'openai-ungrounded')
              : (providerMetadata.provider === 'groq'
                ? 'groq-ungrounded'
                : (providerMetadata.provider === 'serper'
                  ? 'serper-extracted'
                  : (providerMetadata.provider === 'local-db'
                    ? 'local-db'
                    : (groundedWithSources ? 'gemini-grounded' : 'gemini-ungrounded'))))),
          groundedSources: groundedWithSources ? providerMetadata.groundedSources : [],
          webSearchUsed: providerMetadata.webSearchUsed === true,
          retrievedAt: groundedWithSources ? new Date().toISOString() : null,
          groundedFallback: groundedFallbackRecovered,
          // Real AI produced this result --
          // 'ungrounded-provider' only when the grounded attempt actually
          // timed out and this closed-book call recovered it; 'none' for
          // an ordinary (non-recovered) provider success.
          fallbackKind: groundedFallbackRecovered ? 'ungrounded-provider' : 'none',
          cacheStatus,
          providerAttempted: providerAttemptCountFromMetadata(providerMetadata) > 0,
          fallbackUsed: providerMetadata.fallbackUsed,
          timings,
          currentYear,
        };
        const providerInput = hasUnsupportedFormattingOnlyMatch(rawProvider, queryInfo, providerOptions.groundedSources, retrievalEvidenceRows)
          ? withoutYearClaims(rawProvider) : rawProvider;
        const validatedProvider = normalizeSmartAgeResult(providerInput, providerOptions);
        if (!isSmartAgeProductCompatible(providerInput, queryInfo)) throw new SmartLookupValidationError('UNRELATED_MODEL');
        const hinted = applyEraHints(validatedProvider, queryInfo.normalizedQuery);
        result = normalizeSmartAgeResult(hinted, { ...providerOptions, lifecycleAlreadyValidated: true,
          lifecycleProvenance: validatedProvider[LIFECYCLE_PROVENANCE] });
        if (!isSmartAgeProductCompatible(result, queryInfo)) throw new SmartLookupValidationError('UNRELATED_MODEL');
        if (providerMetadata.model) result.providerModel = providerMetadata.model;
        session.markAiProduced();
      } catch (error) {
        audit?.setDecision({ legacyRejectionReason: error?.code || 'INVALID_PROVIDER_RESULT' });
        timings.postProcessMs = Math.max(0, now() - postStart);
        await session.refundUnproduced(redis);
        const invalidAttempts = recorder.totalCount();
        const attemptMetrics = await recordSharedProviderAttempts(providerPromise, recordAttempts, redis, 'age', invalidAttempts, deadline, {
          stage: 'age-provider-attempt-metrics',
          maxMs: CACHE_WRITE_BUDGET_MS,
          now,
        });
        const degraded = degradeToDeterministicFallback(error?.code || 'INVALID_PROVIDER_RESULT');
        result = degraded
          || createUnavailableSmartAgeResult(queryInfo, {
              source: 'fallback',
              evidenceSource: 'none',
              cacheStatus,
              providerAttempted: true,
              fallbackUsed: Boolean(providerMetadata?.fallbackUsed),
              timings,
              errorCode: error?.code || 'INVALID_PROVIDER_RESULT',
            });
        finalizeTimings(result, timings, deadline);
        scheduleAgeCacheWrite(result);
        logFinalResult(result, {
          budgetStatus: budgetResult?.status || null,
          logicalLookupCount: budgetResult?.logicalLookupCount ?? null,
          actualProviderAttemptCount: attemptMetrics.actualProviderAttemptCount ?? invalidAttempts,
          groundedTelemetry,
        inFlightShared,
        });
        return res.status(200).json(result);
      }
      timings.postProcessMs = Math.max(0, now() - postStart);
      // Counts every real request (a recovered grounded timeout, a failed native
      // call that fell through, Groq fallbacks), not one inferred per result.
      const actualAttempts = recorder.totalCount();
      const attemptMetrics = await recordSharedProviderAttempts(providerPromise, recordAttempts, redis, 'age', actualAttempts, deadline, {
        stage: 'age-provider-attempt-metrics',
        maxMs: CACHE_WRITE_BUDGET_MS,
        now,
      });

      scheduleAgeCacheWrite(result);

      finalizeTimings(result, timings, deadline);
      logFinalResult(result, {
        budgetStatus: budgetResult?.status || null,
        logicalLookupCount: budgetResult?.logicalLookupCount ?? null,
        actualProviderAttemptCount: attemptMetrics.actualProviderAttemptCount ?? actualAttempts,
        groundedTelemetry,
        inFlightShared,
      });
      return res.status(200).json(result);
    } catch (error) {
      await session.refundUnproduced(redis);
      const degraded = degradeToDeterministicFallback(isTimeoutError(error) ? 'TOTAL_DEADLINE' : 'INTERNAL_ERROR');
      const result = finalizeTimings(degraded
        || createUnavailableSmartAgeResult(queryInfo, {
            source: 'fallback',
            evidenceSource: 'none',
            cacheStatus,
            providerAttempted: false,
            timings,
            errorCode: isTimeoutError(error) ? 'TOTAL_DEADLINE' : 'INTERNAL_ERROR',
          }), timings, deadline);
      logFinalResult(result, { timeoutStage: isTimeoutError(error) ? error.stage || 'unknown' : null });
      return res.status(200).json(result);
    }
  }

  return async function handler(req, res) {
    // Diagnostic-audit display acknowledgement shares this function (Hobby plan
    // function cap). Dispatched before audit creation, quota, recorder, routing
    // and provider work, so it can only run the update-only acknowledgement.
    if (isDiagnosticAuditAck(req)) {
      const ackEnv = dependencies.env || process.env;
      return handleDiagnosticAuditAck(req, res, {
        env: ackEnv,
        getRedis: () => dependencies.auditRedis || dependencies.redis || redisFactory(ackEnv),
      });
    }
    // Smart Lookup V2 (SMART_LOOKUP_V2=preview|on). Self-contained, with its own limits and
    // spend ceiling; the pipeline below stays the control and the rollback.
    if (shouldUseV2(req, dependencies.env || process.env)) {
      return handleSmartLookupV2(req, res, {
        env: dependencies.env || process.env,
        redis: dependencies.redis,
        redisFactory: dependencies.redisFactory,
        fetchImpl: dependencies.fetchImpl,
        now,
        logger,
      });
    }
    let audit = null;
    try {
      if (auditEnabled(dependencies.env || process.env)) {
        if (req.method === 'POST' && !validateRequestBody(req.body || {}).error) {
          audit = createDiagnosticAudit({
            env: dependencies.env || process.env,
            redisFactory: dependencies.redisFactory || createRedisClient,
            redis: dependencies.auditRedis || dependencies.redis || null,
            now,
          });
          audit?.setInput(typeof req.body.rawQuery === 'string' ? req.body.rawQuery : '', req.body.notes);
        }
      }
    } catch (_) { audit = null; }
    const recorder = createAttemptRecorder({
      route: 'age',
      requestId: audit?.id || createRequestId(req, 'age'),
      logger,
      auditEnabled: Boolean(audit),
      auditEnv: dependencies.env || process.env,
    });
    const session = quotaMeter.createSession({ req, route: 'age' });
    recorder.setTelemetryExtras(() => session.telemetry());

    // Remember the reply so the request can be bucketed and its outcome counted
    // once the handler is done (and, with metering on, settled: an unproduced AI
    // lookup refunded, traffic counters written). All best effort and after the
    // reply was built; nothing here can change it.
    let payload = null;
    let routeDecision = null;
    const sendJson = res.json.bind(res);
    res.json = (body) => {
      payload = audit && body && typeof body === 'object'
        ? { ...body, auditId: audit.id }
        : body;
      return sendJson(payload);
    };
    // Local, verified and deterministic answers must stay Redis-free (tests pin
    // this), so a client is only created for the counters when metering is on --
    // the same rule settle() already follows -- or when this request already
    // used Redis.
    const getRedis = () => session.redis || (session.enabled ? (dependencies.redis || redisFactory()) : null);
    return runWithAttemptRecorder(recorder, async () => {
      try {
        return await handleAgeRequest(
          req,
          res,
          recorder,
          session,
          (decision) => { routeDecision = decision; },
          audit,
        );
      } finally {
        if (audit) {
          try {
            await audit.finish(payload, res.statusCode, recorder);
          } catch (_) {
            /* diagnostic only */
          }
        }
        if (session.enabled) {
          await session.settle({
            getRedis: () => dependencies.redis || redisFactory(),
            outcome: classifyLookupOutcome(payload, res.statusCode),
          });
        }
        await recordOutcomeCounters({ getRedis, payload, statusCode: res.statusCode, recorder, session, retry: req?.body?.retry === true, routeDecision });
      }
    });
  };

  // Daily outcome counters (status, reason, year signal, route mode and per-mode
  // cost). Independent of quota metering; best effort, bounded, never throws.
  async function recordOutcomeCounters({ getRedis, payload, statusCode, recorder, session, retry, routeDecision }) {
    try {
      const hasOutcome = classifyLookupOutcome(payload, statusCode);
      if (!hasOutcome && !routeDecision) return;
      const summary = recorder.summary();
      const entries = [...(hasOutcome ? buildOutcomeCounterEntries({
        payload,
        summary,
        attempts: recorder.totalCount(),
        creditCounted: Boolean(session.decision?.counted),
        retry,
      }) : []), ...routeDecisionCounterEntries(routeDecision)];
      if (!entries.length) return;
      let redis = null;
      try { redis = getRedis(); } catch (_) { redis = null; }
      if (redis) await recordUsageEventCounts(redis, 'age', entries, now());
    } catch (_) { /* counters must never affect a reply */ }
  }
}

export default createAgeLookupHandler();
