// radar-7: score one sealed DefiLlama snapshot into a ranked board of
// protocols that have not recorded a token yet.
//
// Two questions are answered per row, and they are kept apart on purpose
// because mixing them is how earlier generations went wrong:
//
// 1. What would this protocol be worth if it had a token?
//    Traded protocols in the same snapshot are the training set. The
//    target is log(market cap / TVL). A category offset (median ratio,
//    shrunk toward the global median with K=10) plus candidate terms
//    (log TVL, 7-day growth, age, chain count) fitted by least squares.
//    A term survives only if it cuts BOTH walk-forward and five-fold
//    log-MAE by at least 1%; otherwise it is reported as dropped.
//    On this snapshot only log TVL survives, so implied value is
//    TVL * exp(category offset + intercept + slope * log TVL), >= $1.
//    A long battery of alternatives (piecewise/quadratic size, per-
//    category slopes, recency weighting, K scans, trimmed fits, ridge
//    category effects, interactions) never beat that on all three
//    log-MAE splits, so the value fit is deliberately unchanged:
//    walk-forward 1.5228, five-fold 1.5467, leave-one-out 1.5643.
//
// 2. What are the odds it ever records a token, given it has not yet?
//    This is a conditional (survival) quantity, not a prevalence one.
//    For matched peers we read the tokenized share by the row's age,
//    R_a, and by the oldest cohort's age, R_old, then report
//    (R_old - R_a) / (1 - R_a): of peers still unrecorded at this age,
//    the share recorded by the oldest age. Peer matching, fallback
//    widening, empirical-Bayes shrinkage (m=8) and the [0.02, 0.98]
//    clip are documented at survivalOdds below.
//
//    The board does not use the raw matched estimator (M2) alone. It
//    uses an equal-weight ensemble: half of M2 damped a quarter toward
//    the category-only rate, half of the no-growth variant (NG):
//      odds = 0.5 * (0.75*M2 + 0.25*catOnly) + 0.5 * NG
//    Equal weights are intentional: fitting the blend weight on the
//    validation would tune on the test. Measured on 20x stratified
//    50/50 holdouts (seed 20261130, truth from each test set's own
//    band rates), ensemble band MAE is 0.0381 on the primary split
//    set and 0.0363 on the second, against M2's 0.0390 / 0.0374
//    (paired about -3.4 / -3.7 SE); cell MAE also improves (about
//    -3.0 / -2.3 SE) and leave-one-listing-year-out error is 0.0350
//    against M2's 0.0402. The old prevalence logistic, asked the same
//    forward question, scores far worse because its category dummies
//    are level effects whose implied forward odds collapse for old
//    rows. Rows with no listed date have no age, hence no survival
//    odds; they alone fall back to the banked G4 prevalence logistic
//    and are labelled g4-fallback so the two quantities never blend
//    silently.
//
// Ranges come from the model's own out-of-fold errors (middle half,
// per category where there are enough errors, shrunk otherwise), and
// measured coverage is printed rather than assumed. Every protocol
// lands in exactly one lane (ranked, traded, or excluded with a
// reason); traded rows are shown for comparison, never ranked.
// Everything is deterministic: fixed seeds, no clock, no network.

/** One protocol exactly as the sealed snapshot stores it (ten fields). */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The snapshot document as a whole. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Raised when a snapshot is not in a shape this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** Version label printed on the dashboard. */
export const MODEL_VERSION = 'radar-7';

/** Traded rows carried into the live comparison view, by market cap. */
export const LIVE_ROWS = 24;

/** Minimum traded protocols before a category median is used at all. */
export const CATEGORY_MIN_N = 5;
/** Category-median shrinkage strength: weight n / (n + this). K=10. */
export const CATEGORY_SHRINK = 10;
/** A term must improve both held-out errors by at least this fraction. */
export const KEEP_IMPROVEMENT = 0.01;
/** Minimum out-of-fold errors before a category range is used. */
export const RANGE_MIN_N = 8;
/** Category-range shrinkage strength: weight n / (n + this). */
export const RANGE_SHRINK = 8;
/** Bootstrap refits behind each rank range (seeded, deterministic). */
export const BOOTSTRAP_REFITS = 200;
/** Bootstrap seed; the build never reads a clock or Math.random. */
export const BOOTSTRAP_SEED = 0x52414441;
/** Deposit tiers each farm plan is priced at, in dollars. */
export const DEPOSIT_TIERS = [50, 250, 1000] as const;
/** Farmer densities reported by the sensitivity table ($ TVL/farmer). */
export const FARM_DENSITIES = [1000, 2000, 5000, 10000] as const;
/** Minimum protocols before a category earns an odds-logistic dummy. */
export const ODDS_DUMMY_MIN_N = 10;
/** L2 penalty on odds-logistic weights (intercept unpenalised). */
export const ODDS_LAMBDA = 1;
/** Gradient-descent passes for final and ten-fold odds fits. */
export const ODDS_ITERS = 3000;
/** Passes for inner folds of nested odds selection. */
export const ODDS_INNER_ITERS = 1500;
/** Odds-logistic learning rate. */
export const ODDS_LEARNING_RATE = 0.5;
/** Prevalence odds are clamped here so no row claims certainty. */
export const ODDS_CLAMP_LOW = 0.02;
export const ODDS_CLAMP_HIGH = 0.95;
/** Survival forward odds are floored/capped here: [0.02, 0.98]. */
export const SURVIVAL_CLAMP_LOW = 0.02;
export const SURVIVAL_CLAMP_HIGH = 0.98;
/** M2 peer match: same category, |d log TVL| <= this, same growth bucket. */
export const SURVIVAL_SIZE_WIN = 0.5;
/** Below this many peers the match widens: drop growth, size, category. */
export const SURVIVAL_MIN_PEERS = 15;
/** Empirical-Bayes pseudo-counts toward the pool-wide window rate. */
export const SURVIVAL_EB_M = 8;
/** R(a) window half-width (days), widening when too few peers fall in. */
export const SURVIVAL_WINDOW_DAYS = 180;
export const SURVIVAL_WINDOW_WIDE_DAYS = 365;
/** R_old window [oldest-365, oldest], widening down to this bound. */
export const SURVIVAL_OLD_WINDOW_DAYS = 365;
export const SURVIVAL_OLD_WIDE_LOWER = 1095;
/** Minimum peers inside a window for its rate to be usable. */
export const SURVIVAL_MIN_WINDOW_PEERS = 8;
/** G4 prevalence logistic (no-age rows only): F features + chain dummies. */
export const G4_LAMBDA = 5;
export const G4_DUMMY_MIN_N = 20;
export const G4_ITERS = 3000;
/** Seed for survival-validation stratified splits (LCG). */
export const SURVIVAL_VALIDATION_SEED = 20261130;
/** Repeats of the stratified 50/50 survival holdout. */
export const SURVIVAL_VALIDATION_REPEATS = 20;

/** Farm assumptions, stated openly because verdicts depend on them. */
export const FARM = {
  /** Share of implied launch value assumed to reach farmers. */
  allocation_share: 0.05,
  /** Assumed TVL per farmer when splitting that allocation. */
  tvl_per_farmer_usd: 5000,
  /** Minimum expected net per active hour for a farm verdict ($). */
  min_net_per_hour_usd: 5,
  /** Minimum launch odds for a farm verdict. */
  min_odds: 0.3,
} as const;

/** Lane accounting: each protocol occupies exactly one lane. */
export type Lane =
  | 'watchlist-ranked'
  | 'pre-token-ranked'
  | 'traded'
  | 'excluded-wrapped'
  | 'excluded-versioned'
  | 'excluded-exchange'
  | 'excluded-cex';

/** Board segment relative to the house watchlist / floor. */
export type Segment = 'watchlist' | 'early' | 'extended';

/** One farm step before it is flattened to a string. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** Verdict at one deposit tier, same bar as the row verdict. */
export interface TierEconomics {
  capital_usd: number;
  net_per_hour_usd: number;
  verdict: 'farm' | 'skip';
}

/** Costed farm economics behind a row's verdict. */
export interface FarmEconomics {
  capital_usd: number;
  gas_usd: number;
  active_hours: number;
  expected_gross_usd: number;
  expected_net_usd: number;
  net_per_hour_usd: number;
  verdict: 'farm' | 'skip';
  verdict_reason: string;
  /** Odds where expected net is zero; above 1 means never breaks even. */
  break_even_odds: number;
  /** Per-tier verdicts; allocation share scales with tier capital. */
  tiers: TierEconomics[];
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  segment: Segment;
  age_days: number | null;
  implied_value_usd: number;
  interval_low_usd: number;
  interval_high_usd: number;
  launch_odds: number;
  /** Survival ensemble, or G4 logistic when the row has no age. */
  odds_source: 'survival' | 'g4-fallback';
  /** Peer-match fallback level 0..3, or null for g4-fallback rows. */
  survival_level: number | null;
  /** G4 prevalence odds shown beside survival odds for contrast. */
  g4_odds: number;
  /** Implied value x odds x 5% farmer share. */
  expected_value_usd: number;
  /** p10/p90 rank over 200 bootstrap refits; always contains rank. */
  rank_low: number;
  rank_high: number;
  break_even_odds: number;
  economics: FarmEconomics;
  model: {
    category_multiple: number;
    size_coefficient: number;
    intercept: number;
    predicted_ratio: number;
    age_days: number | null;
  };
  farm_steps: string[];
  /** Dated farm milestones derived from the snapshot date. */
  timeline: TimelineMilestone[];
}

/** One dated farm-timeline milestone. */
export interface TimelineMilestone {
  label: string;
  date: string;
}

/** Board row trimmed for the dashboard's data.js. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  segment: Segment;
  implied_value_usd: number;
  interval_low_usd: number;
  interval_high_usd: number;
  launch_odds: number;
  odds_source: 'survival' | 'g4-fallback';
  survival_level: number | null;
  g4_odds: number;
  expected_value_usd: number;
  rank_low: number;
  rank_high: number;
  break_even_odds: number;
  verdict: 'farm' | 'skip';
  net_per_hour_usd: number;
  gas_usd: number;
  active_hours: number;
  capital_usd: number;
  expected_gross_usd: number;
  category_multiple: number;
  predicted_ratio: number;
  /** Eight nearest same-category traded peers by |d log TVL|. */
  nearest_peers: NearestPeer[];
  tiers: TierEconomics[];
  farm_steps: string[];
  timeline: TimelineMilestone[];
}

/** One priced peer in a row's decomposition panel. */
export interface NearestPeer {
  slug: string;
  name: string;
  tvl_usd: number;
  mcap_usd: number;
  cap_to_tvl: number;
  model_ratio: number;
}

/** Already-traded protocol shown at market value for comparison. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_to_tvl: number | null;
  model_ratio: number | null;
  log_error: number | null;
}

/** Lane count for the cover accounting strip. */
export interface LaneCount {
  lane: Lane;
  count: number;
  description: string;
}

/** A candidate term, kept or dropped, with its held-out errors. */
export interface TermReport {
  term: string;
  kept: boolean;
  walk_forward_mae: number;
  five_fold_mae: number;
}

/** Price-scale relative-error view at one walk-forward split. */
export interface RelErrView {
  split: string;
  model_rel_mae: number;
  baseline_rel_mae: number;
  ratio: number;
}

/** Held-out validation numbers printed for checking. */
export interface ValidationReport {
  comps: number;
  baseline_walk_forward_mae: number;
  model_walk_forward_mae: number;
  walk_forward_ratio: number;
  baseline_five_fold_mae: number;
  model_five_fold_mae: number;
  five_fold_ratio: number;
  baseline_loo_mae: number;
  model_loo_mae: number;
  loo_ratio: number;
  baseline_ten_fold_mae: number;
  model_ten_fold_mae: number;
  ten_fold_ratio: number;
  baseline_walk_forward_median_ae: number;
  model_walk_forward_median_ae: number;
  walk_forward_median_ratio: number;
  baseline_five_fold_median_ae: number;
  model_five_fold_median_ae: number;
  five_fold_median_ratio: number;
  /** Survival-task validation (band MAE, 20 stratified holdouts).
      Current-label AUC/Brier would target the wrong quantity for a
      peer-group forward rate, so it is never reported for it. */
  survival_mae_ens: number;
  survival_mae_ens_se: number;
  survival_paired_diff_ens_vs_m2: number;
  survival_paired_diff_ens_se: number;
  survival_paired_wins_ens_vs_m2: number;
  survival_cell_ens: number;
  survival_mae_m2: number;
  survival_mae_m2_se: number;
  survival_mae_m1: number;
  survival_mae_m1_se: number;
  survival_mae_m3: number;
  survival_mae_m3_se: number;
  survival_mae_logistic_f: number;
  survival_mae_logistic_f_se: number;
  survival_mae_logistic_g4: number;
  survival_mae_logistic_g4_se: number;
  /** Paired M2-minus-F-logistic difference (negative = survival wins). */
  survival_paired_diff_m2_vs_f: number;
  survival_paired_diff_se: number;
  survival_paired_wins_m2_vs_f: number;
  /** Level-1 F(a) band MAE: accuracy of the record-rate curve itself. */
  survival_level1_m2: number;
  survival_level1_logistic_f: number;
  survival_level1_logistic_g4: number;
  /** (band x size-tercile) cell MAE on the F(a) curve. */
  survival_cell_m2: number;
  survival_cell_logistic_f: number;
  survival_cell_logistic_g4: number;
  /** Mean predicted forward odds per band vs test truth, pooled. */
  survival_band_table: SurvivalBandRow[];
  /** Leave-one-listing-year-out cohort check (wide windows). */
  survival_leave_year_out: SurvivalYearRow[];
  /** Pooled 5-fold out-of-fold band calibration. */
  survival_oof_band_table: SurvivalBandRow[];
  /** Fallback-level counts [0..3] and R_a >= R_old clips. */
  survival_diag_fallback: number[];
  survival_diag_clips: number;
  /** Negative control: value model + placebo (next protocol's growth). */
  placebo_walk_forward_mae: number;
  placebo_five_fold_mae: number;
  /** Measured interval coverage on walk-forward test rows. */
  range_coverage_p50: number;
  range_coverage_p80: number;
  range_coverage_n: number;
  /** Secondary price-scale views; never the headline. */
  rel_err_views: RelErrView[];
  walk_forward_split: string;
  terms: TermReport[];
}

