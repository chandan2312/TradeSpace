# M19 · `lib/bias/engine.js` — driver assembly, dampeners and the aggregate

1,109 lines · imports 13 sibling modules · imported by the API route, scanner, brain, renderer.

## Abstract

The engine is the orchestrator: it turns frames into structures, structures into drivers with weights, drivers into a
vote through `lenses.js`, then applies dampeners, mixes in `brain.js`'s thesis and `group.js`'s confirmation, and
finally aggregates across symbols. It contains 118 numeric threshold comparisons — the most of any module — and it is
the only place where the score's *scale* is decided.

## The driver table

Drivers are `{pillar, lens, label, dir, w, note}`. Weights are literals at the point of creation; there is no table.
The set, as read:

| Driver | w | Line | Note |
|---|---|---|---|
| D1/H4 reversal anatomy | 10 / 8 | 118-140 | gated by `institutional.js` structure, `dirSum ≥ ±25` |
| Strong level proximity (D1/H4) | 18 / 14 | 146-160 | `w = baseW × clamp(1 − dist/(6·avg), 0.5, 1)`; gate `dist ≤ 4.5·avg` or `age ≤ 16` |
| HTF sweep | 15 | 300s | `dir = −side` (see [M07](m07-liquidity.md) L1) |
| Magnet / draw | 14 | — | from `htfLiquidity` |
| QML | 11 | — | |
| A+ alignment | 8 | 660 | HTF bias + fresh trigger agree |
| Cycle | 7 | — | |
| Setup | 18 | — | from `playbook.detectSetup` |
| SMT | 9 | — | |
| Value area / HVN / LVN | 5 / 4 / 3 | — | |
| Risk tape | 6 | — | |

MSS is the largest *class*: `w = conf.w × (0.6 + 0.4k) + 4k` with `k = |strength|/100`, `conf.w` = 4/6/4/3 by
timeframe, then `× 1.15` if `volRatio ≥ 1.5`, `× 0.85` if `≤ 0.6`, then `× (0.85 + 0.3·quality)`
(`../../../../../lib/bias/engine.js:74-96`). Every MSS driver is therefore between 0.72× and ~1.3× of a base that already varies by 2× across
timeframes — i.e. the "quality" of an MSS moves its weight less than the timeframe does.

Dampeners (lines 744-758) multiply the final score:

```
H4 range exhaustion (premium)  ×0.78   when coveragePct ≥ 85 and score > 10
H4 range exhaustion (discount) ×0.78   when coveragePct ≤ 15 and score < −10
```

`dampMult` is the product of applicable dampeners. Confidence is then

```
confidence = clamp((agreement/100) × completeness × (0.5 + 0.5·dampMult), 0, 1) × 100
```

with `completeness = 1 − missingTf/4`.

## The aggregate

`aggregate(results)` combines per-symbol results into a category view:

```js
boost = clamp(mean × 0.12, −8, 8)                      // only if members ≥ 3 and |boost| ≥ 2   (902)
pairWeight = max(0.35, conviction/70) × (0.8 + stability/100 × 0.4)   //      (945-947)
if (coverage < 1) weight × 0.75                       // coverage damp                (952)
conviction = clamp(score, 35, 95)                     // final clamp                  (—)
stability  = clamp(..., 10, 100)                      // final clamp
```

## Findings

**E1 · The final score is clamped to [35, 95] before it ever reaches the gate.** Rescaled to R multiples that is
0.70R–1.90R, which brackets the entire nominal trade range, so the clamp removes nothing and reveals nothing. It does,
however, guarantee that no symbol can ever be reported as "no conviction" or "certain". Together with the
`lenses.js` curve ([M17](m17-lenses.md) L1), this is the mechanical explanation for the observed 59–95 concentration.

**E2 · `coverage < 1 → ×0.75` is applied twice.** Once as a weight on the pair in `aggregate` and once as
`completeness` in `confidence` (`../../../../../lib/bias/engine.js:768`). A symbol missing H1 is damped by both. Double-counting a data-quality
penalty is exactly how a good setup on a thin frame becomes invisible.

**E3 · 0.78 is not a dampener, it is a regime switch.** A 22 % multiplicative step on the *entire score*, toggled by a
range position crossing 85 %. Near that boundary, a one-tick move flips the score by 22 % — and `ranges.js` computes
`coveragePct` from the live price ([M05](m05-ranges.md) R2), so the flip can happen intrabar. This is the largest
single discontinuity in the pipeline.

**E4 · `confidence` is not a probability and cannot be one.** It mixes agreement (a share), completeness (a bar count)
and the dampener (a multiplier) into a 0-100 number that the UI and the scanner both treat as a probability. With
`dampMult = 1` and full coverage, `confidence = agreement`; with one timeframe missing, it drops to 0.75× agreement
regardless of how good the evidence is. It is a *quality of data* score masquerading as a *quality of thesis* score.

**E5 · Weights are literals in 13 places, so "the weight of an HTF sweep" is not discoverable.** `thresholds.js`
(carried over from `feature/entry-model-v2`) began this consolidation for the autonomous models; `engine.js` has no
equivalent. This is the highest-value refactor in the folder for a non-expert reader: one exported `WEIGHTS` table
turns 13 magic numbers into a parameter set that can be versioned, calibrated and diffed.

**E6 · `dirSum ≥ ±25` gates reversal anatomy, but the arithmetic that produces `dirSum` is local.** A ±25 point band on
a sum of driver weights is a *count* in disguise: it means "roughly two medium drivers". Expressing a structural
precondition as a weight sum makes it silently depend on the weight table — change a weight, change the gate.

## Variants

- **V1 · `WEIGHTS` table** (E5) — mechanical, no behaviour change, unlocks everything else.
- **V2 · Symmetric, continuous exhaustion dampener** instead of two 0.78 branches (E3).
- **V3 · `confidence` split into `dataQuality` and `thesisAgreement`**, reported separately (E4).
- **V4 · Remove the double coverage penalty** (E2).
- **V5 · Emit the driver list with per-driver contribution** so the number is auditable in the UI and in the replay.

## Upgrade queue

1. `WEIGHTS` + `DAMPS` tables (V1).
2. Continuous dampener (V2).
3. Split confidence (V3).
4. Remove double coverage penalty (V4).
