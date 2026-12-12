# Bias engine — papers

A paper per micro-module of `lib/bias/`, plus eight cross-cutting papers on scoring, regime, leakage, threshold
strictness, variants, optimisation, the upgrade queue and the meta-controller.

Prepared 2026-12-12. **No production code was changed.** Parent dossier: [`../README.md`](../README.md).

## Why this exists

The parent dossier establishes *that* the bias engine's trade-facing output is not a working gate (pooled ρ 0.004
between `conviction` and trade outcome over 2,637 replayed trades). This set goes one level down: each of the 22 modules
gets its own paper — what it computes, which constants it hard-codes, where it can leak or fail, what variants exist,
and what its upgrade is worth. The cross-cutting papers then reassemble the module findings into the systemic subjects:
the score itself, the regime layer, leakage, identifier discipline, and the smart layer above all of it.

## Reading order

Start at [c01-scoring-system.md](crosscut/c01-scoring-system.md) for the thesis, then read the micros in pipeline order.
Each micro paper is self-contained and ends with a numbered upgrade queue entry that [c07](crosscut/c07-upgrade-queue.md)
aggregates.

## Micros (pipeline order)

| # | Paper | Module | Lines | One-line role |
|---|---|---|---|---|
| M01 | [m01-data.md](micros/m01-data.md) | `lib/bias/data.js` | 214 | Feed: closed-bar normalisation, per-TF cache, bridge fetch |
| M02 | [m02-adaptive.md](micros/m02-adaptive.md) | `lib/bias/adaptive.js` | 151 | Control kernel: causal ATR, vol regime, efficiency ratio, decay |
| M03 | [m03-structure.md](micros/m03-structure.md) | `lib/bias/structure.js` | 201 | Swing sequence, BOS/MSS event stream |
| M04 | [m04-institutional.md](micros/m04-institutional.md) | `lib/bias/institutional.js` | 615 | Causal fractals, displacement, PD arrays, liquidity raids |
| M05 | [m05-ranges.md](micros/m05-ranges.md) | `lib/bias/ranges.js` | 400 | Dealing range, premium/discount, OTE, exhaustion |
| M06 | [m06-zones.md](micros/m06-zones.md) | `lib/bias/zones.js` | 412 | Order blocks, FVG/imbalance zones, OB quality |
| M07 | [m07-liquidity.md](micros/m07-liquidity.md) | `lib/bias/liquidity.js` | 655 | Pools, sweeps, QML, session context |
| M08 | [m08-htf-fvg.md](micros/m08-htf-fvg.md) | `lib/bias/htfFvg.js` | 535 | 4H imbalance stacks and inversions |
| M09 | [m09-htf-liquidity.md](micros/m09-htf-liquidity.md) | `lib/bias/htfLiquidity.js` | 519 | HTF draw-on-liquidity, daily/weekly extremes |
| M10 | [m10-retracement.md](micros/m10-retracement.md) | `lib/bias/retracement.js` | 444 | Pullback depth/velocity/OTE quality |
| M11 | [m11-reversals.md](micros/m11-reversals.md) | `lib/bias/reversals.js` | 354 | Sweep wicks, V-shapes, grind→displacement, strong levels |
| M12 | [m12-buildup.md](micros/m12-buildup.md) | `lib/bias/buildup.js` | 327 | Trendline liquidity, compression |
| M13 | [m13-volume.md](micros/m13-volume.md) | `lib/bias/volume.js` | 238 | Volume profile, participation, delta proxy, absorption |
| M14 | [m14-context.md](micros/m14-context.md) | `lib/bias/context.js` | 411 | Risk tape, SMT divergence, currency strength |
| M15 | [m15-group.md](micros/m15-group.md) | `lib/bias/group.js` | 165 | Group confirmation across correlated symbols |
| M16 | [m16-playbook.md](micros/m16-playbook.md) | `lib/bias/playbook.js` | 78 | Named setup detection (sweep → MSS) |
| M17 | [m17-lenses.md](micros/m17-lenses.md) | `lib/bias/lenses.js` | 218 | Eight-lens regime-weighted vote, stability jitter |
| M18 | [m18-brain.md](micros/m18-brain.md) | `lib/bias/brain.js` | 1041 | Verdict ladder, conviction table, action/invalidation |
| M19 | [m19-engine.md](micros/m19-engine.md) | `lib/bias/engine.js` | 1109 | Driver assembly, dampeners, confidence, aggregate |
| M20 | [m20-news.md](micros/m20-news.md) | `lib/bias/news.js` | 62 | Economic calendar risk |
| M21 | [m21-notify.md](micros/m21-notify.md) | `lib/bias/notify.js` | 6 | Decommissioned setup-notification hook |
| M22 | [m22-primitive.md](micros/m22-primitive.md) | `lib/bias/primitive.js` | 556 | Telemetry renderer (display only) |