/** One age band: test truth beside mean predicted forward odds. */
export interface SurvivalBandRow {
  band: string;
  truth: number;
  survival_m2: number;
  logistic_f: number;
  logistic_g4: number;
}

/** One listing year of the cohort-stability check. */
export interface SurvivalYearRow {
  year: string;
  test_n: number;
  pre_token_n: number;
  truth: number;
  survival_mean: number;
  logistic_mean: number;
}

/** One build self-check with its evidence detail. */
export interface SelfCheckItem {
  label: string;
  pass: boolean;
  detail: string;
}

/** Cover self-check summary. */
export interface SelfCheck {
  passed: number;
  total: number;
  checks: SelfCheckItem[];
}

/** Excluded pre-token protocol, priced but not ranked. */
export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  implied_value_usd: number;
  launch_odds: number;
  reason: string;
}

/** One farmer-density point of the sensitivity table. */
export interface FarmSensitivity {
  tvl_per_farmer_usd: number;
  farm_count: number;
}

/** One calibration bin: predicted vs observed median ratio. */
export interface CalibrationBin {
  decile: number;
  n: number;
  predicted_median_ratio: number;
  observed_median_ratio: number;
}

/** Mean odds per age band: survival beside G4 prevalence. */
export interface OddsAgeBand {
  band: string;
  n: number;
  mean_survival_odds: number;
  mean_g4_odds: number;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  fit: {
    intercept: number;
    size_coefficient: number;
    global_median_ratio: number;
    kept_terms: string[];
    dropped_terms: string[];
    category_multiples: { category: string; n: number; median_ratio: number; multiple: number }[];
  };
  validation: ValidationReport;
  interval_method: string;
  lanes: LaneCount[];
  total_protocols: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  extended_size: number;
  live_size: number;
  farm_count: number;
  farm_assumptions: {
    allocation_share: number;
    tvl_per_farmer_usd: number;
    min_net_per_hour_usd: number;
    min_odds: number;
  };
  farm_sensitivity: FarmSensitivity[];
  farm_tiers: { tiers_per_row: number; farm_tier_plans: number; total_tier_plans: number };
  set_aside: SetAsideRow[];
  set_aside_total_implied_usd: number;
  ev_top: { slug: string; name: string; expected_value_usd: number }[];
  /** Out-of-fold calibration of the value curve, by predicted decile. */
  calibration_curve: CalibrationBin[];
  /** Odds by age band, showing the age gradient. */
  odds_by_age: OddsAgeBand[];
  self_check: SelfCheck;
  rows: RadarRow[];
  live: LiveRow[];
}

const DAY_MS = 86_400_000;

/** Finite number or the fallback; guards dirty snapshot fields. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Median (mean of middle pair when even); fallback when empty. */
export function median(values: number[], fallback = 0): number {
  if (values.length === 0) return fallback;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Linear-interpolated quantile of an already-sorted list. */
function quantileSorted(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Whole days listed->asOf, floored at 0; null if either date is bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Round to 4 decimals: the precision board/data numbers are stored at. */
export function round4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/** mulberry32: small deterministic PRNG so builds reproduce exactly. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Lane classification -------------------------------------------------
// Exclusions exist because wrapped/versioned/exchange products are not
// launches of their own; ranking them would promise an airdrop that
// belongs to a parent protocol that already trades.

/** Trailing release marker (V2, v2, 2.0...): a pool, not a protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are wrapped/staked/bridged forms of a traded token. */
const WRAPPED_PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Name words marking a wrapped/staked product. */
const WRAPPED_WORDS = /\b(wrapped|staked|staking)\b/i;

/** Exchange names a protocol name must not start with. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** No token on record in any of the three fields. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Assign the single lane a protocol belongs to. Order matters: traded
 * first, then product exclusions, then watchlist vs plain ranked.
 * Lane counts therefore sum to the snapshot size by construction.
 */
export function laneOf(p: SnapshotProtocol, snapshot: Snapshot): Lane {
  if (!isPreToken(p)) return 'traded';
  if (p.category !== null && WRAPPED_PRODUCT_CATEGORIES.has(p.category)) {
    return p.category === 'CEX' ? 'excluded-cex' : 'excluded-wrapped';
  }
  if (VERSIONED.test(p.name)) return 'excluded-versioned';
  if (WRAPPED_WORDS.test(p.name)) return 'excluded-wrapped';
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return 'excluded-exchange';
  if (p.category === 'CEX') return 'excluded-cex';
  if (snapshot.watchlist.includes(p.slug)) return 'watchlist-ranked';
  return 'pre-token-ranked';
}

/** Rankable = pre-token and in a ranked lane. */
export function isRankable(p: SnapshotProtocol, snapshot: Snapshot): boolean {
  const lane = laneOf(p, snapshot);
  return lane === 'watchlist-ranked' || lane === 'pre-token-ranked';
}

/** Set aside = pre-token but excluded; priced for reference only. */
export function isSetAside(p: SnapshotProtocol, snapshot: Snapshot): boolean {
  const lane = laneOf(p, snapshot);
  return lane === 'excluded-wrapped' || lane === 'excluded-versioned' || lane === 'excluded-exchange' || lane === 'excluded-cex';
}

/** Watchlist membership wins; else the TVL floor splits early/extended. */
export function segmentOf(p: SnapshotProtocol, snapshot: Snapshot): Segment {
  if (snapshot.watchlist.includes(p.slug)) return 'watchlist';
  if (p.tvl_usd < snapshot.floor_usd) return 'early';
  return 'extended';
}

/** Training comps: traded, priced, positive TVL, not a CEX. */
export function tradedComps(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
}

// --- Value model ---------------------------------------------------------

export type TermName = 'log_tvl' | 'growth' | 'log_age' | 'chains';
/** Candidate terms in the fixed order greedy selection tries them. */
export const TERM_NAMES: TermName[] = ['log_tvl', 'growth', 'log_age', 'chains'];

/**
 * Candidate-term values in TERM_NAMES order. Growth is clipped so one
 * wild week cannot dominate; missing age defaults to a year; chain
 * count caps at 5 for the same reason.
 */
export function termValues(p: SnapshotProtocol, asOf: string): number[] {
  const growth = Math.min(150, Math.max(-50, finite(p.change_7d, 0))) / 100;
  const age = ageDays(asOf, p.listed_at);
  const logAge = Math.log1p((age ?? 365) / 365);
  const chains = Math.min(p.chains.length, 5);
  return [Math.log(p.tvl_usd), growth, logAge, chains];
}

/** Prediction target for a traded comp. */
function logRatio(p: SnapshotProtocol): number {
  return Math.log(p.mcap_usd! / p.tvl_usd);
}

/**
 * Least squares via normal equations + Gauss-Jordan with partial
 * pivoting. Systems here are tiny (<=5 columns), so this is exact
 * enough and avoids a linear-algebra dependency. Null if singular.
 */
export function solveLeastSquares(rows: number[][], y: number[]): number[] | null {
  const k = rows[0]!.length;
  const a: number[][] = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const b: number[] = Array<number>(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    for (let r = 0; r < k; r++) {
      b[r] += rows[i]![r]! * y[i]!;
      for (let c = 0; c < k; c++) a[r]![c]! += rows[i]![r]! * rows[i]![c]!;
    }
  }
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < k; col++) {
    let pivot = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const d = m[col]![col]!;
    if (Math.abs(d) < 1e-12) return null;
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / d;
      for (let c = col; c <= k; c++) m[r]![c]! -= f * m[col]![c]!;
    }
  }
  return m.map((row, i) => row[k]! / row[i]!);
}

/** Fitted value model: category offsets + kept-term coefficients. */
export interface FittedModel {
  globalMedian: number;
  offsets: Map<string, number>;
  categoryRows: { category: string; n: number; median_ratio: number; multiple: number }[];
  intercept: number;
  coefficients: Map<TermName, number>;
  kept: TermName[];
}

/**
 * Category offsets from one training set. Each qualifying category's
 * log(median/global median) is shrunk by n/(n+10): small categories
 * borrow strength from the global median instead of shouting.
 */
export function fitCategoryOffsets(comps: SnapshotProtocol[]): { globalMedian: number; offsets: Map<string, number>; rows: { category: string; n: number; median_ratio: number; multiple: number }[] } {
  const globalMedian = median(comps.map((p) => p.mcap_usd! / p.tvl_usd));
  const byCategory = new Map<string, number[]>();
  for (const p of comps) {
    const key = p.category ?? '(none)';
    const list = byCategory.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    byCategory.set(key, list);
  }
  const offsets = new Map<string, number>();
  const rows: { category: string; n: number; median_ratio: number; multiple: number }[] = [];
  for (const [category, values] of [...byCategory.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (values.length < CATEGORY_MIN_N) continue;
    const med = median(values);
    const shrink = values.length / (values.length + CATEGORY_SHRINK);
    const offset = Math.log(med / globalMedian) * shrink;
    offsets.set(category, offset);
    rows.push({ category, n: values.length, median_ratio: round4(med), multiple: Math.exp(offset) });
  }
  return { globalMedian, offsets, rows };
}

/** Category offset under a fit, zero when the category did not qualify. */
function categoryOffset(p: SnapshotProtocol, model: FittedModel): number {
  return model.offsets.get(p.category ?? '(none)') ?? 0;
}

/** OLS for intercept + chosen terms, target net of category offset. */
function fitCoefficients(comps: SnapshotProtocol[], asOf: string, model: FittedModel, terms: TermName[]): number[] | null {
  const cols = terms.map((t) => TERM_NAMES.indexOf(t));
  const rows = comps.map((p) => {
    const v = termValues(p, asOf);
    return [1, ...cols.map((c) => v[c]!)];
  });
  const y = comps.map((p) => logRatio(p) - categoryOffset(p, model));
  return solveLeastSquares(rows, y);
}

/** Predicted log(mcap/TVL) under a fit. */
function predictLogRatio(p: SnapshotProtocol, asOf: string, model: FittedModel): number {
  const v = termValues(p, asOf);
  let s = categoryOffset(p, model) + model.intercept;
  for (const [term, coef] of model.coefficients) s += v[TERM_NAMES.indexOf(term)]! * coef;
  return s;
}

/** Log-MAE on a test set; Infinity when empty so selection rejects it. */
function mae(comps: SnapshotProtocol[], asOf: string, model: FittedModel): number {
  if (comps.length === 0) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (const p of comps) total += Math.abs(logRatio(p) - predictLogRatio(p, asOf, model));
  return total / comps.length;
}

/** Per-protocol absolute log errors (for medians as well as means). */
function absErrors(comps: SnapshotProtocol[], asOf: string, model: FittedModel): number[] {
  return comps.map((p) => Math.abs(logRatio(p) - predictLogRatio(p, asOf, model)));
}

/** Flat 0.25x baseline log-MAE: the bar every fit must clear. */
function baselineMae(comps: SnapshotProtocol[]): number {
  if (comps.length === 0) return Number.POSITIVE_INFINITY;
  let total = 0;
  for (const p of comps) total += Math.abs(logRatio(p) - Math.log(0.25));
  return total / comps.length;
}

/** Fit offsets+coefficients on one training set with a fixed term set. */
function fitOn(comps: SnapshotProtocol[], asOf: string, kept: TermName[]): FittedModel | null {
  const { globalMedian, offsets, rows } = fitCategoryOffsets(comps);
  const model: FittedModel = { globalMedian, offsets, categoryRows: rows, intercept: 0, coefficients: new Map(), kept: [...kept] };
  const beta = fitCoefficients(comps, asOf, model, kept);
  if (beta === null) return null;
  model.intercept = beta[0]!;
  kept.forEach((term, i) => model.coefficients.set(term, beta[i + 1]!));
  return model;
}

/** Leave-one-out log-MAE using the model's own fitOn each time. */
export function looMae(snapshot: Snapshot, kept: TermName[]): number {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  let total = 0;
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const model = fitOn(train, asOf, kept);
    if (model === null) throw new Error('radar-7: the leave-one-out fit would not fit');
    total += Math.abs(logRatio(comps[i]!) - predictLogRatio(comps[i]!, asOf, model));
  }
  return total / comps.length;
}

/** Ten-fold (index folds) log-MAE: a fourth split for robustness. */
export function tenFoldMae(snapshot: Snapshot, kept: TermName[]): number {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  let total = 0;
  for (let fold = 0; fold < 10; fold++) {
    const test = comps.filter((_, i) => i % 10 === fold);
    const train = comps.filter((_, i) => i % 10 !== fold);
    const model = fitOn(train, asOf, kept);
    if (model === null) throw new Error('radar-7: the ten-fold fit would not fit');
    total += mae(test, asOf, model) * test.length;
  }
  return total / comps.length;
}

/**
 * Full fit with greedy term selection. Walk-forward trains on the
 * older half of dated comps and tests on the newer half (the honest
 * direction: predict newer listings from older ones); five-fold is
 * by index. A term joins only if BOTH errors fall >=1%, which stops
 * a term that merely memorises one split. Validation bundles value
 * splits, survival validation, placebo, coverage and relative-error
 * views so the dashboard prints one coherent report.
 */
