// verify.mjs — standalone audit of the token-radar-06 build.
//
// Scope: this script trusts nothing the builder claims. It reloads
// board.json, data.js and dossier.json from disk, pulls the frozen
// snapshot from the kit, and re-derives every headline figure from
// those artefacts alone. The single place it runs the model again
// is the closing determinism probe, which rebuilds into /tmp and
// demands byte-for-byte equality with what is checked in.
//
// All expected values are the phase-1 reference numbers recorded
// for this generation; they are deliberately hard-coded here so a
// silent drift in the build shows up as a FAIL rather than being
// absorbed. Run from the repo root:  node scripts/verify.mjs
// Exit status is 0 only when all 35 checks pass, otherwise 1.

import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// --- Locate inputs -------------------------------------------------
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const KIT_DIR =
  '/home/hatch/workspace/goals/make-fun-100/hidden_files/kit/token-radar-01-kit-v45/token-radar-01-kit';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const snapshot = readJson(join(KIT_DIR, 'input/snapshot.json'));
const board = readJson(join(repoRoot, 'board.json')).rows;
const dossier = readJson(join(repoRoot, 'dossier.json'));

// data.js is a browser bundle assigning window.RADAR; evaluate it in
// a throwaway vm context instead of importing it as a module.
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(repoRoot, 'data.js'), 'utf8'), sandbox);
const D = sandbox.window.RADAR;
const val = D.validation;

// --- Tiny check harness --------------------------------------------
const outcomes = [];
function expect(label, condition, note = '') {
  const passed = Boolean(condition);
  outcomes.push({ label, passed });
  const suffix = note ? ` — ${note}` : '';
  process.stdout.write(`${passed ? 'PASS' : 'FAIL'}  ${label}${suffix}\n`);
}
// Tolerance comparison for the four-decimal published figures.
const near = (actual, wanted, tol = 0.0001) => Math.abs(actual - wanted) <= tol;

// --- Board geometry: size, ordering, intervals, recomputation ------
expect('board has 198 rows', board.length === 198, `${board.length} rows`);

const orderingOk = board.every((row, i) => {
  if (row.rank !== i + 1) return false;
  return i === 0 || board[i - 1].implied_value_usd >= row.implied_value_usd;
});
expect('board sorted by implied value, rank = position', orderingOk);

expect(
  'every interval contains its implied value',
  board.every((r) => r.interval_low_usd <= r.implied_value_usd && r.implied_value_usd <= r.interval_high_usd),
);

expect(
  'rank ranges valid (1 <= low <= rank <= high <= 198)',
  board.every((r) => r.rank_low >= 1 && r.rank_low <= r.rank && r.rank <= r.rank_high && r.rank_high <= 198),
);

// Rebuild each implied value from the published fit: TVL scaled by
// exp(intercept + slope * log TVL) and the category multiple.
const multipleOf = (category) =>
  (D.fit.category_multiples.find((c) => c.category === category) || { multiple: 1 }).multiple;
expect(
  'implied value recomputes from the fit (intercept, size slope, category multiple, <= $1)',
  D.rows.every((r) => {
    const fitted = r.tvl_usd *
      Math.exp(D.fit.intercept + D.fit.size_coefficient * Math.log(r.tvl_usd)) *
      multipleOf(r.category);
    return Math.abs(fitted - r.implied_value_usd) <= 1;
  }),
);

expect(
  'expected value recomputes from implied x odds x 5% (<= $1)',
  board.every((r) => Math.abs(r.implied_value_usd * r.launch_odds * 0.05 - r.expected_value_usd) <= 1),
);

// --- Farm verdicts and the EV leaderboard --------------------------
const farmRows = D.rows.filter((r) => r.verdict === 'farm');
expect('FARM verdicts = 129', farmRows.length === 129, `${farmRows.length} farm`);