22 modules, 8,711 lines — the same inventory and counting method (`wc -l`) as `../01-system-map.md`.

## Cross-cutting papers

| Paper | Subject | Headline |
|---|---|---|
| [c01](crosscut/c01-scoring-system.md) | Proper scoring system | The score is not a weighted mean: one lens at 30 reports **55**; replace with calibrated probability → expected R |
| [c02](crosscut/c02-regime-and-adaptivity.md) | Regime, adaptivity, dynamicness | The regime scales 19 of 676 thresholds (2.8 %) and never touches a weight |
| [c03](crosscut/c03-leakage.md) | Leakage | 5 of 22 modules check `closed`; `ranges.js` validates a break with the next bar; a truncation test is specified |
| [c04](crosscut/c04-overstrict-identifiers.md) | Over-strict identifiers | 676 threshold comparison sites, 175 against bare decimals or two-digit constants |
| [c05](crosscut/c05-variants.md) | Variants | One alternative formulation per module, five worth building first |
| [c06](crosscut/c06-optimizations.md) | Optimisation | Six structural hot spots, orders of improvement, measurement first |
| [c07](crosscut/c07-upgrade-queue.md) | Upgrade queue | 42 items in five phases, each with a rollback |
| [c08](crosscut/c08-smart-layer.md) | The smart layer | Meta-labelling, shrinkage before bandits, drift → degrade and page |

## The five findings worth reading first

1. **The score's arithmetic is not what its consumers assume** — `../../../../lib/bias/lenses.js:137-142` divides by an evidence-weighted
   denominator while multiplying an unweighted numerator, so a single lens scoring 30 is reported as 55, and 10 as 24
   ([M17](micros/m17-lenses.md) L1, [C01](crosscut/c01-scoring-system.md) §1).
2. **Conviction is a six-value lookup**, not a measurement: the verdict assigns 88/84/80/75/65/40 and the aggregate clamps
   to [35, 95] ([M18](micros/m18-brain.md) B1, [M19](micros/m19-engine.md) E1).
3. **One constant decides raid vs break at 1.5 ATR**, and the two readings point the score in opposite directions
   ([M04](micros/m04-institutional.md) I1, [C04](crosscut/c04-overstrict-identifiers.md) #1).
4. **The regime is wired in from M15** — a 45-minute label tilting an H4 thesis, and it reaches no weight
   ([M02](micros/m02-adaptive.md) A1b, [C02](crosscut/c02-regime-and-adaptivity.md) §2).
5. **`ranges.js` accepts a break because the *next* bar displaced** — harmless live, but it makes the intent
   unverifiable ([M05](micros/m05-ranges.md), [C03](crosscut/c03-leakage.md) §4).

## Conventions

- Code citations are relative to the citing paper's own folder, and the verifier resolves every one from that folder:
  a paper in `micros/` or `crosscut/` sits five folders below the repository root, so it cites
  `../../../../../lib/bias/<module>.js:<line>`; this README sits four below. Markdown links work the same way:
  `../../03-conviction-analysis.md`.
- `file:line` is exact for the revision read on 2026-12-12. A line that shifts is a line that changed.
- `P-xx` ids are local to a paper; `../02-findings.md` uses `F1..F11` and is not renumbered here.
- Numbers quoted from the replayed trades (ρ, win rate, break-even) come from `../03-conviction-analysis.md` and its
  artifacts; nothing in this folder re-estimates them.

## Verified / not verified

Verified in this pass, on the final files:

- `node .verify-papers.mjs` → `RESULT: ALL PASS (7 checks)`, exit 0:
  31 papers present, 112 relative links resolved, 90 code citations resolved from each paper's own folder (file exists,
  line in range, not on a blank line), no citation without its path, inventory 22 modules / 8,711 lines, census
  reproduced at 676 / 175, queue 42 items.
- The parent suite still passes: `node ../.verify.mjs`, `node test_master_bias_brain.mjs`,
  `node bias-v4-test.mjs`, `node test_lens_ensemble_audit.mjs` (run from the repository root).

Not verified:

- No replay was run for this folder, so every economic claim here is inherited from
  `../03-conviction-analysis.md` or is arithmetic on constants.
- Proposals in [c05](crosscut/c05-variants.md), [c07](crosscut/c07-upgrade-queue.md) and [c08](crosscut/c08-smart-layer.md)
  are designs, not measured results.
- The per-module "magic" split in [c04](crosscut/c04-overstrict-identifiers.md) §1 is automated; a handful of the
  counted constants are bar counts rather than market constants, which the paper says explicitly.