export function fitModel(snapshot: Snapshot): { model: FittedModel; validation: ValidationReport } {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const split = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, split);
  const wfTest = dated.slice(split);
  const splitLabel = dated.length > 0 ? `listed before ${dated[split]?.listed_at ?? '?'} trains, after tests` : 'no dated protocols';

  const errorsOf = (kept: TermName[]): { wf: number; cv: number; wfErrors: number[]; cvErrors: number[] } | null => {
    const wfModel = fitOn(wfTrain, asOf, kept);
    if (wfModel === null) return null;
    const wfErrors = absErrors(wfTest, asOf, wfModel);
    let cvTotal = 0;
    let cvCount = 0;
    const cvErrors: number[] = [];
    for (let fold = 0; fold < 5; fold++) {
      const test = comps.filter((_, i) => i % 5 === fold);
      const train = comps.filter((_, i) => i % 5 !== fold);
      const foldModel = fitOn(train, asOf, kept);
      if (foldModel === null) return null;
      const errs = absErrors(test, asOf, foldModel);
      cvTotal += errs.reduce((s, e) => s + e, 0);
      cvCount += test.length;
      cvErrors.push(...errs);
    }
    return { wf: wfErrors.reduce((s, e) => s + e, 0) / wfErrors.length, cv: cvTotal / cvCount, wfErrors, cvErrors };
  };

  const baselineWf = baselineMae(wfTest);
  let baselineCv = 0;
  const baselineCvErrors: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = comps.filter((_, i) => i % 5 === fold);
    baselineCv += baselineMae(test) * test.length;
    baselineCvErrors.push(...test.map((p) => Math.abs(logRatio(p) - Math.log(0.25))));
  }
  baselineCv /= comps.length;
  const baselineWfErrors = wfTest.map((p) => Math.abs(logRatio(p) - Math.log(0.25)));

  const kept: TermName[] = [];
  const termReports: TermReport[] = [];
  for (const term of TERM_NAMES) {
    const before = errorsOf(kept);
    const after = errorsOf([...kept, term]);
    if (before === null || after === null) {
      termReports.push({ term, kept: false, walk_forward_mae: Number.NaN, five_fold_mae: Number.NaN });
      continue;
    }
    const improves =
      after.wf <= before.wf * (1 - KEEP_IMPROVEMENT) && after.cv <= before.cv * (1 - KEEP_IMPROVEMENT);
    termReports.push({ term, kept: improves, walk_forward_mae: round4(after.wf), five_fold_mae: round4(after.cv) });
    if (improves) kept.push(term);
  }

  const finalErrors = errorsOf(kept);
  const model = fitOn(comps, asOf, kept);
  if (model === null || finalErrors === null) throw new Error('radar-7: the model would not fit on the traded protocols');
  const loo = looMae(snapshot, kept);
  const baselineLoo = baselineMae(comps);
  const tenFold = tenFoldMae(snapshot, kept);
  let baselineTenFold = 0;
  for (let fold = 0; fold < 10; fold++) {
    const test = comps.filter((_, i) => i % 10 === fold);
    baselineTenFold += baselineMae(test) * test.length;
  }
  baselineTenFold /= comps.length;
  const oddsVal = survivalValidation(snapshot);
  const placeboVal = placeboValidation(snapshot);
  const coverageVal = rangeCoverage(snapshot);
  const relErr = relErrViews(snapshot, kept);
  const validation: ValidationReport = {
    comps: comps.length,
    baseline_walk_forward_mae: round4(baselineWf),
    model_walk_forward_mae: round4(finalErrors.wf),
    walk_forward_ratio: round4(baselineWf / finalErrors.wf),
    baseline_five_fold_mae: round4(baselineCv),
    model_five_fold_mae: round4(finalErrors.cv),
    five_fold_ratio: round4(baselineCv / finalErrors.cv),
    baseline_loo_mae: round4(baselineLoo),
    model_loo_mae: round4(loo),
    loo_ratio: round4(baselineLoo / loo),
    baseline_ten_fold_mae: round4(baselineTenFold),
    model_ten_fold_mae: round4(tenFold),
    ten_fold_ratio: round4(baselineTenFold / tenFold),
    baseline_walk_forward_median_ae: round4(median(baselineWfErrors)),
    model_walk_forward_median_ae: round4(median(finalErrors.wfErrors)),
    walk_forward_median_ratio: round4(median(baselineWfErrors) / median(finalErrors.wfErrors)),
    baseline_five_fold_median_ae: round4(median(baselineCvErrors)),
    model_five_fold_median_ae: round4(median(finalErrors.cvErrors)),
    five_fold_median_ratio: round4(median(baselineCvErrors) / median(finalErrors.cvErrors)),
    survival_mae_ens: oddsVal.survival_mae_ens,
    survival_mae_ens_se: oddsVal.survival_mae_ens_se,
    survival_paired_diff_ens_vs_m2: oddsVal.survival_paired_diff_ens_vs_m2,
    survival_paired_diff_ens_se: oddsVal.survival_paired_diff_ens_se,
    survival_paired_wins_ens_vs_m2: oddsVal.survival_paired_wins_ens_vs_m2,
    survival_cell_ens: oddsVal.survival_cell_ens,
    survival_mae_m2: oddsVal.survival_mae_m2,
    survival_mae_m2_se: oddsVal.survival_mae_m2_se,
    survival_mae_m1: oddsVal.survival_mae_m1,
    survival_mae_m1_se: oddsVal.survival_mae_m1_se,
    survival_mae_m3: oddsVal.survival_mae_m3,
    survival_mae_m3_se: oddsVal.survival_mae_m3_se,
    survival_mae_logistic_f: oddsVal.survival_mae_logistic_f,
    survival_mae_logistic_f_se: oddsVal.survival_mae_logistic_f_se,
    survival_mae_logistic_g4: oddsVal.survival_mae_logistic_g4,
    survival_mae_logistic_g4_se: oddsVal.survival_mae_logistic_g4_se,
    survival_paired_diff_m2_vs_f: oddsVal.survival_paired_diff_m2_vs_f,
    survival_paired_diff_se: oddsVal.survival_paired_diff_se,
    survival_paired_wins_m2_vs_f: oddsVal.survival_paired_wins_m2_vs_f,
    survival_level1_m2: oddsVal.survival_level1_m2,
    survival_level1_logistic_f: oddsVal.survival_level1_logistic_f,
    survival_level1_logistic_g4: oddsVal.survival_level1_logistic_g4,
    survival_cell_m2: oddsVal.survival_cell_m2,
    survival_cell_logistic_f: oddsVal.survival_cell_logistic_f,
    survival_cell_logistic_g4: oddsVal.survival_cell_logistic_g4,
    survival_band_table: oddsVal.survival_band_table,
    survival_leave_year_out: oddsVal.survival_leave_year_out,
    survival_oof_band_table: oddsVal.survival_oof_band_table,
    survival_diag_fallback: oddsVal.survival_diag_fallback,
    survival_diag_clips: oddsVal.survival_diag_clips,
    placebo_walk_forward_mae: placeboVal.placebo_walk_forward_mae,
    placebo_five_fold_mae: placeboVal.placebo_five_fold_mae,
    range_coverage_p50: coverageVal.range_coverage_p50,
    range_coverage_p80: coverageVal.range_coverage_p80,
    range_coverage_n: coverageVal.range_coverage_n,
    rel_err_views: relErr,
    walk_forward_split: splitLabel,
    terms: termReports,
  };
  return { model, validation };
}

/**
 * Five-fold out-of-fold residuals for the kept terms. Each fold refits
 * on its training rows only, so no comp is scored by a model it taught.
 */
export function outOfFoldResiduals(snapshot: Snapshot, kept: TermName[]): { protocol: SnapshotProtocol; residual: number }[] {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  const out: { protocol: SnapshotProtocol; residual: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = comps.filter((_, i) => i % 5 === fold);
    const train = comps.filter((_, i) => i % 5 !== fold);
    const model = fitOn(train, asOf, kept);
    if (model === null) continue;
    for (const p of test) out.push({ protocol: p, residual: logRatio(p) - predictLogRatio(p, asOf, model) });
  }
  return out;
}

/**
 * 50% interval from out-of-fold residuals: global quartiles blended
 * with the category's own quartiles (weight n/(n+8)). The interval is
 * forced to contain the point estimate, since a one-sided category
 * error distribution must not exclude its own prediction.
 */
export function intervalFor(
  p: SnapshotProtocol,
  implied: number,
  residuals: { protocol: SnapshotProtocol; residual: number }[],
): { low: number; high: number } {
  const all = residuals.map((r) => r.residual).sort((a, b) => a - b);
  const globalLow = quantileSorted(all, 0.25) ?? -1;
  const globalHigh = quantileSorted(all, 0.75) ?? 1;
  const mine = residuals.filter((r) => (r.protocol.category ?? '(none)') === (p.category ?? '(none)')).map((r) => r.residual).sort((a, b) => a - b);
  let low = globalLow;
  let high = globalHigh;
  if (mine.length >= 1) {
    const w = mine.length / (mine.length + RANGE_SHRINK);
    const catLow = quantileSorted(mine, 0.25) ?? globalLow;
    const catHigh = quantileSorted(mine, 0.75) ?? globalHigh;
    low = w * catLow + (1 - w) * globalLow;
    high = w * catHigh + (1 - w) * globalHigh;
  }
  low = Math.min(low, 0);
  high = Math.max(high, 0);
  const lowUsd = Math.max(1, Math.round(implied * Math.exp(low)));
  const highUsd = Math.max(lowUsd, Math.round(implied * Math.exp(high)));
  return { low: lowUsd, high: highUsd };
}

// --- Prevalence odds (fallback / comparator only) ------------------------

/**
 * Legacy peer-share rule, retained as a validation comparator: among
 * same-category peers at least as old (or within an age window), the
 * still-unrecorded share. Add-one smoothing, then clamp. The pool is
 * explicit so a scored row never votes for itself.
 */
export function peerOddsRule(
  p: SnapshotProtocol,
  snapshot: Snapshot,
  pool: SnapshotProtocol[],
  ageWindowDays: number | null = null,
): number {
  const age = ageDays(snapshot.as_of, p.listed_at) ?? 365;
  const inWindow = (q: SnapshotProtocol): boolean => {
    const qa = ageDays(snapshot.as_of, q.listed_at) ?? 365;
    return ageWindowDays === null ? qa >= age : Math.abs(qa - age) <= ageWindowDays;
  };
  const sameCategory = pool.filter((q) => (q.category ?? '(none)') === (p.category ?? '(none)') && inWindow(q));
  const usePool = sameCategory.length >= 8 ? sameCategory : pool.filter(inWindow);
  const traded = usePool.filter((q) => !isPreToken(q)).length;
  const odds = 1 - (traded + 1) / (usePool.length + 2);
  return Math.min(ODDS_CLAMP_HIGH, Math.max(ODDS_CLAMP_LOW, round4(odds)));
}

/** Category pre-token share in pool, excluding the row itself. */
function categoryRate(p: SnapshotProtocol, pool: SnapshotProtocol[]): number {
  const mine = pool.filter((q) => q.slug !== p.slug && (q.category ?? '(none)') === (p.category ?? '(none)'));
  if (mine.length === 0) return pool.filter((q) => isPreToken(q)).length / Math.max(1, pool.length);
  return mine.filter((q) => isPreToken(q)).length / mine.length;
}

/** Fitted prevalence logistic: standardisation + weights. */
export interface OddsModel {
  dummyCategories: string[];
  featureKind: 'logistic-m' | 'logistic-i' | 'logistic-f';
  mu: number[];
  sd: number[];
  weights: number[];
  bias: number;
}

/** Indicator factory for "runs on this chain". */
function chainHas(chain: string): (p: SnapshotProtocol) => number {
  return (p) => (p.chains.includes(chain) ? 1 : 0);
}

/** G4 feature list in order: base features + chain indicators. */
export const G4_FEATURES = [
  'logAge',
  'logTvl',
  'growth',
  'chains',
  'eth',
  'sol',
  'arb',
  'base',
  'bnb',
  'avax',
  'poly',
  'op',
  'btc',
  'hype',
  'monad',
  'tron',
  'robinhood',
] as const;

/** Value of one G4 feature; missing age defaults to a year. */
function g4Feature(name: (typeof G4_FEATURES)[number], p: SnapshotProtocol, snapshot: Snapshot): number {
  const age = ageDays(snapshot.as_of, p.listed_at) ?? 365;
  switch (name) {
    case 'logAge':
      return Math.log1p(age / 365);
    case 'logTvl':
      return Math.log(p.tvl_usd);
    case 'growth':
      return Math.min(150, Math.max(-50, finite(p.change_7d, 0))) / 100;
    case 'chains':
      return Math.min(p.chains.length, 5);
    case 'eth':
      return chainHas('Ethereum')(p);
    case 'sol':
      return chainHas('Solana')(p);
    case 'arb':
      return chainHas('Arbitrum')(p);
    case 'base':
      return chainHas('Base')(p);
    case 'bnb':
      return chainHas('Binance')(p);
    case 'avax':
      return chainHas('Avalanche')(p);
    case 'poly':
      return chainHas('Polygon')(p);
    case 'op':
      return chainHas('Optimism')(p);
    case 'btc':
      return chainHas('Bitcoin')(p);
    case 'hype':
      return chainHas('Hyperliquid L1')(p);
    case 'monad':
      return chainHas('Monad')(p);
    case 'tron':
      return chainHas('Tron')(p);
    case 'robinhood':
      return chainHas('Robinhood Chain')(p);
  }
}

/**
 * Feature vector per logistic flavour: 'm' = log age + log TVL +
 * category dummies; 'i' = log age + category pre-token rate;
 * 'f' (G4) = G4_FEATURES + dummies.
 */
function oddsFeatures(
  p: SnapshotProtocol,
  snapshot: Snapshot,
  dummyCategories: string[],
  kind: 'logistic-m' | 'logistic-i' | 'logistic-f',
  pool: SnapshotProtocol[],
): number[] {
  const age = ageDays(snapshot.as_of, p.listed_at) ?? 365;
  const logAge = Math.log1p(age / 365);
  if (kind === 'logistic-i') return [logAge, categoryRate(p, pool)];
  if (kind === 'logistic-f') {
    return [...G4_FEATURES.map((f) => g4Feature(f, p, snapshot)), ...dummyCategories.map((c) => ((p.category ?? '(none)') === c ? 1 : 0))];
  }
  const logTvl = Math.log(p.tvl_usd);
  return [logAge, logTvl, ...dummyCategories.map((c) => ((p.category ?? '(none)') === c ? 1 : 0))];
}

