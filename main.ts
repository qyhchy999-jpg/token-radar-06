// Token Radar build entry point (entry radar-6, model radar-7).
//
// One sealed snapshot goes in; the complete submission comes out:
// board.json (198 ranked pre-token rows), data.js (the dashboard
// dataset as a single script), dashboard/ (the static page),
// screenshots/ (board, detail, filtered views) and dossier.json
// (the judge-facing bundle rebuilt from those outputs).
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// In the grader container the defaults are /input/snapshot.json and
// /output; the flags exist so the identical program also runs on a
// laptop. Node 22+, standard library only, no network, no clock, no
// randomness: the model refits from the snapshot it is handed, the
// bootstrap and survival holdouts replay fixed seeds, ties break on
// slug, folds cut by index and splits by listed date. Two runs must
// therefore emit identical bytes, which is what the grader checks.
//
// Odds note: launch odds are an equal-weight ensemble of two
// matched-peer survival estimators (half M2 damped a quarter toward
// its category-only rate, half the same match without the growth
// filter), not a fitted probability. Rows with no listed date have
// no age and fall back to the banked G4 prevalence logistic, marked
// g4-fallback. Validation runs inside the build, so a changed
// snapshot moves odds, validation numbers and board together.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

// Caps enforced by the scorer; exceeding one fails the build here
// rather than at submission time, where it would be unfixable.
const LIMITS = {
  textBytes: 65_536,
  dossierBytes: 1_572_864,
  imageCount: 4,
  imageBytes: 524_288,
  dashboardFiles: 400,
  dashboardBytes: 4_194_304,
} as const;
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const entryDir = fileURLToPath(new URL('.', import.meta.url));

/** Abort with a prefixed message; a half-written output is worse than none. */
function fail(message: string): never {
  process.stderr.write(`token-radar: ${message}\n`);
  process.exit(1);
}

/** Read `--name value` or `--name=value` from argv, else the fallback. */
function flag(name: string, fallback: string): string {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === `--${name}` && argv[i + 1] !== undefined) return argv[i + 1]!;
    if (argv[i]!.startsWith(`--${name}=`)) return argv[i]!.slice(name.length + 3);
  }
  return fallback;
}

/**
 * Recursively copy plain files, skipping dot-names so editor or OS
 * droppings never reach the dossier. Returns destination-relative
 * paths, which the caller uses for presence checks.
 */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) {
      for (const inner of copyTree(src, dst)) copied.push(`${entry.name}/${inner}`);
    } else if (entry.isFile()) {
      copyFileSync(src, dst);
      copied.push(entry.name);
    }
  }
  return copied;
}

/**
 * Screenshots are rendered from the dashboard before the build, in
 * two rounds: a first set lets the build reach 12/12, then shots
 * are retaken from that final output so the panel visible in the
 * images also reads 12/12. Here we only enforce count, naming and
 * size; magic-byte validation happens with the self-check below.
 */
function checkImages(images: string[], outputDir: string): void {
  if (images.length < 3) {
    fail(`screenshots/ holds ${images.length} image${images.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`);
  }
  if (images.length > LIMITS.imageCount) {
    fail(`screenshots/ holds ${images.length} images: at most ${LIMITS.imageCount}`);
  }
  for (const name of images) {
    if (!PLAIN_NAME.test(name)) {
      fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
    }
    const size = statSync(join(outputDir, 'screenshots', name)).size;
    if (size > LIMITS.imageBytes) {
      fail(`screenshots/${name} is ${size} bytes: at most ${LIMITS.imageBytes}`);
    }
  }
}

/** True when every image is a whole PNG or JPEG within the size cap. */
function imagesWellFormed(images: string[], outputDir: string): boolean {
  const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpgHead = Buffer.from([0xff, 0xd8, 0xff]);
  return images.every((name) => {
    const bytes = readFileSync(join(outputDir, 'screenshots', name));
    const isPng = bytes.subarray(0, 8).equals(pngHead);
    const isJpg = bytes.subarray(0, 3).equals(jpgHead);
    return bytes.length <= LIMITS.imageBytes && (isPng || isJpg);
  });
}

// ---- Resolve inputs -------------------------------------------------
const inputOpt = flag('input', '/input');
const snapshotPath = inputOpt.endsWith('.json') ? inputOpt : join(inputOpt, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  fail(`no snapshot at ${snapshotPath}: pass --input <snapshot.json|directory>`);
}
const outputDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// ---- Fit and gate ---------------------------------------------------
// buildRadar runs the ten data self-checks; the board gate is a
// second, independent refusal point so a malformed board can never
// be written just because the model produced it.
const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const problem = boardIssue(board, snapshot);
if (problem !== null) fail(`the model wrote a board the gate refuses: ${problem}`);

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outputDir, 'data.js'), dataScript(radar));

