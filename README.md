# Token Radar — radar-6 (model radar-7)

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/qyhchy999-jpg/token-radar-06/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/qyhchy999-jpg/token-radar-06/reward.svg)](https://make.fun/bounty/token-radar-01)

Bounty: https://make.fun/bounty/token-radar-01

This entry ranks the protocols in a sealed DefiLlama snapshot whose
record shows no token. Each ranked row gets three things: an implied
launch value fitted from the traded protocols in the same snapshot,
launch odds from matched-peer survival rates, and a costed farm
verdict. A static dashboard exposes every row's uncertainty, odds
source and farm plan, and `main.ts` reproduces every number from the
snapshot alone.

## What changed in this generation

Only the odds model. The previous entry used one survival estimator,
M2 (peers matched by category, size and growth bucket). Radar-6
averages two estimators with equal weight:

- half M2, damped a quarter of the way toward its category-only
  forward rate: `0.75 * M2 + 0.25 * category-only`;
- half the same peer match with the growth filter removed.

In one line: `0.5 * (0.75 * M2 + 0.25 * category-only) + 0.5 * no-growth`.
Each half was measured separately first; the ensemble is the first
variant to beat M2 on band error, cell error and cohort stability at
the same time, on two independent split sets (head-to-head below).
The value model did not change at all: a fresh battery of value
alternatives found nothing stronger, so the fit stays byte-identical.

## Running the build

```bash
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22 or newer, standard library only, no network. Output:
`board.json`, `data.js`, `dashboard/`, `screenshots/`, `dossier.json`.
Runs are byte-deterministic: the model refits at run time, bootstrap
and survival holdouts replay fixed seeds, sorts break ties on slug,
folds cut by index, splits cut by listed date, and nothing reads the
clock or a random source.

## Headline numbers (snapshot 2026-11-14, 758 protocols)

| | |
| --- | --- |
| Pre-token rows ranked | 198 (138 early + 20 extended) |
| Farm verdicts | 129 of 198 |
| Top by expected value | Sentora Curator, $2,892,430 |
| Value model | log(mcap/TVL) = category offset + 7.7877 − 0.5263 × log(TVL) |
| Value held-out error | walk-forward 1.5228, five-fold 1.5467, LOO 1.5643 |
| Launch odds | equal-weight ensemble of two survival estimators (see below) |
| Survival-task MAE | 0.0381 ± 0.0042 ensemble vs 0.0390 ± 0.0043 M2 alone (20× stratified holdout) |
| Self-check | 12/12 |
| Dossier | 752,844 bytes (cap 1,572,864) |

## The value model

Radar-7 fits traded protocols' market-cap-to-TVL ratios in log space:

```
log(mcap / TVL) = category offset + 7.7877 - 0.5263 * log(TVL)
```

Implied value therefore scales as TVL^0.474. Each category keeps its
own multiple, shrunk toward the global median with K=10: a category
with n comps keeps n/(n+10) of its own multiple and 10/(n+10) of the
global one. Fitted category multiples for this snapshot:

| Category | Comps | Median ratio | Multiple |
| --- | --- | --- | --- |
| Canonical Bridge | 8 | 0.746x | 1.638x |
| Basis Trading | 7 | 0.654x | 1.496x |
| Bridge | 6 | 0.557x | 1.358x |
| Dexs | 11 | 0.342x | 1.189x |
| RWA | 9 | 0.275x | 1.054x |
| Yield | 9 | 0.191x | 0.888x |
| Lending | 15 | 0.132x | 0.690x |
| Liquid Staking | 9 | 0.041x | 0.426x |

Growth, age and chain count were fitted and dropped: none improved
held-out error on both tests, so the model does not pretend they
predict value. **The value model is unchanged from radar-4.** For
this generation a fresh battery — piecewise size slope, log TVL
squared, per-category slopes, growth re-checked, recency-weighted
fits, the K scan from 5 to 20, two-pass trimmed fits, ridge-64
category effects, the K-ensemble, and the log-TVL × super-group
interaction — found nothing that wins all three log-MAE tests
against it.

Held-out validation (mean absolute log error, lower is better):

| Split | Flat 0.25x | Fitted | Ratio |
| --- | --- | --- | --- |
| Walk-forward | 1.8213 | 1.5228 | x1.1961 |
| Five-fold | 1.7559 | 1.5467 | x1.1353 |
| Ten-fold | 1.7559 | 1.5680 | x1.1198 |
| Leave-one-out | 1.7559 | 1.5643 | x1.1225 |

Walk-forward trains on protocols listed before 2024-02-28 and tests
after; five-fold and ten-fold cut by index. A term stays only if it
improves both walk-forward and five-fold error by at least 1% over
the model without it.

### Negative control

A placebo feature — the next protocol's 7-day growth in snapshot
order, which must not help — was fitted the same way and rejected:
walk-forward 1.5228 → 1.5799, five-fold 1.5467 → 1.5524. Both errors
get worse, so the keep-rule rejects it. Both numbers are computed in
the build, not written in by hand.

### Range coverage, measured

Share of later-listed caps falling inside the printed ranges, on the
walk-forward test set (n = 44):

| Printed range | Stated coverage | Measured |
| --- | --- | --- |
| P25–P75 | 50% | 0.50 (22 of 44) |
| P10–P90 | 80% | 0.66 (29 of 44) |

The P10–P90 range is too narrow in the tails. Intervals are printed
as they are; they were not widened to hide the gap.

## Launch odds: survival, not prevalence

Board odds are P(eventually records a token | not recorded by its
current age), estimated by the equal-weight ensemble described above.
M2 matches peers by same category, |Δlog TVL| ≤ 0.5 and same
7-day-growth bucket (< −10% / −10–0% / ≥ 0%, null → 0). For each
estimator, forward odds = (R_old − R_age) / (1 − R_age), where R_age
is the tokenized share of peers by the protocol's age and R_old the
share by the oldest cohort's age (1851 days), with an empirical-Bayes
shrink (m = 8) toward the pool-wide window rate. R(a) windows are
±180 days, widening to ±365; R_old windows are [1486, 1851],
widening to [1095, 1851]. Under 15 peers the estimator falls back:
drop growth, then drop size, then drop category (whole pool); a
window with under 8 peers returns null and the chain moves on. Odds
are clipped to [0.02, 0.98].

Seven rows have no listed date and therefore no age. They fall back
to the banked G4 prevalence logistic, are marked `g4-fallback` on
the board, and are never silently mixed with survival odds:

| Row | G4 odds |
| --- | --- |
| abstract | 0.4211 |
| defi-saver-asset-management | 0.1638 |
| kava-mint | 0.6796 |
| lightning-network | 0.7386 |
| noble | 0.5901 |
| plasma-one | 0.6612 |
| set-protocol | 0.4450 |

Two of the seven farm under their G4 odds (kava-mint, plasma-one).

### Survival validation

20× stratified 50/50 holdout, seed 20261130, ground truth from each
test set's own tokenization rates. Forward-odds band MAE, lower is
better:

| Method | Band MAE | SE | F(a) MAE | Cell MAE | Decision |
| --- | --- | --- | --- | --- | --- |
| Ensemble (board) | 0.0381 | ± 0.0042 | 0.0224 | 0.0750 | kept |
| Survival M2 alone | 0.0390 | ± 0.0043 | 0.0224 | 0.0750 | tested |
| Survival M1 | 0.0475 | ± 0.0053 | — | — | tested |
| Survival M3 (no category) | 0.0630 | ± 0.0062 | — | — | tested |
| Logistic F, implied | 0.3250 | ± 0.0080 | 0.0656 | 0.0976 | rejected |
| Logistic G4, implied | 0.2845 | ± 0.0111 | 0.0744 | 0.1059 | rejected |

Paired ensemble vs M2 on the same repeats: −0.0010 ± 0.0003, wins
16/20 (about 3.4 standard errors). On a second, independent split
set (seed 20261131) the paired difference is −0.0011 ± 0.0003, wins
16/20, and the (band × size-tercile) forward-odds cell error also
improves on both sets (−3.0 and −2.3 standard errors).
Leave-one-listing-year-out weighted error falls from 0.0402 (M2) to
0.0350 (ensemble). Paired M2 vs F-logistic: −0.286 ± 0.0103, wins
20/20 repeats (about 28 standard errors). The logistic rows are the
old prevalence models evaluated on the survival task — same quantity,
wrong curve. Current-label AUC/Brier is the wrong target for a
peer-group survival rate and is never reported for it.

Band calibration (mean prediction vs test-set truth):

| Age band | Truth | Survival M2 | Logistic F | Logistic G4 |
| --- | --- | --- | --- | --- |
| 0–90 days | 0.719 | 0.755 | 0.327 | 0.429 |
| 91–365 days | 0.708 | 0.733 | 0.364 | 0.406 |
| 366–730 days | 0.684 | 0.706 | 0.308 | 0.350 |
| 731–1460 days | 0.456 | 0.493 | 0.203 | 0.221 |
| 1461+ days | 0.000 | 0.109 | 0.060 | 0.066 |

Fallback levels over the validation's predictions: 6370 / 1734 /
7322 / 3714 (0 = full match, 3 = whole pool); R_a ≥ R_old clips:
1233. Fewer than half of rows get the full match — the win above is
the win of this implementation, fallbacks included.

Mean odds on the ranked rows, by age:

| Age band | Rows | Survival M2 | G4 prevalence |
| --- | --- | --- | --- |
| 0–90 days | 27 | 0.77 | 0.78 |
| 91–365 days | 54 | 0.78 | 0.69 |
| 366–730 days | 76 | 0.75 | 0.55 |
| 731–1460 days | 29 | 0.58 | 0.38 |
| 1461+ days | 5 | 0.10 | 0.23 |

The prevalence logistic falls with age; survival odds fall much more
slowly. That is the point: an old protocol that has not recorded yet
is not a protocol that will never record.

### Caveat: cohorts are not perfectly stationary

Leave-one-listing-year-out (train on all protocols except those
listed in year Y, test on year Y):

| Listed | Truth | Survival | Logistic F |
| --- | --- | --- | --- |
| 2022 | 0.100 | 0.032 | 0.078 |
| 2023 | 0.043 | 0.273 | 0.158 |
| 2024 | 0.584 | 0.521 | 0.307 |
| 2025 | 0.668 | 0.622 | 0.397 |
| 2026 | 0.704 | 0.653 | 0.331 |

The 2023 cohort recorded far faster than the age curve predicts:
survival says 27% against a truth of 4%. The estimator assumes the
record-rate curve is stable across listing cohorts, and that
assumption is not perfect. The win is validated on average across
cohorts, not for every cohort.

## Head-to-head vs the previous entry

Same snapshot, same splits, same metric.
`node scripts/head-to-head.mjs` exits 0 only if the value model does
not lose and the ensemble odds win significantly:

| Test | Previous entry (M2 odds) | This entry (ensemble) | Verdict |
| --- | --- | --- | --- |
| Value walk-forward | 1.5228 | 1.5228 | tie (expected) |
| Value five-fold | 1.5467 | 1.5467 | tie (expected) |
| Value leave-one-out | 1.5643 | 1.5643 | tie (expected) |
| Survival band MAE, split set A | 0.0390 (M2) | 0.0381 (ensemble) | ensemble wins, paired −3.4 SE, 16/20 |
| Survival band MAE, split set B | 0.0374 (M2) | 0.0363 (ensemble) | ensemble wins, paired −3.7 SE, 16/20 |
| Leave-year-out weighted MAE | 0.0402 | 0.0350 | ensemble wins |

The value tie is the design: the value model did not change. The
improvement is entirely in the odds.

## Farm economics

Assumptions, stated plainly: a launch pays 5% of its implied value
to farmers, shared among one farmer per $5,000 of TVL. A farm
verdict needs expected net of at least $5 per active hour and launch
odds of at least 0.30. Active hours count the work, not the waiting.
Gas is priced per chain from the protocol's own first chain. Each
row's break-even odds are where its expected net is exactly zero;
above 1.00 the row never breaks even. Deposit tiers price the same
farm at $50, $250 and $1,000 of capital: 488 of 594 tier-plans clear
the bar.

Farm verdicts by farmer density (sensitivity, not a prediction):

| Farmers | FARM verdicts |
| --- | --- |
| 1 per $1,000 of TVL | 39 |
| 1 per $2,000 of TVL | 81 |
| 1 per $5,000 of TVL | 129 |
| 1 per $10,000 of TVL | 166 |

One farmer per $1,000 of TVL implies millions of farmers for the
largest protocols, which no airdrop has had; one per $5,000 still
implies about half a million for the largest, high but within the
range of large airdrops. The count moves with the assumption, so the
table shows it instead of hiding it.

Top 10 by expected value:

| Rank | Protocol | Expected value | Survival odds | G4 odds |
| --- | --- | --- | --- | --- |
| 1 | Sentora Curator | $2,892,430 | 0.81 | 0.89 |
| 2 | Steakhouse Financial | $2,873,576 | 0.80 | 0.77 |
| 3 | Gauntlet | $2,207,061 | 0.80 | 0.57 |
| 4 | Veda | $2,045,946 | 0.75 | 0.58 |
| 5 | USDD | $1,703,657 | 0.75 | 0.18 |
| 6 | Nonce Capital | $1,322,131 | 0.82 | 0.89 |
| 7 | Upshift | $1,185,709 | 0.75 | 0.74 |
| 8 | Bittensor dTAO | $1,042,954 | 0.63 | 0.39 |
| 9 | RockawayX | $1,013,080 | 0.82 | 0.94 |
| 10 | BitFi Basis | $938,051 | 0.59 | 0.14 |

## Full accounting

Every protocol in the snapshot sits in exactly one lane:

| Lane | Count | What it means |
| --- | --- | --- |
| watchlist-ranked | 40 | on the house watchlist, ranked |
| pre-token-ranked | 158 | pre-token, ranked |
| traded | 416 | already has a token, used as comps or calibration |
| excluded-wrapped | 91 | wrapped or versioned tokens, set aside |
| excluded-versioned | 11 | versioned, set aside |
| excluded-exchange | 0 | exchange, set aside |
| excluded-cex | 42 | centralised exchange, set aside |

144 pre-token protocols are set aside by the lane rule and priced by
the same model in the method panel instead of vanishing from the
accounting. Together they would be worth $3,429,566,052 at their
implied values.

## The dashboard

`dashboard/` is a static page (no fetch, no clock). The cover leads
with the board, an integrity strip and KPI tiles — including the
ensemble-odds band MAE 0.0381 against M2 alone — followed by
evidence tables for value error, odds methods (Ensemble (board) row
first) and odds by age. The method panel carries the term-selection
table with the placebo row, the ensemble-odds explanation and
survival validation tables, range coverage, the calibration curve,
category multiples, farm economics and the full 12-item self-check.

Each row opens a detail view: model decomposition
(base × size × category = predicted ratio), nearest priced peers,
odds source and fallback level, a T-bill 4% benchmark against
expected net over the hold, a drop-share × deposit sensitivity grid,
the exit rule, deposit tiers, the farm plan steps and a dated farm
timeline. Filters and the selected row are carried in the URL hash,
so a view can be shared as a link. A sandbox re-ranks the board
under reader-chosen slope, allocation and farmer density; it is
what-if only and never changes `board.json`.

`scripts/shoot.mjs` renders the three screenshots with Node's
built-in WebSocket client and Chrome DevTools Protocol — no
Playwright or Puppeteer dependency. `scripts/verify.mjs` runs
independent checks on the build products (board order and recompute,
EV top 10, fallback levels, the 7 G4 rows, validation numbers,
placebo, coverage, lanes, set-aside, tiers, screenshots, dossier
size, README badges, determinism) and exits non-zero if any fails.

## What this entry does not claim

- Implied value is a model, not a price. Odds are a peer-record
  rate, not a prediction. Nothing here is financial advice.
- The survival estimator assumes cohort stationarity; the 2023
  cohort breaks it (see the table above).
- The P10–P90 ranges are too narrow in the tails (measured 0.66
  against a stated 0.80).
- Fewer than half of validation predictions get the full peer match;
  the rest fall back to looser peer groups.
- The value model is deliberately unchanged from the previous entry:
  the improvement in this generation is the odds model, and the
  head-to-head table above shows exactly that.
