// Hand-written declarations for seo-client.mjs — the ONE DataForSEO transport
// (S34), so its TypeScript consumers (`lib/dataforseo-*.ts`, the rank cron)
// import a typed surface instead of an implicit `any`.
//
// WHY THIS FILE RATHER THAN `allowJs` ON THE CONSUMING PROJECTS. That flag
// makes the .mjs a program member, which is what `apps/web/tsconfig.json`
// wants for its own services; turning it on for the root and db projects to
// get one import typed pulls every .mjs they can reach into two more programs
// and still types nothing at the boundary — the facade would keep casting. A
// declaration is this repo's way of exposing a .mjs to a consumer
// (`seo-sql.d.mts`, `scripts/dogfood-tag.d.mts`), and it is the one that makes
// the seam checked.
//
// IT DECLARES THE TRANSPORT SURFACE AND NOTHING ELSE. seo-client.mjs also
// exports the SERP readers, the quote arithmetic and the throttle's own
// internals, which are used from .mjs services that need no declarations; a
// consumer that wants one of those adds it here, deliberately.

/** One task's worth of a reply, read out of the envelope. */
export interface DataForSeoFailedTask {
  id: string;
  statusCode: number;
  message: string;
  tag: string | null;
  costUsd: number | null;
}

export interface DataForSeoResultShape<T> {
  results: T[];
  emptyTasks: string[];
  taskIds: string[];
  createdTasks: Array<{ id: string; tag: string | null }>;
  pending: string[];
  pendingTasks: Array<{ id: string; tag: string | null }>;
  failedTasks: DataForSeoFailedTask[];
  costUsd: number;
  taskCostSumUsd: number;
  taskCostReported: boolean;
  taskData: Array<Record<string, unknown>>;
}

/** What `ctx` carries: the env the credential is built from, the base URL, and
 *  the two waits. Every field optional, as the .mjs defaults them. */
export interface DataForSeoCtx {
  env?: Record<string, string | undefined>;
  baseUrl?: string;
  timeoutMs?: number;
  throttleWaitMs?: number;
}

export declare class DataForSeoError extends Error {
  constructor(
    message: string,
    statusCode: number,
    retryable: boolean,
    haltTenant?: boolean,
    contractDrift?: boolean,
    fromEnvelope?: boolean,
    envelope?: { costUsd: number | null; taskCount: number } | null,
  );
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly haltTenant: boolean;
  readonly contractDrift: boolean;
  readonly fromEnvelope: boolean;
  readonly envelope: { costUsd: number | null; taskCount: number } | null;
}

export declare class DataForSeoMeteringError extends DataForSeoError {
  constructor(message: string);
}

/** OUR ceiling, not the vendor's, and weather rather than a verdict: the same
 *  request works a few seconds later. */
export declare class VendorThrottleSaturated extends Error {
  readonly lane: string;
  readonly scope: string;
  readonly retryAfterSeconds: number;
}

export declare function dataForSeoPost<T = unknown>(
  path: string,
  payload: unknown[],
  ctx?: DataForSeoCtx,
): Promise<DataForSeoResultShape<T>>;

export declare function dataForSeoGet<T = unknown>(
  path: string,
  ctx?: DataForSeoCtx,
): Promise<DataForSeoResultShape<T>>;

export declare function postWithRetry<T = unknown>(
  path: string,
  payload: unknown[],
  ctx?: DataForSeoCtx,
  sleep?: (ms: number) => Promise<void>,
): Promise<DataForSeoResultShape<T>>;

export declare function dataForSeoAccount(ctx?: DataForSeoCtx): Promise<{
  balanceUsd: number;
  dailyLimitAccountWide: number | null;
  price: Record<string, unknown> | null;
}>;

export declare function dataForSeoPriceMap(
  ctx?: DataForSeoCtx,
): Promise<Record<string, unknown> | null>;

export declare function serpTaskPostUsdPerPage(
  price: Record<string, unknown> | null,
): number | null;

export declare function authHeader(env: Record<string, string | undefined>): string;
export declare function hasDataForSeoCredentials(env: Record<string, string | undefined>): boolean;
export declare function classifyHttp(status: number): boolean;
export declare function isRetryableCode(statusCode: number): boolean;
export declare function isCompleteBatch(result: { failedTasks: unknown[]; pending: unknown[] }): boolean;

export declare const HALT_TENANT_CODES: ReadonlySet<number>;
export declare const CONTRACT_DRIFT_CODE: number;
export declare const MAX_TASKS_PER_POST: number;
export declare const MAX_CONCURRENT_REQUESTS: number;