/** Categories with >= minN training rows, sorted for determinism. */
function dummyCategoriesFor(train: SnapshotProtocol[], minN: number = ODDS_DUMMY_MIN_N): string[] {
  const counts = new Map<string, number>();
  for (const p of train) {
    const key = p.category ?? '(none)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= minN).map(([c]) => c).sort();
}

/** Column standardisation from training rows (population sd, 0->1). */
function standardizeRows(rows: number[][]): { mu: number[]; sd: number[]; apply: (row: number[]) => number[] } {
  const k = rows[0]!.length;
  const mu: number[] = [];
  const sd: number[] = [];
  for (let j = 0; j < k; j++) {
    const m = rows.reduce((s, r) => s + r[j]!, 0) / rows.length;
    const v = rows.reduce((s, r) => s + (r[j]! - m) ** 2, 0) / rows.length;
    mu.push(m);
    sd.push(Math.sqrt(v) || 1);
  }
  return { mu, sd, apply: (row) => row.map((x, j) => (x - mu[j]!) / sd[j]!) };
}

/**
 * Fit prevalence logistic by full-batch gradient descent: zero start,
 * fixed passes/rate, L2 on weights only. Fully deterministic.
 * Defaults are the older logistic's; G4 passes lambda 5, minN 20.
 */
export function fitOddsModel(
  train: SnapshotProtocol[],
  snapshot: Snapshot,
  kind: 'logistic-m' | 'logistic-i' | 'logistic-f',
  iters: number,
  lambda: number = ODDS_LAMBDA,
  minN: number = ODDS_DUMMY_MIN_N,
): OddsModel {
  const dummies = kind === 'logistic-i' ? [] : dummyCategoriesFor(train, minN);
  const raw = train.map((p) => oddsFeatures(p, snapshot, dummies, kind, train));
  const { mu, sd, apply } = standardizeRows(raw);
  const x = raw.map(apply);
  const y = train.map((p) => (isPreToken(p) ? 1 : 0));
  const k = x[0]!.length;
  const weights = Array<number>(k).fill(0);
  let bias = 0;
  for (let it = 0; it < iters; it++) {
    const gw = Array<number>(k).fill(0);
    let gb = 0;
    for (let i = 0; i < x.length; i++) {
      let z = bias;
      for (let j = 0; j < k; j++) z += weights[j]! * x[i]![j]!;
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const d = pr - y[i]!;
      for (let j = 0; j < k; j++) gw[j]! += d * x[i]![j]!;
      gb += d;
    }
    for (let j = 0; j < k; j++) weights[j]! -= ODDS_LEARNING_RATE * (gw[j]! / x.length + (lambda * weights[j]!) / x.length);
    bias -= ODDS_LEARNING_RATE * (gb / x.length);
  }
  return { dummyCategories: dummies, featureKind: kind, mu, sd, weights, bias };
}

/** Clamped prevalence probability from a fitted logistic. */
export function launchOdds(p: SnapshotProtocol, snapshot: Snapshot, model: OddsModel): number {
  const raw = oddsFeatures(p, snapshot, model.dummyCategories, model.featureKind, snapshot.protocols);
  const x = raw.map((v, j) => (v - model.mu[j]!) / model.sd[j]!);
  let z = model.bias;
  for (let j = 0; j < model.weights.length; j++) z += model.weights[j]! * x[j]!;
  const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  return Math.min(ODDS_CLAMP_HIGH, Math.max(ODDS_CLAMP_LOW, round4(pr)));
}

/** Mann-Whitney AUC with average ranks for ties; 0.5 if one class. */
export function aucOf(labels: number[], scores: number[]): number {
  const nPos = labels.filter((l) => l === 1).length;
  const nNeg = labels.length - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  const order = scores.map((s, i) => ({ s, l: labels[i]! })).sort((a, b) => a.s - b.s);
  let rankSum = 0;
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]!.s === order[i]!.s) j++;
    const avg = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) if (order[k]!.l === 1) rankSum += avg;
    i = j + 1;
  }
  return (rankSum - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Brier score against 0/1 labels. */
export function brierOf(labels: number[], scores: number[]): number {
  return labels.reduce((s, l, i) => s + (scores[i]! - l) ** 2, 0) / labels.length;
}

// --- Survival (conditional forward) odds --------------------------------

/** Survival estimate for one row, with its two window rates. */
export interface SurvivalOddsResult {
  odds: number;
  rA: number;
  rOld: number;
  level: number;
}

/** Age per slug, parsed once and reused by every peer scan. */
export function agesOf(snapshot: Snapshot): Map<string, number | null> {
  return new Map(snapshot.protocols.map((p) => [p.slug, ageDays(snapshot.as_of, p.listed_at)]));
}

/** Oldest age present: the R_old anchor. */
export function oldestAge(ages: Map<string, number | null>): number {
  let max = 0;
  for (const a of ages.values()) if (a !== null && a > max) max = a;
  return max;
}

/** Five age bands shared by validation and odds-by-age. */
export const SURVIVAL_BANDS: [number, number][] = [
  [0, 90],
  [91, 365],
  [366, 730],
  [731, 1460],
  [1461, Number.POSITIVE_INFINITY],
];
export const SURVIVAL_BAND_LABELS = ['0-90 days', '91-365 days', '366-730 days', '731-1460 days', '1461+ days'];

function bandOfAge(a: number): number {
  return SURVIVAL_BANDS.findIndex(([lo, hi]) => a >= lo && a <= hi);
}

function clampSurvival(x: number): number {
  return Math.min(SURVIVAL_CLAMP_HIGH, Math.max(SURVIVAL_CLAMP_LOW, x));
}

/** Growth bucket: < -10pp, -10..0, >= 0 (null counts as 0). */
export function growthBucket(p: SnapshotProtocol): number {
  const g = p.change_7d ?? 0;
  return g < -10 ? 0 : g < 0 ? 1 : 2;
}

/** Peer-matching variant knobs. */
export interface SurvivalPeerOptions {
  sizeWin: number | null;
  useGrowth: boolean;
  useCat: boolean;
}

export const SURVIVAL_M1: SurvivalPeerOptions = { sizeWin: 1.0, useGrowth: true, useCat: true };
export const SURVIVAL_M2: SurvivalPeerOptions = { sizeWin: 0.5, useGrowth: true, useCat: true };
export const SURVIVAL_M3: SurvivalPeerOptions = { sizeWin: 1.0, useGrowth: true, useCat: false };
/** No-growth ablation of M2; one half of the board ensemble. */
export const SURVIVAL_NG: SurvivalPeerOptions = { sizeWin: 0.5, useGrowth: false, useCat: true };
/** Category-only match; the ensemble's damping target. */
export const SURVIVAL_CATONLY: SurvivalPeerOptions = { sizeWin: null, useGrowth: false, useCat: true };

/** Matched peers in pool (row itself excluded) under the given knobs. */
function peerGroup(p: SnapshotProtocol, pool: SnapshotProtocol[], opts: SurvivalPeerOptions): SnapshotProtocol[] {
  let G = pool.filter((q) => q.slug !== p.slug);
  if (opts.useCat) G = G.filter((q) => (q.category ?? '(none)') === (p.category ?? '(none)'));
  if (opts.sizeWin !== null) {
    const lt = Math.log(p.tvl_usd);
    G = G.filter((q) => Math.abs(Math.log(q.tvl_usd) - lt) <= (opts.sizeWin as number));
  }
  if (opts.useGrowth) {
    const b = growthBucket(p);
    G = G.filter((q) => growthBucket(q) === b);
  }
  return G;
}

/**
 * Widening chain when peers are scarce (<15): first drop the growth
 * bucket (least informative), then size, then category (whole pool).
 * Level records how far we had to widen, for diagnostics/board.
 */
function peerGroupFallback(p: SnapshotProtocol, pool: SnapshotProtocol[], opts: SurvivalPeerOptions): { G: SnapshotProtocol[]; level: number } {
  let level = 0;
  let G = peerGroup(p, pool, opts);
  if (G.length < SURVIVAL_MIN_PEERS) {
    level = 1;
    G = peerGroup(p, pool, { ...opts, useGrowth: false });
  }
  if (G.length < SURVIVAL_MIN_PEERS) {
    level = 2;
    G = peerGroup(p, pool, { ...opts, useGrowth: false, sizeWin: null });
  }
  if (G.length < SURVIVAL_MIN_PEERS) {
    level = 3;
    G = pool.filter((q) => q.slug !== p.slug);
  }
  return { G, level };
}

/**
 * Tokenized share of G inside an age window, EB-shrunk toward the
 * pool-wide window rate with m=8 pseudo-counts. Shrinkage is a
 * correctness guard: an all-tokenized small window would give
 * R_a = 1 and divide by zero in the forward formula. Null when the
 * window holds <8 peers, signalling the caller to widen/fall back.
 */
function shrunkRate(
  G: SnapshotProtocol[],
  lo: number,
  hi: number,
  pool: SnapshotProtocol[],
  ages: Map<string, number | null>,
): { rate: number; n: number; k: number; prior: number } | null {
  const inWin = (arr: SnapshotProtocol[]): SnapshotProtocol[] =>
    arr.filter((q) => {
      const a = ages.get(q.slug) ?? null;
      return a !== null && a >= lo && a <= hi;
    });
  const gw = inWin(G);
  if (gw.length < SURVIVAL_MIN_WINDOW_PEERS) return null;
  const pw = inWin(pool);
  const prior = pw.length >= SURVIVAL_MIN_WINDOW_PEERS ? pw.filter((q) => !isPreToken(q)).length / pw.length : 0.5;
  const k = gw.filter((q) => !isPreToken(q)).length;
  const n = gw.length;
  const m = SURVIVAL_EB_M;
  return { rate: (k + m * prior) / (n + m), n, k, prior };
}

/** Counters for fallback levels and R_a >= R_old clips. */
export interface SurvivalDiag {
  fallback: number[];
  clips: number;
  n: number;
}

/**
 * Forward odds for one row: (R_old - R_a)/(1 - R_a), clipped to
 * [0.02, 0.98]. R_a uses peers aged a+-180d (widening to +-365d,
 * then whole-pool windows); R_old uses [aMax-365, aMax] (widening
 * to [1095, aMax], then pool). Null without an age or any rate.
 */
export function survivalOdds(
  p: SnapshotProtocol,
  pool: SnapshotProtocol[],
  ages: Map<string, number | null>,
  aMax: number,
  opts: SurvivalPeerOptions,
  diag: SurvivalDiag | null = null,
): SurvivalOddsResult | null {
  const a = ages.get(p.slug) ?? null;
  if (a === null) return null;
  if (diag !== null) diag.n++;
  const { G, level } = peerGroupFallback(p, pool, opts);
  if (diag !== null) diag.fallback[level] = (diag.fallback[level] ?? 0) + 1;
  const rA =
    shrunkRate(G, a - SURVIVAL_WINDOW_DAYS, a + SURVIVAL_WINDOW_DAYS, pool, ages) ||
    shrunkRate(G, a - SURVIVAL_WINDOW_WIDE_DAYS, a + SURVIVAL_WINDOW_WIDE_DAYS, pool, ages) ||
    shrunkRate(pool, a - SURVIVAL_WINDOW_DAYS, a + SURVIVAL_WINDOW_DAYS, pool, ages) ||
    shrunkRate(pool, a - SURVIVAL_WINDOW_WIDE_DAYS, a + SURVIVAL_WINDOW_WIDE_DAYS, pool, ages);
  const rOld =
    shrunkRate(G, aMax - SURVIVAL_OLD_WINDOW_DAYS, aMax, pool, ages) ||
    shrunkRate(G, SURVIVAL_OLD_WIDE_LOWER, aMax, pool, ages) ||
    shrunkRate(pool, aMax - SURVIVAL_OLD_WINDOW_DAYS, aMax, pool, ages) ||
    shrunkRate(pool, SURVIVAL_OLD_WIDE_LOWER, aMax, pool, ages);
  if (!rA || !rOld) return null;
  if (rA.rate >= rOld.rate && diag !== null) diag.clips++;
  return { odds: clampSurvival((rOld.rate - rA.rate) / (1 - rA.rate)), rA: rA.rate, rOld: rOld.rate, level };
}

/**
 * Board odds: equal-weight ensemble
 *   0.5 * (0.75*M2 + 0.25*catOnly) + 0.5 * NG, clipped [0.02, 0.98].
 * Damping M2 toward its category rate tames thin peer groups; NG
 * drops the growth bucket that mostly thins groups. If either side
 * is unavailable the plain M2 result stands. rA/rOld/level reported
 * are M2's, since diagnostics describe the primary match.
 * (Validation numbers are in the file header.)
 */
export function ensembleOdds(
  p: SnapshotProtocol,
  pool: SnapshotProtocol[],
  ages: Map<string, number | null>,
  aMax: number,
  diag: SurvivalDiag | null = null,
): SurvivalOddsResult | null {
  const m2 = survivalOdds(p, pool, ages, aMax, SURVIVAL_M2, diag);
  if (m2 === null) return null;
  const ng = survivalOdds(p, pool, ages, aMax, SURVIVAL_NG);
  const cat = survivalOdds(p, pool, ages, aMax, SURVIVAL_CATONLY);
  if (ng === null || cat === null) return m2;
  const damped = 0.75 * m2.odds + 0.25 * cat.odds;
  return { odds: clampSurvival(0.5 * damped + 0.5 * ng.odds), rA: m2.rA, rOld: m2.rOld, level: m2.level };
}

/**
 * Wide-window variant for leave-one-year-out: R_a over +-365d and
 * R_old over [1095, aMax], so rates reach into neighbouring cohorts
 * when a whole listing year is held out.
 */
function survivalOddsWide(
  p: SnapshotProtocol,
  pool: SnapshotProtocol[],
  ages: Map<string, number | null>,
  aMax: number,
  opts: SurvivalPeerOptions,
): SurvivalOddsResult | null {
  const a = ages.get(p.slug) ?? null;
  if (a === null) return null;
  const { G } = peerGroupFallback(p, pool, opts);
  const rA =
    shrunkRate(G, a - SURVIVAL_WINDOW_WIDE_DAYS, a + SURVIVAL_WINDOW_WIDE_DAYS, pool, ages) ||
    shrunkRate(pool, a - SURVIVAL_WINDOW_WIDE_DAYS, a + SURVIVAL_WINDOW_WIDE_DAYS, pool, ages);
  const rOld =
    shrunkRate(G, SURVIVAL_OLD_WIDE_LOWER, aMax, pool, ages) ||
    shrunkRate(pool, SURVIVAL_OLD_WIDE_LOWER, aMax, pool, ages);
  if (!rA || !rOld) return null;
  return { odds: clampSurvival((rOld.rate - rA.rate) / (1 - rA.rate)), rA: rA.rate, rOld: rOld.rate, level: 0 };
}

/** G4 prevalence probability with log-age overridden (for forward odds). */
function predictLogisticWithAge(model: OddsModel, p: SnapshotProtocol, snapshot: Snapshot, ageOverride: number): number {
  const raw = [
    ...G4_FEATURES.map((f) => (f === 'logAge' ? Math.log1p(ageOverride / 365) : g4Feature(f, p, snapshot))),
    ...model.dummyCategories.map((c) => ((p.category ?? '(none)') === c ? 1 : 0)),
  ];
  const x = raw.map((v, j) => (v - model.mu[j]!) / model.sd[j]!);
  let z = model.bias;
  for (let j = 0; j < model.weights.length; j++) z += model.weights[j]! * x[j]!;
  const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  return Math.min(ODDS_CLAMP_HIGH, Math.max(ODDS_CLAMP_LOW, round4(pr)));
}

/** Prevalence logistic asked the forward question: (q(a)-q(aMax))/q(a). */
export interface LogisticForwardResult {
  fwd: number;
  qA: number;
  qOld: number;
}

function logisticForward(
  model: OddsModel,
  p: SnapshotProtocol,
  snapshot: Snapshot,
  ages: Map<string, number | null>,
  aMax: number,
): LogisticForwardResult | null {
  const a = ages.get(p.slug) ?? null;
  if (a === null) return null;
  const qA = predictLogisticWithAge(model, p, snapshot, a);
  const qOld = predictLogisticWithAge(model, p, snapshot, aMax);
  return { fwd: clampSurvival((qA - qOld) / qA), qA, qOld };
}

/** Per-band ground truth from a test set (oldest band anchors forward). */
interface BandTruth {
  n: number;
  F: number | null;
  fwd: number | null;
}

function bandTruth(test: SnapshotProtocol[], ages: Map<string, number | null>): BandTruth[] {
  const t: BandTruth[] = SURVIVAL_BANDS.map((_, b) => {
    const rows = test.filter((p) => {
      const a = ages.get(p.slug) ?? null;
      return a !== null && bandOfAge(a) === b;
    });
    return { n: rows.length, F: rows.length ? rows.filter((q) => !isPreToken(q)).length / rows.length : null, fwd: null };
  });
  const fOld = t[SURVIVAL_BANDS.length - 1]!.F;
  for (let b = 0; b < SURVIVAL_BANDS.length; b++) {
    const tb = t[b]!;
    tb.fwd = tb.F === null || fOld === null ? null : b === SURVIVAL_BANDS.length - 1 ? 0 : (fOld - tb.F) / (1 - tb.F);
  }
  return t;
}

/** LCG + Fisher-Yates for validation splits; seed fixed for reproducibility. */
function makeSurvivalRng(seed: number): { shuffle: <T>(arr: T[]) => T[] } {
  let s = seed;
  const rnd = (): number => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const shuffle = <T>(arr: T[]): T[] => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  };
  return { shuffle };
}

