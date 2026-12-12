# M12 · `lib/bias/buildup.js` — trendline liquidity and compression

327 lines · imports `../patterns/core.js`, `../patterns/core.js` `detectGaps` · imported by `engine.js`, `playbook.js`.

## Abstract

Trendline liquidity is the diagonal twin of `htfLiquidity`'s horizontal levels: a pair of confirmed pivots defines a
line, price presses against it, and the stop cluster behind it is the target. The module also measures genuine
volatility compression (candle range vs. baseline ATR) and distinguishes continuation gaps from opposing gaps —
the most sophisticated idea in the engine's pattern layer.

## Contract

```
detectTrendlineLiquidity(bars, avg, lookback = 120) ->
  { setup, startP, endP, projectedPrice, compressionRatio, isTight,
    opposingGap, grade, note }
```

## Internals

Three tolerances carry the whole module, and all three are relative to `effectiveAvg` (a local average that can be
overridden by the caller's `avg`):

```js
const tol = 0.5 * effectiveAvg;          // line 97  — line-fitting tolerance
const pierceTol = 0.12 * effectiveAvg;   // line 98  — what counts as a touch
const slopeThreshold = 0.015 * effectiveAvg;  // line 165 — minimum usable slope
```

`0.015 × avg` per bar means a line must climb at least 1.5 % of one ATR per bar to count. Over a 120-bar lookback
that is a meaningful trend filter and a sensible floor; it is also the reason very slow diagonal liquidity is
invisible to the engine.

Compression is measured honestly — actual candle ranges across the span against baseline ATR:

```
compressionRatio = f(candle ranges, baselineAtr)   // line 172
isTight = compressionRatio < 0.85                  // line 173
```

and graded with words (`"Massive multi-phase compression"`, line 183) that the brain can quote. The `0.85` cut is
the same numerical idea as `adaptive.js`'s `0.78` compressed regime — two different definition of "compressed" in one
engine.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.50 × avg` | line-fit tolerance | 97 | generous; admits sloppy lines |
| `0.12 × avg` | pierce tolerance (a "touch") | 98 | tight |
| `0.015 × avg` | minimum slope | 165 | sensible |
| `< 0.85` | "tight" compression | 173 | **conflicts with `volRegime` 0.78** |
| opposing-gap veto | gaps against the direction kill compression | 121 | excellent idea |

## Findings

**B1 · Two definitions of compression.** `adaptive.js` says compressed at ratio ≤ 0.78 on 3-bar vs 60-bar TR;
this module says tight at candle-range ratio < 0.85. A chart can be `normal` to the kernel and `isTight` to this
detector simultaneously. Any downstream rule that asks "are we compressed?" gets two answers depending on who it asks.

**B2 · The opposing-gap veto is the best idea in the file and it is local.** Continuation gaps are ignored,
opposing gaps break the compression read (`line 121`). This is a genuine microstructure distinction that almost
nothing else in the engine makes. It should be promoted to an evidence field consumed by `engine.js`, not buried in
a boolean that only this module reads.

**B3 · `grade` is a word, and `engine.js` needs a number.** The module returns grade strings and a `setup` label;
`engine.js` maps them into a driver with a fixed weight. So "Massive multi-phase compression" and "tight
compression" can both end up weight `w: 9` unless the mapping is explicit — meaning the module's most informative
output is flattened at the boundary.

**B4 · `lookback = 120` is a hard horizon with no partial credit.** A line whose oldest pivot is at bar −121 does
not exist. Lines are structural and often older than 120 bars, so this is a systematic cut.

## Variants

- **V1 · Unify compression definitions** — one `compressionRatio` exported from `adaptive.js`, consumed here and by
  `volRegime`.
- **V2 · Frame-scaled lookback** (or unbounded with an age decay instead of a cliff).
- **V3 · Promote `opposingGap` to a scored evidence field.**
- **V4 · Numeric grade** alongside the word, so the boundary does not flatten it.

## Upgrade queue

1. Unify the compression definition (B1) — removes a real inconsistency.
2. Expose `opposingGap` and `compressionRatio` as score inputs (B2, B3).
3. Age-decay instead of the 120-bar cliff (B4).