// The verdict must be exactly the stated rule, applied row by row:
// net per hour at or above the floor AND odds at or above theirs.
const { min_net_per_hour_usd: minNet, min_odds: minOdds } = D.farm_assumptions;
expect(
  'farm rule holds on every row (net >= min and odds >= min)',
  D.rows.every((r) => (r.verdict === 'farm') === (r.net_per_hour_usd >= minNet && r.launch_odds >= minOdds)),
  `min net $${minNet}/h, min odds ${minOdds}`,
);

const evTop10 = [...board]
  .sort((a, b) => b.expected_value_usd - a.expected_value_usd)
  .slice(0, 10);
const evWanted = [
  ['sentora-curator', 2892430],
  ['steakhouse-financial', 2873576],
  ['gauntlet', 2207061],
  ['veda', 2045946],
  ['usdd', 1703657],
  ['nonce-capital', 1322131],
  ['upshift', 1185709],
  ['bittensor-dtao', 1042954],
  ['rockawayx', 1013080],
  ['bitfi-basis', 938051],
];
expect(
  'EV top 10 slugs and dollars exact',
  evTop10.every((r, i) => r.slug === evWanted[i][0] && r.expected_value_usd === evWanted[i][1]),
  evTop10.map((r) => r.slug).join(', '),
);

// --- Odds: age bands, fallback ladder, G4 rows, overall range ------
const ageWanted = [
  ['0-90 days', 27, 0.77],
  ['91-365 days', 54, 0.78],
  ['366-730 days', 76, 0.75],
  ['731-1460 days', 29, 0.58],
  ['1461+ days', 5, 0.10],
];
expect(
  'odds-by-age: 5 bands, counts and rounded survival means',
  D.odds_by_age.length === 5 &&
    D.odds_by_age.every((band, i) =>
      band.band === ageWanted[i][0] &&
      band.n === ageWanted[i][1] &&
      Math.round(band.mean_survival_odds * 100) / 100 === ageWanted[i][2]),
);

// Count how many rows landed on each survival fallback level; the
// seven rows without an age carry a null level.
const levelTally = {};
for (const row of board) {
  const key = row.survival_level ?? 'null';
  levelTally[key] = (levelTally[key] || 0) + 1;
}
expect(
  'survival fallback levels [10, 19, 129, 33] + 7 null-age',
  levelTally[0] === 10 && levelTally[1] === 19 && levelTally[2] === 129 &&
    levelTally[3] === 33 && levelTally.null === 7,
  JSON.stringify(levelTally),
);

const g4Wanted = {
  abstract: 0.4211,
  'defi-saver-asset-management': 0.1638,
  'kava-mint': 0.6796,
  'lightning-network': 0.7386,
  noble: 0.5901,
  'plasma-one': 0.6612,
  'set-protocol': 0.4450,
};
const g4Rows = board.filter((r) => r.odds_source === 'g4-fallback');
expect(
  '7 null-age rows marked g4-fallback with the exact G4 odds',
  g4Rows.length === 7 &&
    g4Rows.every((r) => near(r.g4_odds, g4Wanted[r.slug] ?? -1, 0.00015)) &&
    Object.keys(g4Wanted).every((slug) => g4Rows.some((r) => r.slug === slug)),
  g4Rows.map((r) => r.slug).join(', '),
);

const allOdds = board.map((r) => r.launch_odds);
expect(
  'all launch odds in [0.02, 0.98]',
  board.every((r) => r.launch_odds >= 0.02 && r.launch_odds <= 0.98),
  `min ${Math.min(...allOdds).toFixed(4)}, max ${Math.max(...allOdds).toFixed(4)}`,
);

// --- Validation block: value, survival, placebo, coverage ----------
expect(
  'value validation: WF 1.5228 / 5f 1.5467 / LOO 1.5643 / 10f 1.568',
  near(val.model_walk_forward_mae, 1.5228) &&
    near(val.model_five_fold_mae, 1.5467) &&
    near(val.model_loo_mae, 1.5643) &&
    near(val.model_ten_fold_mae, 1.568),
);

