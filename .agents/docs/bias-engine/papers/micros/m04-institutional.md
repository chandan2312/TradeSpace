# M04 · `lib/bias/institutional.js` — closed-bar evidence primitives

615 lines · imports nothing but `../patterns/core.js` · imported by `ranges.js`, `structure.js` (`displacementAt`),
`zones.js`, `liquidity.js`, `behavior` paths.

## Abstract

This is the engine's evidence library: fractals, displacement, fair-value gaps, order blocks, PD arrays, and
liquidity raids. Everything here is defined on *closed* bars and keyed by bar time, which is the right discipline.
It is also the largest source of hard-coded geometry in the codebase (66 numeric threshold comparisons) and the
place where "confirmed" and "known" are — correctly — different concepts.

## Contract

| Export | What it returns |
|---|---|
| `confirmedFractals(bars, left, right)` | fractals with `i`, `time`, `price`, `side`, `plateauLength` |
| `displacementAt(bars, i, dir, {avg, minBodyRatio, minAtrRatio})` | `{valid, atrRatio, bodyRatio, ...}` |
| `detectFVGs(bars, atr, {minGapSize})` | gaps with fill state |
| `computePDArrays(...)` | premium/discount arrays |
| `raidLiquidityAt` / `detectLiquidityRaids(bars, atr, ...)` | sweep events with penetration depth |
| `strongLevels(bars, avg)` | defended reversal-born highs/lows |
| `sweepWickCandle`, `vReversal` | reversal anatomy candidates |

## Internals and the causality claim

Fractals are causal *as events*: a candidate at `i` is only emitted once `i + right` bars exist. The header says
"indices are local; identities use bar time" (`../../../../../lib/bias/institutional.js:1`), which is exactly what a replay needs.

Two places read ahead of the candidate:

```js
if (i + 1 < bars.length && bars[i + 1][field] === price) {           // line 41, plateau detection
const nextBar = bars[i + 1];                                        // line 80, rejection-wick test
```

Both are inside the confirmation window (`i + right`, `right ≥ 2`), so neither leaks information past the bar at
which the fractal is already known. They are safe *only because* `right ≥ 2`; if a caller ever runs `right = 0`
or `right = 1`, line 41 becomes a genuine one-bar leak. The invariant is undocumented and unasserted.

Displacement is deliberately two-parameter:

```js
minBodyRatio 0.50, minAtrRatio 0.85   // ranges.js defaults
```

`displacementAt` returns `atrRatio` so callers can grade rather than gate; most callers gate. Raid detection
adds `penetration > 1.5 * atr` as a break-out condition (`../../../../../lib/bias/institutional.js:588`), i.e. a sweep that goes further
than 1.5 ATR is reclassified as a real break rather than a raid. That single constant decides whether a stop-hunt
is read as a reversal setup or as continuation, and it is not regime-scaled.

## Thresholds (selection of 66)

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.50` body ratio | displacement minimum | via callers | strict on thin candles |
| `0.85 × ATR` | displacement minimum range | via callers | below this the break is "anemic drift" |
| `0.40` wick/range | rejection-wick fractal | 78 | reasonable for M15+, harsh on H1 |
| `0.70` close location | close-in-extreme test | 191 | binary; a 0.69 close scores 0 |
| `0.10 × ATR` | minimum FVG gap | 463 | very loose; admits micro-imbalances |
| `0.05 × ATR` | raid tolerance | 566 | tight |
| `1.5 × ATR` | penetration that invalidates "raid" | 588 | **decisive, unscaled** |
| `3 or 5` | allowed fractal widths | 18 | throws otherwise — good guard |

## Findings

**I1 · `1.5 × ATR` is a hidden regime switch.** At 1.49 ATR the move is a liquidity raid (reversal evidence); at
1.51 it is a break (continuation evidence). Nothing smooths this, nothing scales it by `volRegime`, and the two
readings point the score in opposite directions. This is the clearest instance of the strictness problem in
[C04](../crosscut/c04-overstrict-identifiers.md).

**I2 · `closeLocationRatio >= 0.70` is a cliff on a continuous quantity.** Wick geometry is the most continuous
evidence the engine has, and it is binarised at 0.70 with no ramp. Replacing it with the ratio itself, or a
smoothstep, costs nothing and removes a discontinuity that the replay can measure.

**I3 · Identities are good, expiry is missing.** Fractals, gaps and blocks carry bar-time identities but no
"still valid" predicate. Validity is re-derived by each consumer (`zones.js` re-fills gaps, `liquidity.js` re-checks
sweeps, `engine.js` ages them). Four consumers, four expiry rules, one object. This is the main duplication tax in
the engine.

**I4 · `plateauLength` is computed but not used by the score.** Equal-high plateaus are strong liquidity evidence;
the field is produced and dropped. Free signal.

## Variants

- **V1 · Evidence objects with a single `isValidAt(t)` method**, so expiry is defined once and every consumer asks
  the same question.
- **V2 · Graded raid depth** — emit `penetration/atr` and let the consumer decide, instead of a 1.5×ATR boolean.
- **V3 · Fractal ensemble** — emit width-3 and width-5 fractals and let `structure.js` vote, removing the
  `adaptiveLegs` width parameter as a decision point.
- **V4 · Regime-scaled geometry** — pass `regime.scale` into `displacementAt` from every call site (only two do).

## Upgrade queue

1. Add `regime`/`scale` to `detectLiquidityRaids` and grade penetration.
2. Replace the `0.70` close-location cliff with a ramp.
3. Add `isValidAt` to FVG/OB/raid objects; delete the three re-derivations.
