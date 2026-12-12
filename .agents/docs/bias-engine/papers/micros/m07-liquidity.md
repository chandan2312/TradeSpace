# M07 · `lib/bias/liquidity.js` — pools, sweeps and the QML

655 lines · imports `../patterns/core.js`, `../time.js`, `adaptive.js` · imported by `engine.js`, `lenses.js` (context).

## Abstract

Liquidity is the engine's causal story: price moves *toward* resting orders and *through* them. This module
enumerates the pools (equal highs/lows, session extremes, weekly extremes), detects the sweeps that consume them,
and — through the QML — scores whether a swept pool is now defended or abandoned. It is the most economically
motivated module in the folder and the one with the most parameters.

## Contract

| Export | Returns |
|---|---|
| `liquidityMap(bars, atr, {tf, ...})` | pools with `side`, `price`, `age`, `swept`, `strength` |
| `detectSweep(bars, atr, pool)` | sweep event with `penetration`, `bars`, `killzone` |
| `detectQML(bars, atr, {setup})` | "quasi-market-structure-low" defence score |
| `sessionOf` (re-export) | session tag per bar |

## Internals

The sweep coincidence test is the sharpest geometry in the engine and it is the one thing every replay confirms
is *rare*:

```js
Math.abs(a.price - b.price) <= 0.15 * atr && Math.abs(a.i - b.i) <= 2
```

(`../../../../../lib/bias/liquidity.js:249`) — two highs within 0.15 ATR and two bars of each other are one pool, not two. Tightening this is
the cheapest way to raise pool quality; loosening it is the cheapest way to raise trade count. It is currently
tight, and the 2,637-trade replay shows the engine still produces plenty of trades, so the constraint is not what
is binding.

Sweeps carry `killzone` from `sessionOf(sBar.time)` (`../../../../../lib/bias/liquidity.js:249-260` area), so the *time of day* of the sweep
is available to the score. This is the only module that supplies a time-of-day attribute, and it is the natural
anchor for a session-conditional weight (see [C02](../crosscut/c02-regime-and-adaptivity.md)).

## Thresholds (selection of 53)

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.15 × ATR`, `2 bars` | pool coincidence | 249 | tight, good |
| `swept` | price traded through the pool | — | boolean |
| session boundaries | from `../time.js` | — | global, not injectable |
| `strength` | pool age × touches | — | unvalidated weighting |

## Findings

**L1 · Sweep direction is inverted relative to pool side, and the code comments it correctly.** A sweep of a
buy-side pool (`side = 1`) implies a bearish push, so `dir = -s.side` (`../../../../../lib/bias/engine.js:330`). The invariant is stated in
one comment in `engine.js` and nowhere in `liquidity.js`. Every consumer must re-derive it. One wrong sign here
inverts a driver silently — this is a class of bug that a type or a named constant (`dirFromSweptSide`) would make
impossible.

**L2 · `strength` has no consumer that validates it.** Pools carry a strength score built from age and touch count;
`engine.js` uses `w` from the sweep driver and a `decay(age, 0, 24)` instead. So the field is produced, stored, and
ignored — dead signal that looks alive.

**L3 · Session logic is imported, not injected.** Every session-conditional threshold reads `sessionOf` from
`../time.js`, which reads the process clock for "current" session. In replay the *bar's* session is used (correct),
but `getEetTime`/`sessionOf` defaults anywhere in the chain will silently use wall time. This is the single most
common source of live-vs-replay divergence in this class of engine.

**L4 · Killzone is computed per sweep but not used for weighting.** Same pattern as L2: a useful attribute exists,
the score ignores it. A sweep at the London open and a sweep at 02:00 are scored identically.

## Variants

- **V1 · Session-conditional sweep weight** — multiply the sweep driver by a per-session multiplier fitted on the
  replay (London 1.0, NY 1.1, Asia 0.7 as a starting hypothesis, then measured).
- **V2 · Pool freshness ladder** — a pool swept 3 times is exhausted, not attractive. Encode `touches` and decay.
- **V3 · Penetration-normalised sweep** — `penetration / atr` as a continuous grade, replacing the boolean sweep with
  a "how deep did it go and did it reclaim" pair.
- **V4 · Pool clustering** — merge pools within 0.5 ATR into one "liquidity band" with total strength, reducing the
  driver count without losing information.

## Upgrade queue

1. Replace the magic 1.5/0.15/2 geometry with named constants exported from one place.
2. Use `killzone` for weighting (L4).
3. Delete `strength` or consume it.
