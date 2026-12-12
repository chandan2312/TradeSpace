# M14 · `lib/bias/context.js` — risk tape, SMT and currency pairs

411 lines · imports `structure.js`, `data.js`, `../symbols/mapping.js`, `../patterns/core.js` · imported by `engine.js`.

## Abstract

The only module that reads *across* symbols while building a per-symbol thesis. It provides three things: a risk
regime derived from the index/volatility complex (VIX, DXY, yields), an **SMT divergence** test between two
correlated instruments, and a currency-strength panel for FX pairs. It is the module that makes the engine
multi-asset rather than single-chart, and the one with the most fragile inputs.

## Contract

```
riskTape(symbol)            -> { riskOn, score, drivers[] }
smtDivergence(a, b)         -> { divergent, side, strength } | null
currencyStrength(frames)    -> { USD, EUR, GBP, JPY, ... } in ±100
```

SMT compares a swing high on symbol A with the same swing on correlated symbol B: A makes a higher high and B does
not → bearish SMT (one of them is lying, and it is usually the one that extended). The comparison uses
tolerance-scaled deltas (`../../../../../lib/bias/context.js:296-300`):

```js
const aFailedHH = deltaA < -tolA;
const bFailedHH = deltaB < -tolB;
```

## Internals

The SMT data path needs `getFrames` for the partner symbol, which goes through `data.js` and therefore through the
bridge. So a bias computation for EURUSD can trigger a fetch for DXY. That fetch is cached, but it means the bias
engine's latency and its failure modes are partly owned by a *different* symbol's feed. When the partner fetch fails,
the module returns `null` and SMT silently disappears from the score — a fail-open in the evidence layer.

`riskTape` is a table of proxies (index direction, VIX level, yield direction) collapsed to a risk-on/risk-off
score. Its thresholds are static and its symbols are hard-coded.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `tolA / tolB` | ATR-scaled SMT tolerance | 296-300 | good: tolerance, not equality |
| VIX bands | risk-on/off cut points | — | static, not regime-scaled |
| `±100` | currency-strength clamp | — | symmetric, fine |

## Findings

**C1 · SMT requires a partner that may not be in the frame set.** The partner is resolved by a hard-coded map, and a
missing partner degrades to "no SMT" rather than "SMT unknown". The distinction matters: an absent driver reduces the
denominator in `lenses.js` and therefore *raises* the effective weight of what remains. Fail-soft becomes fail-open.

**C2 · Divergence is boolean.** `divergent: true/false` with a `strength` that is not used by `engine.js`. SMT is one
of the few genuinely orthogonal signals in the engine (it knows something the single-chart lenses cannot), and it
enters the score as one driver of weight 9.

**C3 · Currency strength is computed per call and not cached by frame set.** N symbols in a scan recompute the same
panel N times. Measured cost is small but it is the clearest O(N²) in the hot path ([C06](../crosscut/c06-optimizations.md)).

**C4 · Risk tape is a static table in a dynamic engine.** VIX 18 means something different in a 2022 hiking cycle and
a 2024 range. The module has no regime input, which is ironic for the module whose entire job is *regime*.

## Variants

- **V1 · Tri-state SMT** — `{divergent, unknown, absent}` so the score can distinguish "no divergence" from
  "could not check".
- **V2 · SMT as a conditional multiplier** on the relevant continuation drivers rather than an additive driver:
  divergence should *downgrade* a break, and multiplication expresses that better than addition.
- **V3 · Risk tape in z-scores** of its own 60-day distribution rather than absolute levels.
- **V4 · Memoise currency strength per frame set** (one line of caching, no behaviour change).

## Upgrade queue

1. Tri-state SMT (C1/V1).
2. SMT as a multiplier (V2) — needs a replay to justify, but it is the right shape.
3. Memoise `currencyStrength` (C3).
