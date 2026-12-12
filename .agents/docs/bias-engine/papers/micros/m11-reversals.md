# M11 · `lib/bias/reversals.js` — reversal anatomy

354 lines · imports `../patterns/core.js`, `adaptive.js` · imported by `engine.js`, `lenses.js`, `playbook.js`.

## Abstract

Four candle-level detectors that mark institutional strong highs/lows: the **sweep wick** (a wick that takes a
level and closes back), the **V-reversal** (impulse, deep wick, close back above 70 % of the leg), the
**grind→displacement** sequence (compression body then expansion), and **strong level** detection (a level defended
by a reversal, remembered as an S/R pivot). Together they are the engine's only intrabar evidence, and they are the
lenses with the highest base weight (`reversal: 1.1` in `../../../../../lib/bias/lenses.js:26`).

## Contract

| Detector | Trigger | Output |
|---|---|---|
| `sweepWickCandle` | wick ≥ 0.55 × range, close in the far 35 % | `{ dir, wick, strength }` |
| `vReversal` | close back ≥ 0.70 of the leg, wick ≥ 0.55 | `{ dir, leg, quality }` |
| `grindDisplacement` | 3+ bars with body < 0.65 × ATR, then a bar > 0.75 × ATR | `{ dir, grindBars, dispAtr }` |
| `strongLevels` | reversal-born pivot, then defended | `{ price, side, age, defended }` |

## Internals

All four are ATR-relative and two of them divide by candle range, whose zero case is guarded (`range > 0 &&`).
That guarding is consistently present here and absent in several other modules — a sign this file was reviewed.

The V-reversal's 0.70 "close back" threshold is the same constant as `institutional.js`'s
`closeLocationRatio >= 0.70`, which is either good consistency or duplicated magic depending on whether you
believe the two concepts are the same. They are not: one asks "did this candle close strong", the other asks
"did price recover most of the leg". Sharing the number couples them accidentally.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.55` wick/range | sweep or V candidate | 35, 74, 278-280 | strict on H1+, loose on M1 |
| `0.35` range | close must land in the far 35 % | 35, 74 | reasonable |
| `0.70 × leg` | V-reversal recovery | 165 | binary cliff |
| `0.65 × ATR` mean body | grind compression | 229 | ATR-relative, good |
| `0.95 × ATR` max grind body | no single big bar inside the grind | 229 | good |
| `1.25 × ATR × scale` | displacement bar | 219 | correctly regime-scaled |
| `0.75 × ATR × scale` | 8-bar counter-drift | 230 | **the strictest gate here** |
| `2.0` | displacement ÷ mean-body velocity ratio | 233 | strict |

## Findings

**V1 · Reversal detection is unconditional.** Nothing here asks whether a *pool was swept* before the wick printed.
A 0.55-wick candle in the middle of a range and one that sweeps a 4-touch equal high are emitted as the same event.
`liquidity.js` knows the pool; `reversals.js` does not ask. Joining the two is the highest-value structural change
available in the evidence layer and it needs no new data.

**V2 · The counter-drift gate is a hard AND on three continuous quantities.** A grind→displacement needs
`mean body < 0.65 ATR` **and** `max body < 0.95 ATR` **and** `|drift| ≥ 0.75 ATR × scale` **and**
`dBody / meanBody ≥ 2.0`, all over the same 8 bars, and it only scans the last 8 bars of the frame
(`../../../../../lib/bias/reversals.js:216-233`). Each test is sensible; conjoined, they describe one very specific pattern, and a sequence
that misses by 0.01 ATR on any axis scores exactly zero. This is the strictness problem in its purest form — six
independent cliffs on one pattern.

**V3 · Strong levels inherit the reversal's error.** `strongLevels` marks a price as defended because a reversal was
detected there. If the reversal was a false positive (V1), the level becomes a permanent magnet in `../../../../../lib/bias/engine.js:862`
(`PWH`/`PDL`-style levels) and in `lenses.js` `srFit`. One bad reversal echoes for months.

**V4 · No volume.** An absorption-based reversal (large volume, small range) is a different animal from a wick
reversal. `volume.js` computes absorption and this module never sees it.

## Variants

- **V1v · Sweep-conditioned reversal** — require `pool.swept` (or `raidLiquidity`) within 3 bars; the reversal's
  weight then rises from base to base × 1.5 and the false-positive rate should fall sharply. Testable on the replay.
- **V2v · Sum-of-counter-move** instead of two-bar AND.
- **V3v · Two reversal classes** — `wick` (fast, low weight) and `absorbed` (volume-confirmed, high weight).
- **V4v · Level ageing** — a defended level that fails twice is dead; currently levels persist.

## Upgrade queue

1. Require pool context for reversal credit (V1).
2. Replace the 2-bar AND with a summed counter-move (V2).
3. Feed `volume.js` absorption into the reversal grade (V4).
