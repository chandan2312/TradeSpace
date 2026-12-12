# M02 · `lib/bias/adaptive.js` — the control kernel

151 lines · imports nothing · imported by `structure.js`, `ranges.js`, `zones.js`, `liquidity.js`, `volume.js`,
`reversals.js`, `retracement.js`, `playbook.js`, `engine.js`.

## Abstract

This is the module the whole "adaptive" claim rests on. It defines four primitives — causal ATR, a volatility
regime, an efficiency ratio, and an exponential decay — and every other detector expresses its thresholds
relative to them. It is well designed and under-used: only the four primitives above are consumed, and only
`volRegime` carries a regime *label* any detector can branch on.

## Contract

| Export | Returns | Note |
|---|---|---|
| `trueRangeAt(bars, i)` | TR for bar `i` using previous close | pure |
| `computeCausalAtr(bars, count=14)` | mean TR over the last `count` bars | `bars.length−1` capped, so the newest bar's TR is included once |
| `volRegime(bars, atr, opts)` | `{state, ratio, percentile, scale, atr}` | `state ∈ compressed \| normal \| expanded` |
| `efficiencyRatio(bars, n=20)` | `net move / path length`, 0..1 | the Kaufman ER |
| `adaptiveLegs(regime, tf)` | `{left, right}` pivot widths | D1/W1 and compressed → 2/2, else 3/3 |
| `signalDecay(age, halfLife=8)` | `0.5^(age/halfLife)` | the only decay shape in the engine |
| `clamp`, `conviction(parts)` | helper, weighted mean | `conviction` is a *generic* weighted mean, not the brain's conviction |

## Internals

Regime classification is a ratio of two statistics, not a volatility level: the mean true range of the last
three bars over the median true range of the last 60 (`../../../../../lib/bias/adaptive.js:61-90`).

```
ratio = clamp(recent3 / median60, 0.2, 5)
state = ratio <= 0.78 ? "compressed" : ratio >= 1.30 ? "expanded" : "normal"
scale = compressed ? 0.85 : expanded ? 1.15 : 1
```

Three design decisions worth naming:

- **Median, not mean.** One 40-ATR news candle cannot flip the regime; this is the correct robust estimator.
- **3-bar window.** Regime changes within three bars of the shock. Fast enough to matter, slow enough not to
  whipsaw — but it also means the label is *coincident* with the very displacement that detectors then gate on.
  A 3-bar compression reading is not the same information as a 60-bar one.
- **`scale` is the only tilt exported.** `compressed` shrinks ATR-relative tolerances to 0.85×, `expanded` grows
  them to 1.15×. This is applied consistently in `zones.js`, `liquidity.js` and `reversals.js`; it is *not* applied
  in `engine.js`'s own gates (see [M19](m19-engine.md)).

`efficiencyRatio` (line 108) is the trend-quality scalar that `lenses.js` uses to weight structure vs. S/R, and
`signalDecay` is the only ageing function — so a signal's age handling is globally consistent, which is more
than can be said for its strength handling.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.78 / 1.30` | compressed / expanded ratio bounds | 88 | arbitrary but defensible; unvalidated against outcomes |
| `0.85 / 1.15` | regime scale applied to ATR tolerances | 89 | ±15% is too small to change a decision at the margin |
| `60` bars, min `10` | regime lookback / minimum sample | 62-63 | reasonable |
| `3` bars | "recent" volatility window | 82 | the coincident-label problem |
| `14` | ATR count | 27 | standard |
| `20` | ER span | 108 | standard |
| `8` | decay half-life in bars | 133 | applied to signals aged up to 40 bars, where it is ≈0.03 — effectively a cliff at ~24 bars |

## Findings

**A1 · The regime reaches exactly two places downstream.** Counted across the 22 modules, `volRegime` state
influences (a) ATR tolerance scaling in 19 comparisons across five modules — `zones.js` (2), `reversals.js` (14),
`liquidity.js` (1), `structure.js` (1), `retracement.js` (1) — i.e. whether a pattern is *detected*; `ranges.js` computes
the label (`../../../../../lib/bias/ranges.js:317`) and then ignores it. And (b) one multiplicative tilt of ±5–8 % on the `fvg` and `ob` lenses
through `../../../../../lib/bias/lenses.js:62` (`expanded → 0.92`, `compressed → 1.05`), which applies only to those two of the eight lenses.
It never sets a lens base weight, never shifts the reversal↔continuation balance (that is the separate
`hasActiveReversal` override at `../../../../../lib/bias/lenses.js:118-125`), and never touches a driver's `w` in `engine.js`. So the
score's weights are effectively regime-blind while its detections are regime-tuned — the largest structural gap
behind a flat conviction→outcome relationship.

**A1b · The regime that *is* wired in comes from the noisiest frame.** `../../../../../lib/bias/engine.js:671` resolves
`structures.M15?.regime?.state ?? structures.H1?.regime?.state ?? "normal"`. Because of the 3-bar window above,
an M15 label is a 45-minute statement; using it as the regime context for an H4-scale thesis tilt inverts the
usual multi-timeframe hierarchy.

**A2 · `signalDecay` is a half-life, but the engine uses linear decay elsewhere.** `../../../../../lib/bias/engine.js:43` defines its own
`decay(age, full, zero)` (linear, plateau then ramp). Two decay shapes coexist: exponential in `adaptive.js`,
linear in `engine.js`. The same signal aged 10 bars is scored differently depending on which path it enters.

**A3 · `conviction(parts)` is dead weight with a name collision.** It computes a weighted mean over `[value, weight]`
pairs and is exported, but the trade-facing `conviction` is computed in `brain.js`. Two different quantities share
one name; any reader or future maintainer will conflate them. Rename to `weightedMean` or delete.

## Variants

- **V1 · Regime as a first-class input to weights.** Feed `{state, ratio}` into `lensFitness` and into the driver
  assembly, so that in `expanded` the continuation lenses get more authority and in `compressed` the level/mean-reversion
  lenses do. This is the minimum change that makes "adaptive" mean something. Design in [c02](../crosscut/c02-regime-and-adaptivity.md).
- **V2 · Volatility-of-volatility regime.** Replace the 3-bar/median ratio with a two-state HMM or a rolling
  quantile-of-quantiles, which is far less prone to coincident labelling at the cost of lag.
- **V3 · Per-regime threshold table.** Instead of `× 0.85/1.15`, give each regime its own parameter block
  (calibrated once, then frozen). See [c04](../crosscut/c04-overstrict-identifiers.md).
- **V4 · Unify decay.** One decay function with a configurable shape, used by every ageing path.

## Upgrade queue

1. Delete or rename `conviction()` — naming safety.
2. Route `../../../../../lib/bias/engine.js:43` `decay()` through `signalDecay` (or make both configurable) — consistency.
3. Export the regime object from `computeSymbolBias` and pass it to `lensFitness` — first real adaptivity win.