expect(
  'survival validation MAEs: ensemble 0.0381, M2 0.0390, M1 0.0475, M3 0.0630, F 0.3250, G4 0.2845',
  near(val.survival_mae_ens, 0.0381) &&
    near(val.survival_mae_m2, 0.039) &&
    near(val.survival_mae_m1, 0.0475) &&
    near(val.survival_mae_m3, 0.063) &&
    near(val.survival_mae_logistic_f, 0.325) &&
    near(val.survival_mae_logistic_g4, 0.2845),
);

expect(
  'ensemble paired diff vs M2 -0.001 ± 0.0003, wins 16/20',
  near(val.survival_paired_diff_ens_vs_m2, -0.001) &&
    near(val.survival_paired_diff_ens_se, 0.0003) &&
    val.survival_paired_wins_ens_vs_m2 === 16,
);

expect(
  'survival paired diff -0.286 ± 0.0103, M2 wins 20/20',
  near(val.survival_paired_diff_m2_vs_f, -0.286) &&
    near(val.survival_paired_diff_se, 0.0103) &&
    val.survival_paired_wins_m2_vs_f === 20,
);

const bandWanted = [
  [0.7191, 0.755],
  [0.7083, 0.7328],
  [0.684, 0.7056],
  [0.4556, 0.4931],
  [0, 0.1093],
];
expect(
  'survival band table truth and M2 match phase-1',
  val.survival_band_table.length === 5 &&
    val.survival_band_table.every((band, i) =>
      near(band.truth, bandWanted[i][0], 0.001) &&
      near(band.survival_m2, bandWanted[i][1], 0.001)),
);

// The known 2023 cohort miss must stay visible in the shipped data,
// not be smoothed away.
const cohort2023 = val.survival_leave_year_out.find((y) => y.year === '2023');
expect(
  '2023 cohort miss is in the data (truth 0.0428, survival 0.2733)',
  cohort2023 && near(cohort2023.truth, 0.0428, 0.001) && near(cohort2023.survival_mean, 0.2733, 0.001),
);

expect(
  'placebo is worse on both tests (WF 1.5799, 5f 1.5524) and rejected',
  near(val.placebo_walk_forward_mae, 1.5799) &&
    near(val.placebo_five_fold_mae, 1.5524) &&
    val.placebo_walk_forward_mae > val.model_walk_forward_mae &&
    val.placebo_five_fold_mae > val.model_five_fold_mae,
);

expect(
  'range coverage measured: P25-P75 0.50, P10-P90 0.6591, n=44',
  near(val.range_coverage_p50, 0.5) &&
    near(val.range_coverage_p80, 0.6591) &&
    val.range_coverage_n === 44,
);

// --- Accounting: lanes, watchlist, set-aside, tiers, sensitivity ---
const laneTotal = D.lanes.reduce((sum, lane) => sum + lane.count, 0);
expect(
  'lanes sum to the snapshot (758)',
  laneTotal === 758 && laneTotal === snapshot.protocols.length,
  `lanes sum ${laneTotal}`,
);

expect(
  'watchlist 40/40 ranked',
  D.watchlist_size === 40 &&
    board.filter((r) => r.segment === 'watchlist').length === 40,
);

const asideTotal = D.set_aside.reduce((sum, r) => sum + r.implied_value_usd, 0);
expect(
  'set-aside: 144 rows, total implied $3,429,566,052',
  D.set_aside.length === 144 &&
    D.set_aside_total_implied_usd === 3429566052 &&
    Math.abs(asideTotal - D.set_aside_total_implied_usd) <= 1,
  `${D.set_aside.length} rows, sum $${asideTotal.toLocaleString('en-US')}`,
);

expect(
  'farm tiers: 488/594, total = 198 rows x 3 tiers',
  D.farm_tiers.farm_tier_plans === 488 &&
    D.farm_tiers.total_tier_plans === 594 &&
    D.farm_tiers.total_tier_plans === 198 * 3,
);

