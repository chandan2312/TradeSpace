# M10 · `lib/bias/retracement.js` — pullback quality

444 lines · imports `../patterns/core.js`, `adaptive.js` · imported by `engine.js`, `playbook.js`, `brain.js`.

## Abstract

This module decides whether a pullback is *institutional* (shallow, fast, into a defended level, origin intact) or
*structural failure* (deep, slow, origin breached). It is the engine's best example of a multi-factor quality score:
depth, velocity, liquidity engineering and origin integrity are each measured and then combined with named reasons.
It is also where the engine's price geometry is richest — and where the OTE constants live.

## Contract

```
analyzeRetracement(bars, structure, {atr, regime, ...}) ->
  { depthPct, velocityRatio, quality, grade, isOte, oteZone,
    breached, reasons[], confluenceReasons[], dir, legHigh, legLow }
```

## Internals

Depth is bucketed, not graded, and each bucket appends a human-readable reason:

```js
depth <= 0.382  -> "Shallow institutional pullback"
depth <= 0.618  -> "Textbook 50-62% equilibrium retrace"
depth <= 0.786  -> "Deep OTE retrace (aggressive)"
depth >  0.786  -> "Origin breached (%): structural failure"
```

(`../../../../../lib/bias/retracement.js:112-136`, breach warning at 245).

Velocity is the *ratio of pullback bar ranges to impulse bar ranges*, gated at 0.75: a pullback whose average bar is
more than 75 % of the impulse's average bar is not a pullback, it is a reversal in progress. This is the single most
economically sound threshold in the module and it is the one that most replays should validate first.

OTE membership is `0.618 ≤ depth ≤ 0.786` (`../../../../../lib/bias/retracement.js:178-181`) — a 17 %-wide band. The band is narrow enough
that the boolean `isOte` is a fair summary; it is also narrow enough that a 0.617 retrace scores zero credit for
being "almost OTE", which is the strictness problem again ([C04](../crosscut/c04-overstrict-identifiers.md)).

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.382 / 0.618 / 0.786` | depth buckets | 112-136 | static fibs; no regime input |
| `0.75` | velocity ratio ceiling | 230 | sound; ATR-relative so regime-stable |
| `[0.618, 0.786]` | OTE band | 178-181 | correct definition, binary use |
| `depth > 0.786` | "origin breached" | 245 | conflates deep retrace with failure |

## Findings

**P1 · "Origin breached" fires at 0.786, which is not the origin.** The origin is 1.000. A 0.80 retrace is a deep
pullback; it is not a breach. The label is doing double duty as a severity word and as a structural state, and it
feeds `confluenceReasons` that the brain may quote verbatim. Fixing the threshold is a one-line change; fixing the
naming is a one-word change.

**P2 · Velocity is computed but not used in the score's dominant path.** `velocityRatio` appears in `reasons` and in
`quality`, but `engine.js` consumes `grade`/`quality` — not velocity — so a slow 0.5 retrace and a fast 0.5 retrace
can reach the driver with the same weight. Velocity is the most *predictive* of the four factors (a fast pullback is
the institutional signature) and it is the one least visible to the score.

**P3 · Depth buckets are absolute, not ATR-relative.** The module's ATR margins *are* regime-scaled — every
`mult × atr` goes through `ag()` (`../../../../../lib/bias/retracement.js:52`) — but the fib levels themselves (0.382/0.618/0.786) are fractions
of a leg and are therefore immune to the regime. That is defensible (fibs are ratios) but it means the module can demand
a 0.618 retrace of a leg that was itself only 3 ATR in an expanded regime, without any allowance for the fact that
shallow retraces of small legs are common.

**P4 · No impulse-quality precondition.** A retracement is only meaningful if the *impulse* was meaningful. The
module does not check whether the leg it is retracing was displaced or grinding; a 0.5 retrace of a 4-bar drift scores
the same "Textbook 50-62%" as a 0.5 retrace of a 3-ATR displacement.

## Variants

- **V1 · Continuous depth credit** — `gauss(depth; 0.65, 0.15)` instead of three buckets, so depth contributes a
  gradient rather than a step.
- **V2 · Velocity as a first-class multiplier** exposed on the output and consumed by `engine.js`.
- **V3 · Impulse precondition** — require `impulse.atrRatio ≥ 1.0` (reuse `displacementAt`) before grading the pullback.
- **V4 · Rename 0.786 to `DEEP_RETRACE`**, and reserve `ORIGIN_BREACH` for `depth > 0.95`.

## Upgrade queue

1. Rename/split the 0.786 state (P1).
2. Expose `velocityRatio` to the driver assembly and weight by it (P2).
3. Add the impulse precondition (P4).