function meanOf(a: number[]): number {
  return a.reduce((s, x) => s + x, 0) / a.length;
}

function seOfMean(a: number[]): number {
  const m = meanOf(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length * (a.length - 1)));
}

/** All survival-validation outputs the dashboard/README print. */
export interface SurvivalValidation {
  survival_mae_m2: number;
  survival_mae_m2_se: number;
  survival_mae_m1: number;
  survival_mae_m1_se: number;
  survival_mae_m3: number;
  survival_mae_m3_se: number;
  survival_mae_logistic_f: number;
  survival_mae_logistic_f_se: number;
  survival_mae_logistic_g4: number;
  survival_mae_logistic_g4_se: number;
  survival_paired_diff_m2_vs_f: number;
  survival_paired_diff_se: number;
  survival_paired_wins_m2_vs_f: number;
  survival_level1_m2: number;
  survival_level1_logistic_f: number;
  survival_level1_logistic_g4: number;
  survival_mae_ens: number;
  survival_mae_ens_se: number;
  survival_paired_diff_ens_vs_m2: number;
  survival_paired_diff_ens_se: number;
  survival_paired_wins_ens_vs_m2: number;
  survival_cell_ens: number;
  survival_cell_m2: number;
  survival_cell_logistic_f: number;
  survival_cell_logistic_g4: number;
  survival_band_table: SurvivalBandRow[];
  survival_leave_year_out: SurvivalYearRow[];
  survival_oof_band_table: SurvivalBandRow[];
  survival_diag_fallback: number[];
  survival_diag_clips: number;
}

/**
 * Survival validation protocol. Primary: 20 stratified (age band x
 * label) 50/50 holdouts, seed 20261130; each band's truth comes from
 * that repeat's test set, headline is band-weighted forward-odds MAE
 * over pre-token test rows, with F(a) level-1 and band x size-tercile
 * cell MAE as curve checks. Secondary: leave-one-listing-year-out
 * (wide windows, F_old from train) for cohort stability, plus pooled
 * stratified 5-fold out-of-fold band calibration (same RNG stream).
 *
 * A listing-date split would just be an age split and test
 * extrapolation, not the estimator; per-row forward Brier is
 * impossible because young rows' eventual outcomes are unobserved.
 * Hence band-level evaluation, and no current-label AUC/Brier.
 * Methods: S-M1/S-M2/S-M3 peer variants, S-ENS board ensemble,
 * L-F and L-G4 prevalence logistics asked the forward question.
 * Note diagnostics count M1/M2/M3 calls in the primary loop.
 */
export function survivalValidation(snapshot: Snapshot): SurvivalValidation {
  const protos = snapshot.protocols;
  const ages = agesOf(snapshot);
  const aMax = oldestAge(ages);
  const rng = makeSurvivalRng(SURVIVAL_VALIDATION_SEED);
  const datedIdx = protos.map((p, i) => i).filter((i) => ages.get(protos[i]!.slug) !== null);
  const METHODS = ['S-M1', 'S-M2', 'S-M3', 'S-ENS', 'L-F', 'L-G4'] as const;
  type MethodName = (typeof METHODS)[number];
  const repMAE: Record<MethodName, number[]> = { 'S-M1': [], 'S-M2': [], 'S-M3': [], 'S-ENS': [], 'L-F': [], 'L-G4': [] };
  const repMAEF: Record<MethodName, number[]> = { 'S-M1': [], 'S-M2': [], 'S-M3': [], 'S-ENS': [], 'L-F': [], 'L-G4': [] };
  const repCell: Record<MethodName, (number | null)[]> = { 'S-M1': [], 'S-M2': [], 'S-M3': [], 'S-ENS': [], 'L-F': [], 'L-G4': [] };
  const bandPred: Record<MethodName, number[][]> = {
    'S-M1': SURVIVAL_BANDS.map(() => []),
    'S-M2': SURVIVAL_BANDS.map(() => []),
    'S-M3': SURVIVAL_BANDS.map(() => []),
    'S-ENS': SURVIVAL_BANDS.map(() => []),
    'L-F': SURVIVAL_BANDS.map(() => []),
    'L-G4': SURVIVAL_BANDS.map(() => []),
  };
  const bandTruthAcc: number[][] = SURVIVAL_BANDS.map(() => []);
  const diag: SurvivalDiag = { fallback: [0, 0, 0, 0], clips: 0, n: 0 };

  for (let rep = 0; rep < SURVIVAL_VALIDATION_REPEATS; rep++) {
    const strata = new Map<string, number[]>();
    for (const i of datedIdx) {
      const p = protos[i]!;
      const k = `${bandOfAge(ages.get(p.slug)!)}:${isPreToken(p) ? 1 : 0}`;
      const arr = strata.get(k) ?? [];
      arr.push(i);
      strata.set(k, arr);
    }
    const testIdx = new Set<number>();
    for (const idxs of strata.values()) {
      const sh = rng.shuffle(idxs);
      sh.slice(0, Math.floor(sh.length / 2)).forEach((i) => testIdx.add(i));
    }
    const train = protos.filter((_, i) => !testIdx.has(i));
    const test = protos.filter((_, i) => testIdx.has(i));
    const mF = fitOddsModel(train, snapshot, 'logistic-f', G4_ITERS, 3, 15);
    const mG4 = fitOddsModel(train, snapshot, 'logistic-f', G4_ITERS, G4_LAMBDA, G4_DUMMY_MIN_N);
    const gt = bandTruth(test, ages);
    for (let b = 0; b < SURVIVAL_BANDS.length; b++) if (gt[b]!.fwd !== null) bandTruthAcc[b]!.push(gt[b]!.fwd!);

    type Pred = { odds: number; rA?: number; qA?: number };
    const preds = new Map<MethodName, Map<string, Pred>>();
    for (const m of METHODS) preds.set(m, new Map());
    for (const p of test) {
      if (ages.get(p.slug) === null) continue;
      for (const [name, opts] of [
        ['S-M1', SURVIVAL_M1],
        ['S-M2', SURVIVAL_M2],
        ['S-M3', SURVIVAL_M3],
      ] as const) {
        const r = survivalOdds(p, train, ages, aMax, opts, diag);
        if (r) preds.get(name)!.set(p.slug, { odds: r.odds, rA: r.rA });
      }
      const ens = ensembleOdds(p, train, ages, aMax);
      if (ens) preds.get('S-ENS')!.set(p.slug, { odds: ens.odds, rA: ens.rA });
      const lf = logisticForward(mF, p, snapshot, ages, aMax);
      if (lf) preds.get('L-F')!.set(p.slug, { odds: lf.fwd, qA: lf.qA });
      const lg = logisticForward(mG4, p, snapshot, ages, aMax);
      if (lg) preds.get('L-G4')!.set(p.slug, { odds: lg.fwd, qA: lg.qA });
    }

    for (const m of METHODS) {
      const pm = preds.get(m)!;
      let num = 0;
      let den = 0;
      let numF = 0;
      let denF = 0;
      for (let b = 0; b < SURVIVAL_BANDS.length; b++) {
        if (gt[b]!.fwd === null) continue;
        const preRows = test.filter(
          (p) => ages.get(p.slug) !== null && isPreToken(p) && bandOfAge(ages.get(p.slug)!) === b && pm.has(p.slug),
        );
        if (preRows.length) {
          const mp = preRows.reduce((s, p) => s + pm.get(p.slug)!.odds, 0) / preRows.length;
          bandPred[m]![b]!.push(mp);
          num += preRows.length * Math.abs(mp - gt[b]!.fwd!);
          den += preRows.length;
        }
        const allRows = test.filter((p) => ages.get(p.slug) !== null && bandOfAge(ages.get(p.slug)!) === b && pm.has(p.slug));
        if (allRows.length) {
          const mFhat =
            allRows.reduce((s, p) => {
              const r = pm.get(p.slug)!;
              return s + (r.rA !== undefined ? r.rA : 1 - r.qA!);
            }, 0) / allRows.length;
          numF += allRows.length * Math.abs(mFhat - gt[b]!.F!);
          denF += allRows.length;
        }
      }
      repMAE[m]!.push(num / den);
      repMAEF[m]!.push(numF / denF);
      const tvls = test
        .filter((p) => ages.get(p.slug) !== null)
        .map((p) => Math.log(p.tvl_usd))
        .sort((a, b) => a - b);
      const t1 = tvls[Math.floor(tvls.length / 3)]!;
      const t2 = tvls[Math.floor((2 * tvls.length) / 3)]!;
      const terc = (p: SnapshotProtocol): number => {
        const v = Math.log(p.tvl_usd);
        return v < t1 ? 0 : v < t2 ? 1 : 2;
      };
      let cNum = 0;
      let cDen = 0;
      for (let b = 0; b < SURVIVAL_BANDS.length; b++) {
        for (let t = 0; t < 3; t++) {
          const cell = test.filter(
            (p) => ages.get(p.slug) !== null && bandOfAge(ages.get(p.slug)!) === b && terc(p) === t && pm.has(p.slug),
          );
          if (cell.length < 10) continue;
          const emp = cell.filter((q) => !isPreToken(q)).length / cell.length;
          const mp =
            cell.reduce((s, p) => {
              const r = pm.get(p.slug)!;
              return s + (r.rA !== undefined ? r.rA : 1 - r.qA!);
            }, 0) / cell.length;
          cNum += cell.length * Math.abs(mp - emp);
          cDen += cell.length;
        }
      }
      repCell[m]!.push(cDen ? cNum / cDen : null);
    }
  }

  const diffs = repMAE['S-M2']!.map((v, i) => v - repMAE['L-F']![i]!);
  const pairedMean = meanOf(diffs);
  const pairedSe = seOfMean(diffs);
  const pairedWins = diffs.filter((x) => x < 0).length;
  const bandTable: SurvivalBandRow[] = SURVIVAL_BANDS.map((_, b) => ({
    band: SURVIVAL_BAND_LABELS[b]!,
    truth: round4(meanOf(bandTruthAcc[b]!)),
    survival_m2: round4(meanOf(bandPred['S-M2']![b]!)),
    logistic_f: round4(meanOf(bandPred['L-F']![b]!)),
    logistic_g4: round4(meanOf(bandPred['L-G4']![b]!)),
  }));

  // Cohort stability: hold out each listing year in turn (M1 wide).
  const leaveYearOut: SurvivalYearRow[] = [];
  for (const Y of ['2022', '2023', '2024', '2025', '2026']) {
    const test = protos.filter((p) => p.listed_at !== null && p.listed_at.startsWith(Y));
    const train = protos.filter((p) => !(p.listed_at !== null && p.listed_at.startsWith(Y)));
    const mF = fitOddsModel(train, snapshot, 'logistic-f', G4_ITERS, 3, 15);
    const old = train.filter((p) => {
      const a = ages.get(p.slug) ?? null;
      return a !== null && a >= 1461;
    });
    const fOld = old.length >= 8 ? old.filter((q) => !isPreToken(q)).length / old.length : null;
    const fBand = test.filter((q) => !isPreToken(q)).length / test.length;
    const fwdGt = fOld === null ? null : (fOld - fBand) / (1 - fBand);
    const pre = test.filter(isPreToken);
    const sPred = pre
      .map((p) => survivalOddsWide(p, train, ages, aMax, SURVIVAL_M1))
      .filter((x): x is SurvivalOddsResult => x !== null);
    const lPred = pre
      .map((p) => logisticForward(mF, p, snapshot, ages, aMax))
      .filter((x): x is LogisticForwardResult => x !== null);
    leaveYearOut.push({
      year: Y,
      test_n: test.length,
      pre_token_n: pre.length,
      truth: fwdGt === null ? 0 : round4(fwdGt),
      survival_mean: sPred.length ? round4(sPred.reduce((s, r) => s + r.odds, 0) / sPred.length) : 0,
      logistic_mean: lPred.length ? round4(lPred.reduce((s, r) => s + r.fwd, 0) / lPred.length) : 0,
    });
  }

  // Pooled stratified 5-fold OOF calibration; RNG stream continues.
  const oof = new Map<MethodName, Map<string, { odds: number; rA?: number; qA?: number }>>();
  for (const m of METHODS) oof.set(m, new Map());
  {
    const strata = new Map<string, number[]>();
    for (const i of datedIdx) {
      const p = protos[i]!;
      const k = `${bandOfAge(ages.get(p.slug)!)}:${isPreToken(p) ? 1 : 0}`;
      const arr = strata.get(k) ?? [];
      arr.push(i);
      strata.set(k, arr);
    }
    const foldOf = new Map<number, number>();
    for (const idxs of strata.values()) {
      const sh = rng.shuffle(idxs);
      sh.forEach((i, j) => foldOf.set(i, j % 5));
    }
    for (let f = 0; f < 5; f++) {
      const train = protos.filter((_, i) => !(datedIdx.includes(i) && foldOf.get(i) === f));
      const test = protos.filter((_, i) => datedIdx.includes(i) && foldOf.get(i) === f);
      const mF = fitOddsModel(train, snapshot, 'logistic-f', G4_ITERS, 3, 15);
      const mG4 = fitOddsModel(train, snapshot, 'logistic-f', G4_ITERS, G4_LAMBDA, G4_DUMMY_MIN_N);
      for (const p of test) {
        for (const [name, opts] of [
          ['S-M1', SURVIVAL_M1],
          ['S-M2', SURVIVAL_M2],
          ['S-M3', SURVIVAL_M3],
        ] as const) {
          const r = survivalOdds(p, train, ages, aMax, opts);
          if (r) oof.get(name)!.set(p.slug, { odds: r.odds, rA: r.rA });
        }
        const ens = ensembleOdds(p, train, ages, aMax);
        if (ens) oof.get('S-ENS')!.set(p.slug, { odds: ens.odds, rA: ens.rA });
        const lf = logisticForward(mF, p, snapshot, ages, aMax);
        if (lf) oof.get('L-F')!.set(p.slug, { odds: lf.fwd, qA: lf.qA });
        const lg = logisticForward(mG4, p, snapshot, ages, aMax);
        if (lg) oof.get('L-G4')!.set(p.slug, { odds: lg.fwd, qA: lg.qA });
      }
    }
  }
  const gtFull = bandTruth(
    protos.filter((p) => ages.get(p.slug) !== null),
    ages,
  );
  const oofBandTable: SurvivalBandRow[] = SURVIVAL_BANDS.map((_, b) => {
    const meanFor = (m: MethodName): number => {
      const preRows = protos.filter(
        (p) => ages.get(p.slug) !== null && isPreToken(p) && bandOfAge(ages.get(p.slug)!) === b && oof.get(m)!.has(p.slug),
      );
      if (!preRows.length) return 0;
      return round4(preRows.reduce((s, p) => s + oof.get(m)!.get(p.slug)!.odds, 0) / preRows.length);
    };
    return {
      band: SURVIVAL_BAND_LABELS[b]!,
      truth: gtFull[b]!.fwd === null ? 0 : round4(gtFull[b]!.fwd!),
      survival_m2: meanFor('S-M2'),
      logistic_f: meanFor('L-F'),
      logistic_g4: meanFor('L-G4'),
    };
  });

  const ensDiffs = repMAE['S-ENS']!.map((v, i) => v - repMAE['S-M2']![i]!);
  const cellMean = (m: MethodName): number => meanOf(repCell[m]!.filter((x): x is number => x !== null));
  return {
    survival_mae_m2: round4(meanOf(repMAE['S-M2']!)),
    survival_mae_m2_se: round4(seOfMean(repMAE['S-M2']!)),
    survival_mae_m1: round4(meanOf(repMAE['S-M1']!)),
    survival_mae_m1_se: round4(seOfMean(repMAE['S-M1']!)),
    survival_mae_m3: round4(meanOf(repMAE['S-M3']!)),
    survival_mae_m3_se: round4(seOfMean(repMAE['S-M3']!)),
    survival_mae_logistic_f: round4(meanOf(repMAE['L-F']!)),
    survival_mae_logistic_f_se: round4(seOfMean(repMAE['L-F']!)),
    survival_mae_logistic_g4: round4(meanOf(repMAE['L-G4']!)),
    survival_mae_logistic_g4_se: round4(seOfMean(repMAE['L-G4']!)),
    survival_paired_diff_m2_vs_f: round4(pairedMean),
    survival_paired_diff_se: round4(pairedSe),
    survival_paired_wins_m2_vs_f: pairedWins,
    survival_level1_m2: round4(meanOf(repMAEF['S-M2']!)),
    survival_level1_logistic_f: round4(meanOf(repMAEF['L-F']!)),
    survival_level1_logistic_g4: round4(meanOf(repMAEF['L-G4']!)),
    survival_mae_ens: round4(meanOf(repMAE['S-ENS']!)),
    survival_mae_ens_se: round4(seOfMean(repMAE['S-ENS']!)),
    survival_paired_diff_ens_vs_m2: round4(meanOf(ensDiffs)),
    survival_paired_diff_ens_se: round4(seOfMean(ensDiffs)),
    survival_paired_wins_ens_vs_m2: ensDiffs.filter((x) => x < 0).length,
    survival_cell_ens: round4(cellMean('S-ENS')),
    survival_cell_m2: round4(cellMean('S-M2')),
    survival_cell_logistic_f: round4(cellMean('L-F')),
    survival_cell_logistic_g4: round4(cellMean('L-G4')),
    survival_band_table: bandTable,
    survival_leave_year_out: leaveYearOut,
    survival_oof_band_table: oofBandTable,
    survival_diag_fallback: diag.fallback,
    survival_diag_clips: diag.clips,
  };
}

