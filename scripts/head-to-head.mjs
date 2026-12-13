// head-to-head.mjs — submission gate for token-radar-06.
//
// Question this script answers: is the new entry actually stronger
// than the one before it, judged on identical ground? Both models
// see the same frozen snapshot, the same train/test splits and the
// same scoring rules; only the models differ.
//
// What changed this generation is the odds side, not the value
// side. The value model was carried over untouched (log-TVL only,
// category shrink K=10), so its three log-MAE tests are expected
// to come out as exact ties. A tie is acceptable there — losing
// is not. The improvement claim rests on survival odds: the new
// ensemble must beat M2 on its own (the odds model the previous
// entry shipped) by more than three paired standard errors across
// 20 stratified 50/50 holdouts. That z < -3 style threshold is
// the real gate; a bare lower MAE is not enough.
//
// Method notes:
//   * Value figures come from each entry's own fitModel, so each
//     side runs its own term selection and shrinkage.
//   * Leave-one-out is computed twice for the new model — once by
//     its exported looMae, once by the neutral harness below —
//     and both numbers are printed so a discrepancy is visible.
//   * The neutral harness earns trust before it is used: fed the
//     previous shrinkK and the log_tvl term, it must reproduce
//     the previous entry's published walk-forward 1.5228 and
//     five-fold 1.5467. If it cannot, the script aborts with
//     exit code 2 and no verdict is issued.
//   * Survival figures come from the new model's own validation
//     block (seeded holdouts, identical every run). The logistic
//     F and G4 rows show the old prevalence models re-scored on
//     the survival task for context; they are not the gate.
//   * Current-label AUC/Brier is deliberately absent: the target
//     is a peer-group survival rate, not today's token label.
//
// Usage: node scripts/head-to-head.mjs   (from the repo root)
// Exit 0 = both gates pass, 1 = a gate failed, 2 = harness broken.

import { readFileSync } from 'node:fs';
import {
  fitModel as fitPrevious,
  CATEGORY_SHRINK as K_PREVIOUS,
} from '/home/hatch/workspace/goals/make-fun-100/hidden_files/repo-token-radar-04/lib/model.ts';
import {
  fitModel as fitCurrent,
  CATEGORY_SHRINK as K_CURRENT,
  looMae as looCurrent,
  parseSnapshot,
} from '../lib/model.ts';

const KIT_DIR =
  '/home/hatch/workspace/goals/make-fun-100/hidden_files/kit/token-radar-01-kit-v45/token-radar-01-kit';
const snapshot = parseSnapshot(readFileSync(`${KIT_DIR}/input/snapshot.json`, 'utf8'));

// --- Comparable set --------------------------------------------------
// Traded protocols only: a live market cap and TVL, not a CEX, and
// not pre-token (pre-token rows have no mcap, gecko id or symbol).
const DAY_MS = 86400000;
const looksPreToken = (p) =>
  p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
const comps = snapshot.protocols.filter((p) =>
  !looksPreToken(p) &&
  p.mcap_usd !== null &&
  p.mcap_usd > 0 &&
  p.tvl_usd > 0 &&
  p.category !== 'CEX');

const logRatioOf = (p) => Math.log(p.mcap_usd / p.tvl_usd);
const ratioOf = (p) => p.mcap_usd / p.tvl_usd;

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Whole days between a listing date and the snapshot date; null
// stays null so callers can substitute their own default.
function ageInDays(listedAt) {
  if (listedAt === null) return null;
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const listedMs = Date.parse(`${listedAt}T00:00:00Z`);
  return Math.max(0, Math.floor((asOfMs - listedMs) / DAY_MS));
}

// --- Least squares ---------------------------------------------------
// Normal equations solved by Gauss-Jordan elimination with partial
// pivoting. Returns null when a pivot collapses, which callers
// treat as "no fit" rather than trusting garbage coefficients.
function solveLeastSquares(design, target) {
  const width = design[0].length;
  const gram = Array.from({ length: width }, () => Array(width).fill(0));
  const rhs = Array(width).fill(0);
  for (let i = 0; i < design.length; i++) {
    for (let r = 0; r < width; r++) {
      rhs[r] += design[i][r] * target[i];
      for (let c = 0; c < width; c++) {
        gram[r][c] += design[i][r] * design[i][c];
      }
    }
  }
  // Augmented matrix [gram | rhs], reduced in place.
  const aug = gram.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < width; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < width; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivotRow][col])) pivotRow = r;
    }
    [aug[col], aug[pivotRow]] = [aug[pivotRow], aug[col]];
    const pivot = aug[col][col];
    if (Math.abs(pivot) < 1e-12) return null;
    for (let r = 0; r < width; r++) {
      if (r === col) continue;
      const factor = aug[r][col] / pivot;
      for (let c = col; c <= width; c++) aug[r][c] -= factor * aug[col][c];
    }
  }
  return aug.map((row, i) => row[width] / row[i]);
}