/** The throttle's own handles. `resetVendorThrottle` is for tests, which stand
 *  in for runs that would not share a process. */
export declare function acquireVendorSlot(opts: {
  path: string;
  credential: string;
  waitMs?: number;
  now?: () => number;
}): Promise<{ release: () => void }>;
export declare function vendorCredentialKey(env?: Record<string, string | undefined>): string;
export declare function resetVendorThrottle(): void;
export declare const DB_BACKED_PERMITS_PER_PROCESS: number;
export declare const SERP_PERMITS_PER_PROCESS: number;

// ── The SERP and keyword readers, declared because a declaration file shadows
//    inference for EVERY importer: a name that is not here is not importable
//    from TypeScript at all, however plainly the .mjs exports it.

/** One page of results — the vendor bills per page of ten. */
export declare const SERP_PAGE_SIZE: number;
/** The pinned per-page rate, MEASURED 2026-08-13 and labelled as not
 *  re-checked wherever it is quoted. */
export declare const SERP_TASK_POST_USD_PER_PAGE_PINNED: number;
export declare function pagesForDepth(depth: number): number;
export declare function normaliseDepth(depth: number): number;
export declare function quoteSerpBatch(input: {
  keywords: number;
  depth: number;
  runsPerMonth: number;
  usdPerPage?: number | null;
}): {
  depth: number;
  pages: number;
  keywords: number;
  runsPerMonth: number;
  usdPerRun: number;
  usdPerMonth: number;
  live: boolean;
  basis: string;
};

/** What a SERP is allowed to say: a position, or "not seen within the depth we
 *  paid for". Never "not ranking". */
export declare function rankOf(
  items: unknown,
  targetDomain: string,
  depth: number,
): { kind: 'ranked'; position: number; url: string | null } | { kind: 'not_seen_within'; depth: number };
/** Every other site on a SERP already bought (CVL-621: by the site behind each result, never Google's redirect). */
export declare function competitorsWithin(
  items: unknown,
  targetDomain: string,
  depth: number,
): Array<{ domain: string; position: number; url: string | null }>;
export declare function rankSentence(
  observation: { kind: string; position?: number; depth?: number },
  depth: number,
): string;
/** The manual's fifth case: items_count 0 with se_results_count > 0 is OUR
 *  parse failure, never "not ranking". */
export declare function isParseFailure(input: { itemsCount: number; seResultsCount: number }): boolean;

export declare function normaliseDomain(value: unknown): string;

export declare function linkGapRequest(
  tenantDomain: string,
  competitors: readonly string[],
  opts?: { limit?: number },
): {
  payload: Array<{ targets: Record<string, string>; exclude_targets: string[]; limit?: number }>;
  targets: Map<number, string>;
  kept: string[];
  dropped: string[];
};
/** U6 — stored as `asked_as` on every pull (migration 0217). */
export declare const LINK_GAP_ASKED_AS: string;
/** `results` are the task's result entries; the rows are each one's `items`. */
export declare function readLinkGap(
  results: unknown,
  targets: Map<number, string>,
  tenantDomain: string,
): Array<{ referringDomain: string; linksTo: string[]; missingFrom: string[] }>;

/** S34 — the keyword gap, and the two readers that turn a Labs reply into
 *  rows. A figure the reply did not carry is null, never 0. */
export declare const KEYWORD_GAP_PATH: string;
export declare const KEYWORD_GAP_ROW_LIMIT: number;
export declare function keywordGapRequest(
  rivalDomain: string,
  tenantDomain: string,
  opts?: { locationCode?: number; languageCode?: string; limit?: number },
): { payload: Array<Record<string, unknown>>; rival: string; tenant: string };
export declare function readKeywordGap(
  items: unknown,
  rivalDomain: string,
): Array<{
  keyword: string;
  rivalDomain: string;
  volume: number | null;
  providerPosition: number | null;
  url: string | null;
}>;
export declare function readRankedKeywords(items: unknown): Array<{
  keyword: string;
  volume: number | null;
  providerPosition: number | null;
  url: string | null;
}>;

/** The tracked-prompt panel search (S20's AI visibility lane). Declared here
 *  because the scheduled half of that lane is TypeScript and posts to it
 *  through the typed facade; the owner-pressed half imports the same constant
 *  from the .mjs directly. */
export declare const LLM_MENTIONS_SEARCH_PATH: string;