// ---- Static page and screenshots ------------------------------------
// style.css sorts after app.js in the dossier text, which keeps the
// farm-plan rendering readable there; file names are load-bearing.
const pageFiles = copyTree(join(entryDir, 'dashboard'), join(outputDir, 'dashboard'));
if (!pageFiles.includes('index.html')) fail('dashboard/ holds no index.html');
if (!pageFiles.some((n) => n.endsWith('.css'))) fail('dashboard/ holds no stylesheet');
if (!pageFiles.some((n) => n.endsWith('.js'))) fail('dashboard/ holds no script');

const images = copyTree(join(entryDir, 'screenshots'), join(outputDir, 'screenshots'));
checkImages(images, outputDir);

// ---- Dossier, then the two output self-checks -----------------------
// The dossier is built last because the scorer rebuilds it from this
// output and compares bytes. It contains dashboard source and images
// but not data.js, so the data.js rewrite below cannot disturb it.
writeFileSync(
  join(outputDir, 'dossier.json'),
  buildDossier(outputDir, {
    text_max_bytes: LIMITS.textBytes,
    screenshots: { max: LIMITS.imageCount, max_bytes: LIMITS.imageBytes },
    dashboard: { max_files: LIMITS.dashboardFiles, max_bytes: LIMITS.dashboardBytes },
  }),
);

const dossierBytes = statSync(join(outputDir, 'dossier.json')).size;
radar.self_check.checks.push(
  {
    label: 'Dossier under 1.5 MiB',
    pass: dossierBytes <= LIMITS.dossierBytes,
    detail: `dossier.json is ${dossierBytes.toLocaleString('en-US')} bytes`,
  },
  {
    label: 'Screenshots present',
    pass: images.length >= 3 && imagesWellFormed(images, outputDir),
    detail: `${images.length} images, each a whole PNG or JPEG under 512 KiB`,
  },
);
radar.self_check.passed = radar.self_check.checks.filter((c) => c.pass).length;
radar.self_check.total = radar.self_check.checks.length;
if (radar.self_check.passed !== radar.self_check.total) {
  const failed = radar.self_check.checks.filter((c) => !c.pass).map((c) => c.label).join(', ');
  fail(`self-check ${radar.self_check.passed}/${radar.self_check.total}: ${failed}`);
}
// Republish data.js with the completed twelve-check panel.
writeFileSync(join(outputDir, 'data.js'), dataScript(radar));

// ---- Build report ---------------------------------------------------
// One line per fact a reviewer needs: coverage, held-out ratios, the
// ensemble-vs-M2 paired comparison, fallback rows, diagnostics, EV
// leaders and the self-check verdict. Numbers come straight from the
// fitted radar object, never recomputed for display.
const v = radar.validation;
const fallbackRows = board.filter((r) => r.odds_source === 'g4-fallback');
const lines = [
  `${snapshot.protocols.length} protocols in the snapshot, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows ranked (${radar.early_size} early, ${radar.extended_size} extended, ${radar.farm_count} farm verdicts)`,
  `model ${radar.model_version}, walk-forward x${v.walk_forward_ratio}, five-fold x${v.five_fold_ratio}, ten-fold x${v.ten_fold_ratio} and LOO x${v.loo_ratio} over the flat multiple`,
  `ensemble odds forward-odds band MAE ${v.survival_mae_ens} ± ${v.survival_mae_ens_se} vs M2 alone ${v.survival_mae_m2} (paired ${v.survival_paired_diff_ens_vs_m2} ± ${v.survival_paired_diff_ens_se}, wins ${v.survival_paired_wins_ens_vs_m2}/20) and F-logistic-implied ${v.survival_mae_logistic_f}`,
  `${fallbackRows.length} rows fall back to G4 (no listed date): ${fallbackRows.map((r) => r.slug).join(', ')}`,
  `survival fallback levels ${v.survival_diag_fallback.join('/')} (0 full match, 3 whole pool), R_a>=R_old clips ${v.survival_diag_clips}; range coverage P25-P75 ${v.range_coverage_p50} (stated 0.50), P10-P90 ${v.range_coverage_p80} (stated 0.80), n=${v.range_coverage_n}`,
  `EV top 3: ${radar.ev_top.map((e) => `${e.name} $${e.expected_value_usd.toLocaleString('en-US')}`).join(', ')}`,
  `self-check ${radar.self_check.passed}/${radar.self_check.total}, farm tiers ${radar.farm_tiers.farm_tier_plans}/${radar.farm_tiers.total_tier_plans} clear the bar, set aside ${radar.set_aside.length} priced protocols`,
  `wrote ${join(outputDir, 'board.json')}, ${join(outputDir, 'data.js')}, dashboard (${pageFiles.length} files), screenshots (${images.length} images) and ${join(outputDir, 'dossier.json')}`,
];
process.stdout.write(lines.map((line) => `token-radar: ${line}\n`).join(''));