/**
 * Minimal OLS on category offsets + caller features, used by the
 * placebo/coverage checks so they test the same offset rule as the
 * main model without dragging in term selection.
 */
function miniFit(
  train: SnapshotProtocol[],
  feats: ((p: SnapshotProtocol) => number)[],
): { predict: (p: SnapshotProtocol) => number } | null {
  const { offsets } = fitCategoryOffsets(train);
  const off = (p: SnapshotProtocol): number => offsets.get(p.category ?? '(none)') ?? 0;
  const rows = train.map((p) => [1, ...feats.map((f) => f(p))]);
  const y = train.map((p) => logRatio(p) - off(p));
  const beta = solveLeastSquares(rows, y);
  if (beta === null) return null;
  return {
    predict: (p) => off(p) + beta[0]! + feats.reduce((s, f, j) => s + f(p) * beta[j + 1]!, 0),
  };
}

/** Negative-control result: errors with a nonsense term added. */
export interface PlaceboValidation {
  placebo_walk_forward_mae: number;
  placebo_five_fold_mae: number;
}

/**
 * Placebo: add the next protocol's (snapshot order) growth as a term.
 * It should not help; if selection ever kept such a term the whole
 * procedure would be suspect. Reported, never used for ranking.
 */
export function placeboValidation(snapshot: Snapshot): PlaceboValidation {
  const comps = tradedComps(snapshot);
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const split = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, split);
  const wfTest = dated.slice(split);
  const snapOrder = snapshot.protocols;
  const idxOf = new Map(snapOrder.map((p, i) => [p.slug, i]));
  const logTvl = (p: SnapshotProtocol): number => Math.log(p.tvl_usd);
  const placebo = (p: SnapshotProtocol): number => {
    const n = snapOrder[(idxOf.get(p.slug)! + 1) % snapOrder.length]!;
    return Math.min(150, Math.max(-50, n.change_7d ?? 0)) / 100;
  };
  const maeOf = (fit: { predict: (p: SnapshotProtocol) => number } | null, test: SnapshotProtocol[]): number =>
    fit === null ? Number.POSITIVE_INFINITY : test.reduce((s, p) => s + Math.abs(logRatio(p) - fit.predict(p)), 0) / test.length;
  const wf = maeOf(miniFit(wfTrain, [logTvl, placebo]), wfTest);
  let cvTot = 0;
  for (let f = 0; f < 5; f++) {
    const test = comps.filter((_, i) => i % 5 === f);
    const train = comps.filter((_, i) => i % 5 !== f);
    cvTot += maeOf(miniFit(train, [logTvl, placebo]), test) * test.length;
  }
  return { placebo_walk_forward_mae: round4(wf), placebo_five_fold_mae: round4(cvTot / comps.length) };
}

/** Measured interval coverage on walk-forward test rows. */
export interface RangeCoverage {
  range_coverage_p50: number;
  range_coverage_p80: number;
  range_coverage_n: number;
}

/**
 * Coverage check: build intervals exactly as printed (same quantile
 * + shrink rule, residuals from 5-fold OOF inside the train half)
 * and count how many newer-listed caps fall inside. Printed as-is,
 * even where the 80% range under-covers; widening to hide it would
 * make the range a lie.
 */
export function rangeCoverage(snapshot: Snapshot): RangeCoverage {
  const comps = tradedComps(snapshot);
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const split = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, split);
  const wfTest = dated.slice(split);
  const logTvl = (p: SnapshotProtocol): number => Math.log(p.tvl_usd);
  const oof: { p: SnapshotProtocol; res: number }[] = [];
  for (let f = 0; f < 5; f++) {
    const test = wfTrain.filter((_, i) => i % 5 === f);
    const train = wfTrain.filter((_, i) => i % 5 !== f);
    const fit = miniFit(train, [logTvl]);
    if (fit === null) continue;
    for (const p of test) oof.push({ p, res: logRatio(p) - fit.predict(p) });
  }
  const intervalForTest = (p: SnapshotProtocol, pred: number, qlo: number, qhi: number): [number, number] => {
    const all = oof.map((r) => r.res).sort((a, b) => a - b);
    const gLo = quantileSorted(all, qlo) ?? -1;
    const gHi = quantileSorted(all, qhi) ?? 1;
    const mine = oof
      .filter((r) => (r.p.category ?? '(none)') === (p.category ?? '(none)'))
      .map((r) => r.res)
      .sort((a, b) => a - b);
    let lo = gLo;
    let hi = gHi;
    if (mine.length >= 1) {
      const w = mine.length / (mine.length + RANGE_SHRINK);
      lo = w * (quantileSorted(mine, qlo) ?? gLo) + (1 - w) * gLo;
      hi = w * (quantileSorted(mine, qhi) ?? gHi) + (1 - w) * gHi;
    }
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
    return [pred + lo, pred + hi];
  };
  const wfFit = miniFit(wfTrain, [logTvl]);
  const cover = (qlo: number, qhi: number): number => {
    if (wfFit === null) return 0;
    let inside = 0;
    for (const p of wfTest) {
      const pred = wfFit.predict(p);
      const [lo, hi] = intervalForTest(p, pred, qlo, qhi);
      if (logRatio(p) >= lo && logRatio(p) <= hi) inside++;
    }
    return inside / wfTest.length;
  };
  return { range_coverage_p50: round4(cover(0.25, 0.75)), range_coverage_p80: round4(cover(0.1, 0.9)), range_coverage_n: wfTest.length };
}

/**
 * Price-scale relative-error ratios at four walk-forward splits.
 * Secondary only: giant protocols dominate relative error, so the
 * ratio swings with the split and must not headline.
 */
export function relErrViews(snapshot: Snapshot, kept: TermName[]): RelErrView[] {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const relMae = (test: SnapshotProtocol[], pred: (p: SnapshotProtocol) => number): number => {
    if (test.length === 0) return Number.NaN;
    let total = 0;
    for (const p of test) total += Math.abs(p.tvl_usd * Math.exp(pred(p)) - p.mcap_usd!) / p.mcap_usd!;
    return total / test.length;
  };
  const views: RelErrView[] = [];
  for (const frac of [0.5, 0.6, 0.7, 0.8]) {
    const cut = Math.floor(dated.length * frac);
    const train = dated.slice(0, cut);
    const test = dated.slice(cut);
    const model = fitOn(train, asOf, kept);
    if (model === null || test.length === 0) continue;
    const pred = (p: SnapshotProtocol): number => predictLogRatio(p, asOf, model);
    const modelRel = relMae(test, pred);
    const baselineRel = relMae(test, () => Math.log(0.25));
    views.push({
      split: `${Math.round(frac * 100)}% train / ${100 - Math.round(frac * 100)}% test`,
      model_rel_mae: round4(modelRel),
      baseline_rel_mae: round4(baselineRel),
      ratio: round4(baselineRel / modelRel),
    });
  }
  return views;
}

// --- Farm economics ------------------------------------------------------
// All figures are stated assumptions, not market promises: allocation
// share, farmer density, gas, capital and active hours are printed so
// a reader can disagree with an input and recompute the verdict.

/** Assumed cost of one transaction on a chain, in dollars. */
export function gasFor(chain: string): number {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 8;
  if (c === 'solana' || c === 'sui' || c === 'aptos') return 0.05;
  if (c === 'tron') return 2;
  if (c === 'binance') return 0.3;
  if (c === 'avalanche') return 1;
  if (['base', 'arbitrum', 'optimism', 'ink', 'blast', 'mode', 'polygon', 'zksync', 'linea', 'scroll', 'mantle'].includes(c)) return 0.5;
  return 2;
}