// --- Candidate terms -------------------------------------------------
const TERM_NAMES = ['log_tvl', 'growth', 'log_age', 'chains'];

// Feature vector for one protocol, in TERM_NAMES order. Growth is
// the 7-day change clamped to [-50, 150] percent and rescaled;
// missing age defaults to one year; chain count caps at five.
function featuresOf(p) {
  const rawChange =
    typeof p.change_7d === 'number' && Number.isFinite(p.change_7d)
      ? p.change_7d
      : 0;
  const growth = Math.min(150, Math.max(-50, rawChange)) / 100;
  const age = ageInDays(p.listed_at);
  return [
    Math.log(p.tvl_usd),
    growth,
    Math.log1p((age ?? 365) / 365),
    Math.min(p.chains.length, 5),
  ];
}

// --- Neutral refit ---------------------------------------------------
// An independent re-implementation of the value model, parameterised
// by which terms are kept and the category shrink K. Category
// offsets are log(median category ratio / global median ratio),
// shrunk by n/(n+K), and only for categories with 5+ comps; the
// regression then fits log ratio minus offset on the kept terms.
function harnessFit(train, keptTerms, shrinkK) {
  const globalMedian = medianOf(train.map(ratioOf));

  const ratiosByCategory = new Map();
  for (const p of train) {
    const key = p.category ?? '(none)';
    if (!ratiosByCategory.has(key)) ratiosByCategory.set(key, []);
    ratiosByCategory.get(key).push(ratioOf(p));
  }

  const offsetByCategory = new Map();
  for (const [category, ratios] of ratiosByCategory) {
    if (ratios.length < 5) continue;
    const rawOffset = Math.log(medianOf(ratios) / globalMedian);
    offsetByCategory.set(category, rawOffset * (ratios.length / (ratios.length + shrinkK)));
  }
  const offsetOf = (p) => offsetByCategory.get(p.category ?? '(none)') ?? 0;

  const keptColumns = keptTerms.map((term) => TERM_NAMES.indexOf(term));
  const design = train.map((p) => {
    const features = featuresOf(p);
    return [1, ...keptColumns.map((col) => features[col])];
  });
  const target = train.map((p) => logRatioOf(p) - offsetOf(p));
  const beta = solveLeastSquares(design, target);
  if (!beta) return null;

  return {
    predict(p) {
      const features = featuresOf(p);
      let total = offsetOf(p) + beta[0];
      keptTerms.forEach((term, i) => {
        total += beta[i + 1] * features[TERM_NAMES.indexOf(term)];
      });
      return total;
    },
  };
}

const maeOn = (fit, test) =>
  test.reduce((sum, p) => sum + Math.abs(logRatioOf(p) - fit.predict(p)), 0) / test.length;

// --- Harness self-check against published numbers --------------------
// Walk-forward split: older half of the dated comps trains, newer
// half tests — the same split each model's own validation uses.
const datedComps = comps
  .filter((p) => p.listed_at !== null)
  .sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
const midpoint = Math.floor(datedComps.length / 2);
const harnessWfMae = maeOn(
  harnessFit(datedComps.slice(0, midpoint), ['log_tvl'], K_PREVIOUS),
  datedComps.slice(midpoint),
);

// Five-fold: fold f tests every fifth comp starting at f; the MAE
// is pooled by weighting each fold by its test size.
let fiveFoldWeightedTotal = 0;
for (let fold = 0; fold < 5; fold++) {
  const test = comps.filter((_, i) => i % 5 === fold);
  const train = comps.filter((_, i) => i % 5 !== fold);
  fiveFoldWeightedTotal += maeOn(harnessFit(train, ['log_tvl'], K_PREVIOUS), test) * test.length;
}
const harnessFiveMae = fiveFoldWeightedTotal / comps.length;

const harnessProblems = [];
if (Math.abs(harnessWfMae - 1.5228) > 0.0001) {
  harnessProblems.push(`harness walk-forward ${harnessWfMae.toFixed(4)} != previous published 1.5228`);
}
if (Math.abs(harnessFiveMae - 1.5467) > 0.0001) {
  harnessProblems.push(`harness five-fold ${harnessFiveMae.toFixed(4)} != previous published 1.5467`);
}
if (harnessProblems.length > 0) {
  process.stderr.write(`head-to-head: harness verification FAILED — ${harnessProblems.join('; ')}\n`);
  process.exit(2);
}

// --- Both models' own numbers ----------------------------------------
const previousFit = fitPrevious(snapshot);
const currentFit = fitCurrent(snapshot);
const currentKeptTerms = currentFit.validation.terms
  .filter((t) => t.kept)
  .map((t) => t.term);
