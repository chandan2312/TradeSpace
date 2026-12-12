# M09 · `lib/bias/htfLiquidity.js` — higher-timeframe draws on liquidity

519 lines · imports `../patterns/core.js`, `../time.js`, `adaptive.js` · imported by `engine.js`, `brain.js`.

## Abstract

Where `liquidity.js` finds pools on the trading frame, this module finds the *destination*: which daily and weekly
level price is being drawn toward. It clusters swing extremes into level objects with a life-cycle
(`UNTOUCHED → SWEPT → BROKEN`) and returns a single `drawOnLiquidity` target that `engine.js` turns into a
directional driver of weight 14 — the second-largest driver class in the score.

## Contract

`analyzeHTFLiquidity(frames, options)` →

```
{ drawOnLiquidity: { name, price, state, dist, side } | null,
  levels: [{ name, price, state: "UNTOUCHED"|"SWEPT"|"BROKEN", sweeps[] }],
  uniqueSweeps, bias, conv }
```

## Internals

Clustering is the load-bearing operation: adjacent extremes are merged when they are at least **3 bars** apart and
form a cluster of **≥ 2** touches (`../../../../../lib/bias/htfLiquidity.js:123-139` for highs, `174-189` for lows). Three bars is a narrow
window for a *daily* level: two equal highs 10 days apart are one liquidity pool in any institutional reading, and
this module treats them as two.

The life-cycle is decided per level by a post-sweep window:

```js
const swept = !blown && postBars.some(b => b.high > eqPrice && b.close <= eqPrice);
state = blown ? "BROKEN" : swept ? "SWEPT" : "UNTOUCHED";        // ../../../../../lib/bias/htfLiquidity.js:148-159
```

"Traded through the level intrabar but closed back below it" is exactly the sweep definition, and it is applied
identically to both sides (`197-208`). This is the cleanest state machine in the engine: three states, one
transition rule each, no thresholds beyond the level price itself.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `≥ 3 bars` | minimum spacing inside a cluster | 123, 174 | too narrow for D1/W1 |
| `≥ 2` touches | minimum cluster size | 139, 189 | correct |
| level price | cluster mean/representative | — | depends on cluster quality |
| `dist` | distance in ATR to the draw | — | the value `engine.js` weights |

## Findings

**T1 · Three-bar spacing makes the daily level map noisier than it should be.** On D1, three bars is three days.
Two equal highs three weeks apart — the classic double top — are not clustered here, so the level that price is
actually drawn to is split into two weaker levels. Loosening to 5–8 bars for D1 and 3 for H1 would reduce the level
count and raise the quality of each. `../../../../../lib/bias/engine.js:118-166` then weights up to 3 levels at weight 14 each, so level
fragmentation is score inflation.

**T2 · `dist` is not normalised by the frame.** A level 8 H1-ATR away and a level 8 D1-ATR away are very different
statements, and `engine.js`'s proximity gate (`distLow <= 4.5 * avg`) compares them in the *D1* ATR of the frame
being evaluated. This is dimensionally fine but economically it means the H4 driver set and the D1 driver set use
different denominators for the same number.

**T3 · Only one draw is returned.** `drawOnLiquidity` is a single object, so when two levels sit 0.3 ATR apart, one
wins arbitrarily (first in the sort) and the other vanishes. Two nearby draws are stronger evidence than one; the
data structure cannot express it.

**T4 · `BROKEN` and `SWEPT` are both terminal, and nothing un-breaks.** A level that is broken and later reclaimed
stays `BROKEN` forever, so reclaimed levels are permanently invisible — even though "break and reclaim" is one of the
strongest continuation signatures in this method family.

## Variants

- **V1 · Frame-scaled cluster spacing** (D1 8 bars, H4 5, H1 3).
- **V2 · Return top-2 draws** with combined strength instead of one winner.
- **V3 · Add a `RECLAIMED` state** and let it feed a high-weight continuation driver.
- **V4 · Distance in frame ATR always** — make `dist` carry its denominator (`distAtr`, `distTf`).

## Upgrade queue

1. Frame-scaled cluster spacing (T1) — cheap, measurable.
2. Top-2 draws (V2).
3. `RECLAIMED` state (V3).
