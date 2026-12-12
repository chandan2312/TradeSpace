# M06 · `lib/bias/zones.js` — order blocks and imbalance zones

412 lines · imports `../patterns/core.js`, `adaptive.js` · imported by `engine.js`, `lenses.js` (via context), `playbook.js`.

## Abstract

Zones are the engine's "where" layer: unmitigated order blocks and fair-value gaps that price can be expected to
react to. The module is well parameterised relative to its neighbours — every distance is in ATR or `avg` units and
every gate is regime-scaled — which makes it the best template in the folder for how the other 21 should handle
thresholds. Its weakness is the opposite: it produces *many* zones and no ranking, leaving `engine.js` to pick.

## Contract

```
detectOrderBlocks(bars, atr, {regime, ...})  -> [{ side, top, bottom, i, time, fresh, mitigated, quality }]
detectFVGZones(bars, atr)                    -> [{ side, top, bottom, i, time, filled, size }]
obQuality(ob, {bars, atr})                   -> 0..1
```

## Internals

The FVG gate is the only ATR *minimum* in the engine that is applied identically in two places:

```js
const minGap = (regime?.scale ?? 1) * 0.20 * atr;   // ../../../../../lib/bias/zones.js:104
const effMin = (regime?.scale ?? 1) * 0.20 * atr;   // ../../../../../lib/bias/zones.js:292
```

Regime scaling is applied, the constant is small (0.20 ATR), and the same value is used for 4H-style and
intraday-style detection. That last part is the finding (Z2).

`obQuality` (line 270) grades an order block by body size, volume at origin, and freshness. Freshness is a boolean
in the output but a continuous input to quality, so downstream code can see "fresh" while quality says 0.35 —
two slightly different stories about the same object.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.20 × ATR × scale` | minimum FVG gap | 104, 292 | loose; admits micro-gaps that clutter the driver set |
| `A` / `B` grade | legacy OB grade (has FVG or not) | 195 | replaced by `qualityScore`, still emitted |
| `qualityScore` | body + penetration + taps + FVG | 196 | the only multi-factor grade for a zone |
| `quality` ramp | same inputs, function at 268 | 268-282 | no age term |

## Findings

**Z1 · Zones are never expired, only marked.** A block from 400 bars ago carries the same weight as one from 4
bars ago; `engine.js` adds a `decay` for some drivers but not uniformly, and `obQuality` has no age term. On the
replay, 17 months of gold produces hundreds of unmitigated blocks, many of them from months earlier.

**Z2 · One gap constant for all timeframes.** `0.20 × ATR` on M15 is a very different market statement than on D1,
because ATR already scales with timeframe — so the constant is *dimensionally* correct but *economically* wrong:
a 4H imbalance that price respects is usually much larger, and an M15 imbalance that matters is usually smaller.
Two constants (0.20 intraday, 0.35 HTF) would be the minimum fix.

**Z3 · The only zone that gets a ramp is the OB.** FVG confirmation is binary (gap exists / doesn't), OB is graded
0..1. Mixed granularity inside one concept layer means the score can express "this block is 70 % convincing" but
never "this gap is 70 % convincing".

**Z4 · Distance-to-zone is computed in `lenses.js`, not here.** `obDist` is assembled in the engine's lens context
(`../../../../../lib/bias/engine.js:664-672`) from these objects, so the "how close is price to a block" logic lives two files away from
the geometry it needs. Cosmetic, but it means the OB distance used for *fitness* and the OB distance used for
*drivers* can drift apart.

## Variants

- **V1 · Ranked zones.** Return zones sorted by `quality / (1 + age/20)`, and have `engine.js` consume only the top
  one per side. This is the single cheapest change that reduces score noise.
- **V2 · Two-scale gap minimum** (intraday 0.20, HTF 0.35 ATR).
- **V3 · Continuous gap grade** — `min(1, size / (0.6 × ATR))` so a big imbalance outranks a minimum one.
- **V4 · Mitigation decay** — weight by `fraction unfilled` rather than a `filled` boolean, which is how price
  actually consumes a gap (partially, from the edge).

## Upgrade queue

1. Add an age term to `obQuality` and to zone ranking.
2. Split the gap constant by timeframe class.
3. Emit `distAtr` on every zone so `lenses.js` stops recomputing distance.