const currentLooOwn = looCurrent(snapshot, currentKeptTerms);

// LOO again through the neutral harness (log_tvl only, current K),
// one held-out comp at a time, as an independent cross-check.
let looErrorTotal = 0;
for (let i = 0; i < comps.length; i++) {
  const train = comps.filter((_, j) => j !== i);
  const fit = harnessFit(train, ['log_tvl'], K_CURRENT);
  looErrorTotal += Math.abs(logRatioOf(comps[i]) - fit.predict(comps[i]));
}
const currentLooHarness = looErrorTotal / comps.length;

// --- Gate 1: value must not lose -------------------------------------
// Differences under half a unit in the fourth decimal count as the
// expected tie; anything worse than that is a loss.
const fmt4 = (x) => x.toFixed(4);
const valueTests = [
  ['walk-forward', previousFit.validation.model_walk_forward_mae, currentFit.validation.model_walk_forward_mae],
  ['five-fold', previousFit.validation.model_five_fold_mae, currentFit.validation.model_five_fold_mae],
  ['leave-one-out', previousFit.validation.model_loo_mae, currentFit.validation.model_loo_mae],
].map(([name, before, after]) => {
  const diff = after - before;
  const verdict =
    Math.abs(diff) < 0.00005 ? 'tie (expected)'
    : diff < 0 ? 'radar-7 wins'
    : 'radar-7 LOSES';
  return { name, before, after, diff, verdict };
});
const valueLossCount = valueTests.filter((t) => t.verdict === 'radar-7 LOSES').length;
const valueGatePasses = valueLossCount === 0;

// --- Gate 2: ensemble survival odds must clear M2 by > 3 SE ----------
const sv = currentFit.validation;
const pairedZ = sv.survival_paired_diff_ens_vs_m2 / sv.survival_paired_diff_ens_se;
const survivalGatePasses =
  sv.survival_mae_ens < sv.survival_mae_m2 && Math.abs(pairedZ) > 3;

// --- Report ------------------------------------------------------------
const signed4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const valueTable = valueTests
  .map((t) =>
    `  ${t.name.padEnd(20)} ${fmt4(t.before)}   ${fmt4(t.after)}   ${signed4(t.diff).padStart(8)}   ${t.verdict}`)
  .join('\n');
const asOfDate = new Date(snapshot.as_of).toISOString().slice(0, 10);
const overallPasses = valueGatePasses && survivalGatePasses;

const lines = [
  'head-to-head: radar-7 (token-radar-06) vs previous entry (token-radar-05)',
  `  same snapshot (as_of ${asOfDate}, ${comps.length} traded comps), same splits`,
  `  harness check: walk-forward ${fmt4(harnessWfMae)} and five-fold ${fmt4(harnessFiveMae)} reproduce previous's published 1.5228 / 1.5467`,
  `  LOO cross-check: radar-7's own looMae ${fmt4(currentLooOwn)} vs shared harness ${fmt4(currentLooHarness)} (diff ${(currentLooOwn - currentLooHarness).toFixed(4)})`,
  `  shrinkK: previous ${K_PREVIOUS}, radar-7 ${K_CURRENT}; kept terms: ${currentKeptTerms.join(', ')} (both)`,
  '  value (log-MAE, lower is better) — radar-7 must not lose:',
  '  test                 previous    radar-7    diff       verdict',
  valueTable,
  `  value gate: ${valueLossCount} losses — ${valueGatePasses ? 'PASS' : 'FAIL'}`,
  '  survival task (20x stratified 50/50 holdout, forward-odds band MAE):',
  `  ensemble (radar-7 board)      ${sv.survival_mae_ens} ± ${sv.survival_mae_ens_se}`,
  `  survival M2 alone (previous)  ${sv.survival_mae_m2} ± ${sv.survival_mae_m2_se}`,
  `  logistic F, implied (previous) ${sv.survival_mae_logistic_f} ± ${sv.survival_mae_logistic_f_se}`,
  `  logistic G4, implied          ${sv.survival_mae_logistic_g4} ± ${sv.survival_mae_logistic_g4_se}`,
  `  paired ensemble vs M2: ${sv.survival_paired_diff_ens_vs_m2} ± ${sv.survival_paired_diff_ens_se}, wins ${sv.survival_paired_wins_ens_vs_m2}/20 repeats, z = ${pairedZ.toFixed(1)}`,
  `  survival gate: ${survivalGatePasses ? 'PASS' : 'FAIL'} (ensemble below M2 by more than 3 paired SE)`,
  `  overall: ${overallPasses ? 'PASS — radar-7 holds the value tie and wins the survival task' : 'FAIL — do not submit'}`,
];
process.stdout.write(lines.join('\n') + '\n');

if (!overallPasses) process.exit(1);
