# M08 · `lib/bias/htfFvg.js` — 4H imbalance stacks

535 lines · imports `../patterns/core.js`, `adaptive.js` · imported by `engine.js`, `brain.js`.

## Abstract

The higher-timeframe FVG module is the engine's order-flow memory: the 4H gaps price leaves behind that remain
unfilled. Its distinguishing idea is **stacking** — consecutive same-direction imbalances in a price band are
counted as one structural imbalance rather than N independent ones. That is the correct formulation and it is why
the 4H FVG driver is the most defensible of the continuation drivers.

## Contract

```
analyzeHtfFvg(bars, atr, {regime, ...}) ->
  { stacks: [{ side, top, bottom, count, mid, filled, age }],
    nearest: {...}, inversion: {...}, bias, conv }
```

## Internals

The gate that decides whether a candle *cleared* an imbalance rather than merely wicking into it:

```js
close beyond the far edge by >= 0.30 * atr        // ../../../../../lib/bias/htfFvg.js:167
```

A 0.30 ATR close-through tolerance is generous by intraday standards. On a 4H chart that is a large commitment,
which is the right intuition — but it is also the reason an inverted FVG (a gap that flips polarity) is a rare,
high-conviction event rather than a frequent one.

Stacking uses a band tolerance (`../../../../../lib/bias/htfFvg.js:216`) to decide when two gaps belong to the same stack. The exact
tolerance is the only thing standing between "one stack of 3" and "three stacks of 1", which changes the
`conv` handed to the brain by an order of magnitude.

## Thresholds (selection of 19)

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.30 × ATR` | close-through for inversion | 167 | generous, deliberate |
| band tolerance | same-stack test | 216 | **decisive, small** |
| `filled` | boolean | — | no partial-fill credit |

## Findings

**H1 · Stack count is a step function with no smoothing.** `count` is integer; `conv` jumps between 1-stack and
3-stack scoring. Two gaps 0.01 ATR apart across the band tolerance go to different stacks and different scores.
This is the clearest "over-strict identifier" in the HTF layer ([C04](../crosscut/c04-overstrict-identifiers.md)).

**H2 · Inversion is the best signal and gets binary treatment.** An 4H FVG that flips polarity is strong evidence
the prior leg is dead. It is emitted as a field and consumed as one drive of weight 6-8 in `engine.js`, the same
order as a routine FVG. If any single driver deserves a nonlinear weight, it is this one.

**H3 · No age decay on stacks.** A 4H gap from 60 bars ago is treated like one from 3 bars ago. On 4H, 60 bars is
ten trading days — long enough that the order flow behind it has certainly been consumed.

## Variants

- **V1 · Count-weighted stack score** — `sqrt(count) × size/ATR × exp(−age/20)` instead of `count` thresholds.
- **V2 · Inversion as a separate high-weight driver** with its own age decay and its own threshold (this alone can
  be tested on the replay slice without touching anything else).
- **V3 · Filled-fraction credit** — price entering a gap and leaving without closing through it should reduce, not
  zero, the gap's weight.

## Upgrade queue

1. Grade `count` (V1) and add age decay.
2. Promote inversion to its own driver with weight ≥ 2× a normal FVG.