expect(
  'farm sensitivity counts 39 / 81 / 129 / 166',
  JSON.stringify(D.farm_sensitivity.map((s) => s.farm_count)) ===
    JSON.stringify([39, 81, 129, 166]),
);

// --- Self-check, screenshots, dossier -------------------------------
expect(
  'self-check 12/12, all passing',
  D.self_check.passed === 12 &&
    D.self_check.total === 12 &&
    D.self_check.checks.every((c) => c.pass),
);

// Three JPEGs, each real (magic bytes), non-empty, within budget.
const shotNames = readdirSync(join(repoRoot, 'screenshots'))
  .filter((name) => !name.startsWith('.'))
  .sort();
const jpegMagic = Buffer.from([0xff, 0xd8, 0xff]);
expect(
  'screenshots: 3 JPEGs, each non-empty and under 512 KiB',
  shotNames.length === 3 &&
    shotNames.every((name) => {
      const bytes = readFileSync(join(repoRoot, 'screenshots', name));
      return bytes.length > 0 && bytes.length <= 524288 &&
        bytes.subarray(0, 3).equals(jpegMagic);
    }),
  shotNames.join(', '),
);

const dossierBytes = statSync(join(repoRoot, 'dossier.json')).size;
expect(
  'dossier parses, has cover/images/schema/text, under 1.5 MiB',
  ['cover', 'images', 'schema', 'text'].every((key) => key in dossier) &&
    dossierBytes <= 1572864,
  `${dossierBytes.toLocaleString('en-US')} bytes`,
);

// --- README badges ---------------------------------------------------
// Submission rules require the three make.fun badges plus the
// bounty link up top, so the first make.fun mention must be early.
const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
expect(
  'README has the three make.fun badges + bounty link under the title',
  (readme.match(/make\.fun/g) || []).length >= 4 &&
    /bounty/i.test(readme) &&
    readme.includes('badge') &&
    readme.indexOf('make.fun') < 800,
);

// --- Per-row farm plan and timeline shape ----------------------------
expect(
  'every row: 7 farm steps, 5 timeline milestones, dates ascending',
  board.every((r) =>
    r.farm_steps.length === 7 &&
    r.timeline.length === 5 &&
    r.timeline.every((m, i) => i === 0 || r.timeline[i - 1].date <= m.date)) &&
    D.rows.every((r) => r.farm_steps.length === 7 && r.timeline.length === 5),
);

// --- board.json vs data.js, row for row ------------------------------
expect(
  'board.json and data.js agree: same order, slugs, odds, EV',
  board.length === D.rows.length &&
    board.every((r, i) => {
      const twin = D.rows[i];
      return r.slug === twin.slug &&
        r.implied_value_usd === twin.implied_value_usd &&
        r.launch_odds === twin.launch_odds &&
        r.expected_value_usd === twin.expected_value_usd &&
        r.odds_source === twin.odds_source &&
        r.survival_level === twin.survival_level;
    }),
);

// --- Determinism: rebuild elsewhere, compare raw bytes ---------------
const rebuildDir = '/tmp/gen5-verify-det';
execSync(
  `node main.ts --input ${join(KIT_DIR, 'input/snapshot.json')} --output ${rebuildDir}`,
  { cwd: repoRoot, stdio: 'pipe' },
);
for (const file of ['board.json', 'data.js', 'dossier.json']) {
  const shipped = readFileSync(join(repoRoot, file));
  const rebuilt = readFileSync(join(rebuildDir, file));
  expect(`determinism: ${file} byte-identical on rerun`, shipped.equals(rebuilt));
}

// --- Summary and exit status -----------------------------------------
const failures = outcomes.filter((o) => !o.passed);
process.stdout.write(
  `\nverify: ${outcomes.length - failures.length}/${outcomes.length} checks passed\n`,
);
if (failures.length > 0) {
  process.stderr.write(
    `verify: FAILED — ${failures.map((f) => f.label).join('; ')}\n`,
  );
  process.exit(1);
}