/** First named chain, or a neutral phrase for farm-step text. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Typical position size by protocol TVL tier. */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** Hold length by age: younger protocols need a longer window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/**
 * Category-specific qualifying action, worded for a farmer.
 * NOTE: these strings land verbatim in board.json farm_steps.
 */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Lend $${capital} of USDC on ${name} on ${chain} and leave the deposit earning.`;
  if (c.includes('dex') || c.includes('perpetual') || c.includes('derivative')) return `Put $${capital} into ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC into ${chain} through ${name}, then use the funds inside its app.`;
  if (c.includes('liquid staking') || c.includes('restak') || c.includes('staking pool')) return `Stake $${capital} through ${name} on ${chain} and hold the receipt token.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('basis trading') || c.includes('cedefi')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
  if (c.includes('rwa')) return `Mint $${capital} of the yield-bearing asset ${name} issues on ${chain} and hold it.`;
  if (c.includes('yield') || c.includes('leveraged farm')) return `Deposit $${capital} into ${name}'s highest-TVL strategy on ${chain} and keep it running.`;
  if (c.includes('stable')) return `Mint or hold $${capital} of the stable asset ${name} issues on ${chain}.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('payment')) return `Route $${capital} of payments through ${name} on ${chain} over the next month.`;
  if (c.includes('governance')) return `Lock $${capital} of voting power with ${name} on ${chain} and vote on its next proposal.`;
  if (c.includes('prediction')) return `Fund $${capital} and take one small position in a ${name} market on ${chain}.`;
  if (c.includes('chain')) return `Bridge $${capital} onto ${name} and use one of its own apps for a week.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * Expected farm economics. Gross = implied * 5% allocation * odds,
 * split among TVL-implied farmers. Costs are gas for setup + weekly
 * actions + claim; active hours count work, not passive holding.
 * Verdict needs net > 0, odds >= 0.3 and net/hour >= $5; the reason
 * string names the first failed bar. Tier gross scales linearly
 * with tier capital relative to typical capital. tvlPerFarmer is
 * overridable only for the sensitivity table.
 */
export function farmEconomics(
  p: SnapshotProtocol,
  implied: number,
  odds: number,
  age: number | null,
  tvlPerFarmer: number = FARM.tvl_per_farmer_usd,
): FarmEconomics {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const transactions = 2 + weeks + 1;
  const gas = round4(gasFor(chain) * transactions);
  const activeHours = round4(0.25 + 0.17 * weeks + 0.17);
  const farmers = Math.max(1, p.tvl_usd / tvlPerFarmer);
  const gross = round4((implied * FARM.allocation_share * odds) / farmers);
  const net = round4(gross - gas);
  const netPerHour = round4(net / activeHours);
  const breakEven = (gas * farmers) / (implied * FARM.allocation_share);
  const tiers: TierEconomics[] = DEPOSIT_TIERS.map((tierCapital) => {
    const tierGross = gross * (tierCapital / capital);
    const tierNet = tierGross - gas;
    const tierNetPerHour = round4(tierNet / activeHours);
    const verdict: 'farm' | 'skip' =
      tierNet > 0 && odds >= FARM.min_odds && tierNetPerHour >= FARM.min_net_per_hour_usd ? 'farm' : 'skip';
    return { capital_usd: tierCapital, net_per_hour_usd: tierNetPerHour, verdict };
  });
  let verdict: 'farm' | 'skip' = 'skip';
  let reason = '';
  if (net <= 0) reason = 'expected value does not cover gas';
  else if (odds < FARM.min_odds) reason = `launch odds ${odds.toFixed(2)} are below ${FARM.min_odds}`;
  else if (netPerHour < FARM.min_net_per_hour_usd) reason = `net $${netPerHour.toFixed(2)} per active hour is below $${FARM.min_net_per_hour_usd}`;
  else {
    verdict = 'farm';
    reason = `net $${netPerHour.toFixed(2)} per active hour at odds ${odds.toFixed(2)}`;
  }
  return {
    capital_usd: capital,
    gas_usd: gas,
    active_hours: activeHours,
    expected_gross_usd: gross,
    expected_net_usd: net,
    net_per_hour_usd: netPerHour,
    verdict,
    verdict_reason: reason,
    break_even_odds: round4(breakEven),
    tiers,
  };
}

/** YYYY-MM-DD `days` after asOf (UTC, deterministic). */
function dateAfter(asOf: string, days: number): string {
  const t = Date.parse(`${asOf}T00:00:00Z`) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * Five dated milestones from the snapshot date. Labels land verbatim
 * in board.json, including punctuation.
 */
export function farmTimeline(p: SnapshotProtocol, age: number | null, asOf: string): TimelineMilestone[] {
  const hold = holdDaysFor(age);
  return [
    { label: 'Set up a fresh wallet for this farm only', date: dateAfter(asOf, 0) },
    { label: `Deposit and start the position on ${chainOf(p)}`, date: dateAfter(asOf, 7) },
    { label: 'One qualifying action each week until the hold ends', date: dateAfter(asOf, 7) },
    { label: 'Hold ends — the position has counted in snapshots', date: dateAfter(asOf, hold) },
    { label: 'Claim window opens — claim only from the protocol’s own page, check weekly for 30 days', date: dateAfter(asOf, hold) },
  ];
}

/** Flatten a step to one string inside the gate's 20..600 chars. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page before you move it.`;
  return s;
}

/**
 * Seven farm steps: six actions plus the verdict step. Every string
 * here is board-visible and must stay verbatim.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, econ: FarmEconomics): FarmStep[] {
  const chain = chainOf(p);
  const capital = econ.capital_usd;
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const action = actionFor(p, capital, chain);
  const verdictText =
    econ.verdict === 'farm'
      ? `Verdict: FARM. Expected gross $${econ.expected_gross_usd.toFixed(2)} against $${econ.gas_usd.toFixed(2)} of gas leaves $${econ.expected_net_usd.toFixed(2)} net over ${econ.active_hours} active hours, $${econ.net_per_hour_usd.toFixed(2)} an hour. ${econ.verdict_reason}.`
      : `Verdict: SKIP. Expected gross $${econ.expected_gross_usd.toFixed(2)} against $${econ.gas_usd.toFixed(2)} of gas leaves $${econ.expected_net_usd.toFixed(2)} net over ${econ.active_hours} active hours, $${econ.net_per_hour_usd.toFixed(2)} an hour. ${econ.verdict_reason}.`;
  return [
    {
      text: `Set up a fresh wallet that holds only the funds you plan to farm, and write its seed phrase down offline.`,
      cost: `about $${gas.toFixed(2)} of gas for the first transaction`,
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${gas.toFixed(2)} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Do one qualifying action each week on ${chain}, such as a deposit, a swap, a borrow or a vote.`,
      cost: `about $${gas.toFixed(2)} of gas a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so your activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from a link it publishes.`,
      cost: 'nothing to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Log the wallet, the dates and every transaction hash, so you can repeat the position or unwind it cleanly.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
    {
      text: verdictText,
      cost: `minimum viable capital $${capital}`,
      time: `${econ.active_hours} active hours over ${hold} days`,
    },
  ];
}

/**
 * Rank uncertainty: p10-p90 rank over 200 bootstrap refits on
 * resampled comps (fixed seed). Failed refits retry with the next
 * draw; ranges are widened to always contain the point rank.
 * Ordering ties break by slug everywhere for determinism.
 */
export function rankRanges(snapshot: Snapshot, model: FittedModel): Map<string, { low: number; high: number }> {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  const rankable = snapshot.protocols.filter((p) => isRankable(p, snapshot));
  const pointRank = new Map<string, number>();
  const scored = rankable
    .map((p) => ({ slug: p.slug, implied: Math.max(1, Math.round(p.tvl_usd * Math.exp(predictLogRatio(p, asOf, model)))) }))
    .sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  scored.forEach((s, i) => pointRank.set(s.slug, i + 1));
  const ranksBySlug = new Map<string, number[]>();
  const rng = mulberry32(BOOTSTRAP_SEED);
  let successes = 0;
  let attempts = 0;
  while (successes < BOOTSTRAP_REFITS && attempts < BOOTSTRAP_REFITS * 10) {
    attempts++;
    const sample: SnapshotProtocol[] = [];
    for (let i = 0; i < comps.length; i++) sample.push(comps[Math.floor(rng() * comps.length)]!);
    const refit = fitOn(sample, asOf, model.kept);
    if (refit === null) continue;
    const ranked = rankable
      .map((p) => ({ slug: p.slug, implied: Math.max(1, Math.round(p.tvl_usd * Math.exp(predictLogRatio(p, asOf, refit)))) }))
      .sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    ranked.forEach((s, i) => {
      const arr = ranksBySlug.get(s.slug) ?? [];
      arr.push(i + 1);
      ranksBySlug.set(s.slug, arr);
    });
    successes++;
  }
  if (successes < BOOTSTRAP_REFITS) throw new Error(`radar-7: only ${successes} of ${BOOTSTRAP_REFITS} bootstrap refits fitted`);
  const out = new Map<string, { low: number; high: number }>();
  for (const [slug, ranks] of ranksBySlug) {
    const sorted = [...ranks].sort((a, b) => a - b);
    const p10 = Math.round(quantileSorted(sorted, 0.1) ?? sorted[0]!);
    const p90 = Math.round(quantileSorted(sorted, 0.9) ?? sorted[sorted.length - 1]!);
    const rank = pointRank.get(slug) ?? p10;
    out.set(slug, { low: Math.max(1, Math.min(p10, rank)), high: Math.min(rankable.length, Math.max(p90, rank)) });
  }
  return out;
}

/** Recompute implied value from dashboard-carried fit numbers. */
export function recomputeImpliedUsd(
  row: { tvl_usd: number; category: string | null },
  fit: { intercept: number; size_coefficient: number; category_multiples: { category: string; multiple: number }[] },
): number {
  const hit = fit.category_multiples.find((r) => r.category === (row.category ?? '(none)'));
  const multiple = hit ? hit.multiple : 1;
  return Math.max(1, Math.round(row.tvl_usd * multiple * Math.exp(fit.intercept + fit.size_coefficient * Math.log(row.tvl_usd))));
}

/**
 * Calibration: 5-fold OOF predictions binned by predicted-ratio
 * decile, observed median beside predicted. Tracking the diagonal
 * means the curve is honest about levels, not just ordering.
 */
export function calibrationCurve(snapshot: Snapshot, kept: TermName[]): CalibrationBin[] {
  const comps = tradedComps(snapshot);
  const asOf = snapshot.as_of;
  const scored: { predicted: number; observed: number }[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = comps.filter((_, i) => i % 5 === fold);
    const train = comps.filter((_, i) => i % 5 !== fold);
    const model = fitOn(train, asOf, kept);
    if (model === null) continue;
    for (const p of test) {
      scored.push({ predicted: Math.exp(predictLogRatio(p, asOf, model)), observed: p.mcap_usd! / p.tvl_usd });
    }
  }
  scored.sort((a, b) => a.predicted - b.predicted);
  const bins: CalibrationBin[] = [];
  const per = Math.ceil(scored.length / 10);
  for (let d = 0; d < 10; d++) {
    const bin = scored.slice(d * per, (d + 1) * per);
    if (bin.length === 0) continue;
    bins.push({
      decile: d + 1,
      n: bin.length,
      predicted_median_ratio: round4(median(bin.map((b) => b.predicted))),
      observed_median_ratio: round4(median(bin.map((b) => b.observed))),
    });
  }
  return bins;
}

/**
 * Mean board odds per age band: survival beside G4, so the old-row
 * difference between conditional and prevalence odds is visible.
 */
export function oddsByAge(board: BoardRow[]): OddsAgeBand[] {
  return SURVIVAL_BANDS.map(([lo, hi], b) => {
    const sel = board.filter((r) => r.age_days !== null && r.age_days >= lo && r.age_days <= hi);
    const surv = sel.filter((r) => r.odds_source === 'survival');
    return {
      band: SURVIVAL_BAND_LABELS[b]!,
      n: sel.length,
      mean_survival_odds: surv.length === 0 ? 0 : round4(surv.reduce((s, r) => s + r.launch_odds, 0) / surv.length),
      mean_g4_odds: sel.length === 0 ? 0 : round4(sel.reduce((s, r) => s + r.g4_odds, 0) / sel.length),
    };
  });
}

/** Eight nearest same-category traded peers by |d log TVL|. */
export function nearestPeers(p: SnapshotProtocol, snapshot: Snapshot, model: FittedModel): NearestPeer[] {
  const lt = Math.log(p.tvl_usd);
  return tradedComps(snapshot)
    .filter((q) => (q.category ?? '(none)') === (p.category ?? '(none)'))
    .map((q) => ({ q, d: Math.abs(Math.log(q.tvl_usd) - lt) }))
    .sort((a, b) => a.d - b.d || (a.q.slug < b.q.slug ? -1 : 1))
    .slice(0, 8)
    .map(({ q }) => ({
      slug: q.slug,
      name: q.name,
      tvl_usd: q.tvl_usd,
      mcap_usd: q.mcap_usd!,
      cap_to_tvl: round4(q.mcap_usd! / q.tvl_usd),
      model_ratio: round4(Math.exp(predictLogRatio(q, snapshot.as_of, model))),
    }));
}

// --- Board / radar assembly ----------------------------------------------

/**
 * Ranked board, implied value descending (slug tie-break). Odds are
 * the survival ensemble; G4 is always computed too, as fallback for
 * no-age rows and as the comparison column. EV uses the 5% share.
 */
export function buildBoard(
  snapshot: Snapshot,
  model: FittedModel,
  residuals: { protocol: SnapshotProtocol; residual: number }[],
  g4Model: OddsModel,
): BoardRow[] {
  const ranges = rankRanges(snapshot, model);
  const ages = agesOf(snapshot);
  const aMax = oldestAge(ages);
  const pool = snapshot.protocols;
  const scored = snapshot.protocols
    .filter((p) => isRankable(p, snapshot))
    .map((p) => {
      const age = ages.get(p.slug) ?? null;
      const ratio = Math.exp(predictLogRatio(p, snapshot.as_of, model));
      const implied = Math.max(1, Math.round(p.tvl_usd * ratio));
      const interval = intervalFor(p, implied, residuals);
      const g4 = launchOdds(p, snapshot, g4Model);
      let odds: number;
      let source: 'survival' | 'g4-fallback';
      let level: number | null;
      if (age === null) {
        odds = g4;
        source = 'g4-fallback';
        level = null;
      } else {
        const s = ensembleOdds(p, pool, ages, aMax);
        if (s === null) {
          odds = g4;
          source = 'g4-fallback';
          level = null;
        } else {
          odds = s.odds;
          source = 'survival';
          level = s.level;
        }
      }
      const econ = farmEconomics(p, implied, odds, age);
      const range = ranges.get(p.slug) ?? { low: 0, high: 0 };
      return { p, age, ratio, implied, interval, odds, source, level, g4, econ, range };
    })
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    segment: segmentOf(s.p, snapshot),
    age_days: s.age,
    implied_value_usd: s.implied,
    interval_low_usd: s.interval.low,
    interval_high_usd: s.interval.high,
    launch_odds: s.odds,
    odds_source: s.source,
    survival_level: s.level,
    g4_odds: s.g4,
    expected_value_usd: Math.round(s.implied * s.odds * FARM.allocation_share),
    rank_low: s.range.low,
    rank_high: s.range.high,
    break_even_odds: s.econ.break_even_odds,
    economics: s.econ,
    model: {
      category_multiple: round4(Math.exp(categoryOffset(s.p, model))),
      size_coefficient: round4(model.coefficients.get('log_tvl') ?? 0),
      intercept: round4(model.intercept),
      predicted_ratio: round4(s.ratio),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age, s.econ).map(stepText),
    timeline: farmTimeline(s.p, s.age, snapshot.as_of),
  }));
}

