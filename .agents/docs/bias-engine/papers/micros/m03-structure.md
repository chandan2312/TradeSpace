# M03 · `lib/bias/structure.js` — swing sequence and the BOS/MSS event stream

201 lines · imports `../patterns/core.js` (`findPivots`, `avgRange`), `ranges.js`, `institutional.js` · imported by
`engine.js`, `context.js`, `group.js`, `volume.js`, `playbook.js`.

## Abstract

The structure module answers one question per timeframe: *is the swing sequence continuing, and if not, when did
it shift?* It emits an event stream (`BOS` / `MSS`) that `engine.js` converts into the largest single driver class
in the score. Its causality design is the strongest in the engine; its weighting design is the weakest.

## Contract

`analyzeStructure(bars, avg = null, {left, right, tf})` returns:

```
{ dir, seq, strength, lastEvent, lastDisplacedEvent, events[], ranging, range,
  regime, er, quality, trendAge, legs }
```

Pivot widths come from `adaptiveLegs(regime, tf)` — D1/W1 and compressed regimes use `left=right=2`, everything
else 3/3 (`../../../../../lib/bias/structure.js:43`). Fewer bars on the higher timeframe is a deliberate lag
trade-off: two legs on D1 confirm a pivot 2 days after the extreme instead of 3.

## Internals

The walk is causal by construction:

```js
while (hIdx < highs.length && highs[hIdx].i + rw <= i) { lastH = highs[hIdx]; seenH.push(lastH); hIdx++; }
```

A pivot becomes *known* only at `pivot.i + rw`, and every break is evaluated against the last known pivot
(`../../../../../lib/bias/structure.js:117-120`). Each event carries `pivotConfirmedAt: pivot.i + rw` and a `displacement` object, so
downstream code can reconstruct exactly what was knowable when the break printed. This is the pattern the rest
of the engine should copy (compare [M05](m05-ranges.md), which does not).

Direction assignment for a break uses a three-step ladder:

1. established trend (`dir !== 0`) → opposite break is `MSS`, same break is `BOS`;
2. else `swingBias()` — HH+HL vs LH+LL on the last two confirmed highs and lows;
3. else `legBias(i)` — look back 20 bars and ask which extreme came last; if the high came last, the leg into the
   break was up, so a downward break is a shift.

Step 3 is the correct classical CHoCH read and it is the reason `structure.js` rarely mislabels a break. Its cost
is a hard 20-bar horizon: on a slow grind the "last extreme" can be 19 bars stale and the label is then noise.

Displacement evidence is graded, not binary:

```js
displacementScore: clamp((disp.atrRatio - 0.8) / 1.2, 0, 1)
```

with the gate at `minAtrRatio: 1.0 * regime.scale` (`../../../../../lib/bias/structure.js:98`). So the *gate* is 1.0×ATR (0.85 in a
compression) and the *score* saturates at 2.0×ATR. That is a sane two-parameter design — but note that the score
is computed and then never used by `engine.js`, which re-derives its own quality multiplier from `ev.quality`.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `2 / 3` legs | pivot width by regime and TF | 29-34 | defensible |
| `1.0 × regime.scale` ATR | displacement gate | 98 | strict; in expansion it becomes 1.15×ATR |
| `0.8 → 2.0` ATR | displacement score ramp | ~103 | the useful part of the signal, only partly consumed |
| `20` bars | `legBias` horizon | ~86 | a cliff; slow grinds mislabel past 19 bars |
| `10` bars | minimum frame length before `empty` | 41 | fine |

## Findings

**S1 · `quality` is a single scalar carrying three different pieces of evidence.** `eventQuality(disp)` folds body
ratio, ATR ratio and (per the comment) displacement persistence into one 0..1 number. `../../../../../lib/bias/engine.js:91` multiplies the
whole MSS driver by `0.85 + 0.3 × quality`, i.e. a 15 % swing on the largest driver in the score, driven by an
opaque function. If quality is wrong, the strongest driver is silently wrong by 15 %.

**S2 · The module re-exports `ranges.js`.** `structure.js` imports `computeDealingRange`, `analyzeAllDealingRanges`
from `ranges.js` and re-exports them; `ranges.js` imports `displacementAt` from `institutional.js`. The apparent
dependency `structure → ranges → institutional` is actually a cycle at the file level, since `ranges.js` also calls
`analyzeStructure` indirectly via `engine.js`. It works today because the calls are lazy inside functions, but it
makes the "one direction of data flow" claim in `../01-system-map.md` untrue at module granularity.

**S3 · No regime label on the emitted event.** Each event carries `displaced`, `quality` and `age`, but not the
regime under which it printed. So when `engine.js` later weights it, it cannot correct for the fact that an MSS in
`expanded` conditions means something different from an MSS in `compressed`. Adding `regime` to the event object is
a two-line change that unlocks [C02](../crosscut/c02-regime-and-adaptivity.md).

## Variants

- **V1 · Majority-vote structure.** Instead of a single break, require two consecutive closes beyond the pivot
  (or a close + a displacement bar) before emitting `MSS`. Costs 1–2 bars of freshness, buys a large reduction in
  false shifts; testable offline with the existing replay harness.
- **V2 · Zigzag-at-fixed-ATR.** Replace pivot-based swings with a 0.5/1.0/1.5-ATR zigzag family and vote across
  the three, which removes the `left/right` parameter cliff entirely.
- **V3 · Sequence score instead of `dir`.** Emit `{-1..1}` from the *ratio* of confirming swings rather than a sign,
  so a 3-of-4 sequence and a 2-of-2 sequence stop scoring identically.
- **V4 · Drop `legBias` fallback to 40 bars, or decay it by staleness** rather than treating a 19-bar-old extreme
  as current evidence.

## Upgrade queue

1. Add `regime` and `atrRatio` to every event — enables regime-conditional weighting downstream.
2. Replace `0.85 + 0.3 × quality` with a monotone function of `atrRatio` directly (`../../../../../lib/bias/engine.js:91`), removing the
   opaque `eventQuality` from the hot path.
3. Remove the `ranges` re-export and fix the file-level cycle.