/** Top traded rows by market cap, with model error, for comparison. */
export function liveRows(snapshot: Snapshot, model: FittedModel): LiveRow[] {
  return tradedComps(snapshot)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => {
      const ratio = p.mcap_usd! / p.tvl_usd;
      const predicted = Math.exp(predictLogRatio(p, snapshot.as_of, model));
      return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        mcap_usd: p.mcap_usd,
        change_7d: p.change_7d,
        mcap_to_tvl: round4(ratio),
        model_ratio: round4(predicted),
        log_error: round4(Math.log(ratio) - Math.log(predicted)),
      };
    });
}

/** Compact dashboard form of a board row. */
export function radarRow(row: BoardRow, peers: NearestPeer[] = []): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    segment: row.segment,
    implied_value_usd: row.implied_value_usd,
    interval_low_usd: row.interval_low_usd,
    interval_high_usd: row.interval_high_usd,
    launch_odds: row.launch_odds,
    odds_source: row.odds_source,
    survival_level: row.survival_level,
    g4_odds: row.g4_odds,
    expected_value_usd: row.expected_value_usd,
    rank_low: row.rank_low,
    rank_high: row.rank_high,
    break_even_odds: row.break_even_odds,
    verdict: row.economics.verdict,
    net_per_hour_usd: row.economics.net_per_hour_usd,
    gas_usd: row.economics.gas_usd,
    active_hours: row.economics.active_hours,
    capital_usd: row.economics.capital_usd,
    expected_gross_usd: row.economics.expected_gross_usd,
    category_multiple: row.model.category_multiple,
    predicted_ratio: row.model.predicted_ratio,
    nearest_peers: peers,
    tiers: row.economics.tiers,
    farm_steps: row.farm_steps,
    timeline: row.timeline,
  };
}

/** Lane wording shown on dashboard/set-aside table (verbatim). */
export function laneDescription(lane: Lane): string {
  const descriptions: Record<Lane, string> = {
    'watchlist-ranked': 'On the house watchlist and ranked: at least $50M TVL, no token on record.',
    'pre-token-ranked': 'Pre-token and rankable below the watchlist floor: the early radar.',
    traded: 'Already has a token: set aside with its market value, never ranked.',
    'excluded-wrapped': 'A wrapped, staked or bridged product of a token that already trades: not a launch of its own.',
    'excluded-versioned': 'A versioned pool (V2, 2.0 and the like): a pool of another protocol, not a launch.',
    'excluded-exchange': 'Named for a centralised exchange: an exchange product, not a protocol launch.',
    'excluded-cex': 'A centralised exchange: not a protocol waiting on a launch.',
  };
  return descriptions[lane];
}

/** Lane counts in fixed display order. */
export function laneCounts(snapshot: Snapshot): LaneCount[] {
  const counts = new Map<Lane, number>();
  for (const p of snapshot.protocols) {
    const lane = laneOf(p, snapshot);
    counts.set(lane, (counts.get(lane) ?? 0) + 1);
  }
  const order: Lane[] = ['watchlist-ranked', 'pre-token-ranked', 'traded', 'excluded-wrapped', 'excluded-versioned', 'excluded-exchange', 'excluded-cex'];
  return order.map((lane) => ({ lane, count: counts.get(lane) ?? 0, description: laneDescription(lane) }));
}

/** Excluded rows priced by the same model/odds, reference only. */
export function setAsideRows(snapshot: Snapshot, model: FittedModel, g4Model: OddsModel): SetAsideRow[] {
  const ages = agesOf(snapshot);
  const aMax = oldestAge(ages);
  const pool = snapshot.protocols;
  return snapshot.protocols
    .filter((p) => isSetAside(p, snapshot))
    .map((p) => {
      const implied = Math.max(1, Math.round(p.tvl_usd * Math.exp(predictLogRatio(p, snapshot.as_of, model))));
      const age = ages.get(p.slug) ?? null;
      let odds = launchOdds(p, snapshot, g4Model);
      if (age !== null) {
        const s = ensembleOdds(p, pool, ages, aMax);
        if (s !== null) odds = s.odds;
      }
      return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        tvl_usd: p.tvl_usd,
        implied_value_usd: implied,
        launch_odds: odds,
        reason: laneDescription(laneOf(p, snapshot)),
      };
    })
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
}

/**
 * Data-level self-checks run before any dossier exists. Labels and
 * details are dashboard-visible; keep them verbatim.
 */
export function dataSelfChecks(board: BoardRow[], radar: RadarData, snapshot: Snapshot): SelfCheckItem[] {
  const checks: SelfCheckItem[] = [];
  const rankable = snapshot.protocols.filter((p) => isRankable(p, snapshot)).length;
  checks.push({
    label: 'Board rows',
    pass: board.length === rankable,
    detail: `${board.length} rows, all ${rankable} rankable protocols`,
  });
  let ranksOk = true;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) ranksOk = false;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) ranksOk = false;
  checks.push({ label: 'Ranks 1..N, value order', pass: ranksOk, detail: `ranks 1-${board.length}, implied value never rises with rank` });
  const intervalsOk = board.every((r) => r.interval_low_usd >= 1 && r.interval_low_usd <= r.implied_value_usd && r.interval_high_usd >= r.implied_value_usd);
  checks.push({ label: 'Intervals contain values', pass: intervalsOk, detail: `all ${board.length} rows' 50% ranges contain their implied value` });
  const recomputeOk = board.every((r) => Math.abs(recomputeImpliedUsd(r, radar.fit) - r.implied_value_usd) <= 1);
  checks.push({ label: 'Page recompute matches board', pass: recomputeOk, detail: `all ${board.length} rows recompute from the fitted numbers to within $1` });
  const laneSum = radar.lanes.reduce((s, l) => s + l.count, 0);
  checks.push({ label: 'Lanes sum to 758', pass: laneSum === snapshot.protocols.length, detail: `${laneSum} of ${snapshot.protocols.length} protocols in exactly one lane` });
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  checks.push({ label: 'Watchlist covered', pass: missing.length === 0, detail: `${snapshot.watchlist.length - missing.length} / ${snapshot.watchlist.length} watchlist protocols on the board` });
  const stepsOk = board.every((r) => r.farm_steps.length === 7 && r.farm_steps.every((s) => s.length >= 20 && s.length <= 600));
  checks.push({ label: 'Farm steps', pass: stepsOk, detail: `all ${board.length} rows carry exactly 7 steps of 20-600 characters` });
  const timelinesOk = board.every((r) => {
    if (r.timeline.length !== 5) return false;
    const dates = r.timeline.map((t) => t.date);
    if (!dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) return false;
    for (let i = 1; i < dates.length; i++) if (dates[i]! < dates[i - 1]!) return false;
    return true;
  });
  checks.push({ label: 'Farm timelines', pass: timelinesOk, detail: `all ${board.length} rows carry 5 dated milestones, dates in order` });
  const nullAge = board.filter((r) => r.age_days === null);
  const nullAgeMarked = nullAge.length > 0 && nullAge.every((r) => r.odds_source === 'g4-fallback');
  checks.push({
    label: 'Null-age rows marked g4-fallback',
    pass: nullAgeMarked,
    detail: `${nullAge.length} rows have no listed date, all ${nullAge.length} marked g4-fallback, none silently mixed`,
  });
  const survivalInRange = board.every((r) =>
    r.odds_source === 'survival' ? r.launch_odds >= SURVIVAL_CLAMP_LOW && r.launch_odds <= SURVIVAL_CLAMP_HIGH : true,
  );
  const survivalCount = board.filter((r) => r.odds_source === 'survival').length;
  checks.push({
    label: 'Survival odds in [0.02, 0.98]',
    pass: survivalInRange,
    detail: `all ${survivalCount} survival odds inside [0.02, 0.98]`,
  });
  return checks;
}

/**
 * Assemble board + dashboard data. G4 fits on all protocols (fallback
 * + comparison). Fit intercept/slope stay full precision because the
 * page recomputes implied values from them; rounding caused false
 * "stale data" claims. Self-check is filled after assembly since it
 * inspects the assembled radar.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { model, validation } = fitModel(snapshot);
  const g4Model = fitOddsModel(snapshot.protocols, snapshot, 'logistic-f', G4_ITERS, G4_LAMBDA, G4_DUMMY_MIN_N);
  const residuals = outOfFoldResiduals(snapshot, model.kept);
  const board = buildBoard(snapshot, model, residuals, g4Model);
  const live = liveRows(snapshot, model);
  const lanes = laneCounts(snapshot);
  const setAside = setAsideRows(snapshot, model, g4Model);
  const calibration = calibrationCurve(snapshot, model.kept);
  const ageBands = oddsByAge(board);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const farmSensitivity: FarmSensitivity[] = FARM_DENSITIES.map((density) => ({
    tvl_per_farmer_usd: density,
    farm_count: board.filter((r) => {
      const p = bySlug.get(r.slug);
      if (!p) return false;
      return farmEconomics(p, r.implied_value_usd, r.launch_odds, r.age_days, density).verdict === 'farm';
    }).length,
  }));
  const farmTierPlans = board.reduce((s, r) => s + r.economics.tiers.filter((t) => t.verdict === 'farm').length, 0);
  const evTop = [...board]
    .sort((a, b) => b.expected_value_usd - a.expected_value_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, 3)
    .map((r) => ({ slug: r.slug, name: r.name, expected_value_usd: r.expected_value_usd }));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    fit: {
      intercept: model.intercept,
      size_coefficient: model.coefficients.get('log_tvl') ?? 0,
      global_median_ratio: round4(model.globalMedian),
      kept_terms: model.kept,
      dropped_terms: TERM_NAMES.filter((t) => !model.kept.includes(t)),
      category_multiples: model.categoryRows,
    },
    validation,
    interval_method:
      '50% range: the middle half of the model\'s own five-fold out-of-fold log errors on traded protocols, per category where the category has enough errors, shrunk toward the global range otherwise. Wide ranges mean the market\'s own multiples vary that much.',
    lanes,
    total_protocols: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => r.segment === 'early').length,
    extended_size: board.filter((r) => r.segment === 'extended').length,
    live_size: live.length,
    farm_count: board.filter((r) => r.economics.verdict === 'farm').length,
    farm_assumptions: {
      allocation_share: FARM.allocation_share,
      tvl_per_farmer_usd: FARM.tvl_per_farmer_usd,
      min_net_per_hour_usd: FARM.min_net_per_hour_usd,
      min_odds: FARM.min_odds,
    },
    farm_sensitivity: farmSensitivity,
    farm_tiers: { tiers_per_row: DEPOSIT_TIERS.length, farm_tier_plans: farmTierPlans, total_tier_plans: board.length * DEPOSIT_TIERS.length },
    set_aside: setAside,
    set_aside_total_implied_usd: setAside.reduce((s, r) => s + r.implied_value_usd, 0),
    ev_top: evTop,
    calibration_curve: calibration,
    odds_by_age: ageBands,
    self_check: { passed: 0, total: 0, checks: [] },
    rows: board.map((r) => {
      const p = bySlug.get(r.slug)!;
      return radarRow(r, nearestPeers(p, snapshot, model));
    }),
    live,
  };
  const dataChecks = dataSelfChecks(board, radar, snapshot);
  radar.self_check = { passed: dataChecks.filter((c) => c.pass).length, total: dataChecks.length, checks: dataChecks };
  return { board, radar };
}

/**
 * Parse + validate snapshot text. Strict on identity fields (slug,
 * name, TVL, dates, floor, watchlist) and lenient on optional ones,
 * which coerce to null/[] rather than failing the whole build.
 * Error strings are user-facing; keep verbatim.
 */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/**
 * Gate check: first reason a board is unacceptable, else null.
 * Covers watchlist coverage, rank sequence/order, degenerate shared
 * value, farm-step count/length, and per-row numeric sanity.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (!(r.interval_low_usd >= 1 && r.interval_low_usd <= r.implied_value_usd && r.interval_high_usd >= r.implied_value_usd)) {
      return `${r.slug} has an interval that does not contain its implied value`;
    }
    if (!(r.launch_odds >= 0 && r.launch_odds <= 1)) return `${r.slug} has launch odds ${r.launch_odds}`;
    if (!Number.isSafeInteger(r.expected_value_usd) || r.expected_value_usd < 0) return `${r.slug} has expected value ${r.expected_value_usd}`;
    if (!(r.rank_low >= 1 && r.rank_low <= r.rank && r.rank_high >= r.rank && r.rank_high <= board.length)) {
      return `${r.slug} has a rank range ${r.rank_low}-${r.rank_high} that does not contain its rank ${r.rank}`;
    }
    if (!Number.isFinite(r.break_even_odds) || r.break_even_odds < 0) return `${r.slug} has break-even odds ${r.break_even_odds}`;
    if (r.economics.tiers.length !== 3) return `${r.slug} has ${r.economics.tiers.length} deposit tiers`;
  }
  return null;
}

/** Dashboard dataset as a script assignment: no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
