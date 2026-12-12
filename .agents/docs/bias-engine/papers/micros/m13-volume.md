# M13 · `lib/bias/volume.js` — profile, participation, delta proxy, absorption

238 lines · imports `structure.js`, `../time.js`, `adaptive.js` · imported by `engine.js`, `playbook.js`, `lenses.js` (context).

## Abstract

The engine has no real volume: MT5 gives tick volume, which is a fair proxy for activity and a poor proxy for size.
This module is honest about that ("MT5 proxy, all thresholds are relative") and builds four things from it: a
session volume profile (POC / value area / HVN / LVN), a participation ratio, a **delta proxy** from
up-close vs down-close volume, and an **absorption** detector. The last two are the most under-used evidence in the
engine.

## Contract

```
volumeProfile(bars, {bins = 24, window}) ->
  { poc, vaHigh, vaLow, hvn[], lvn[], positioned, thin, conviction }
participation(bars) -> ratio vs rolling mean
deltaProxy(bars, n) -> signed volume imbalance
absorption(bars, atr) -> { dir, tightRange, volumeRatio, centered }
```

## Internals

Profile: 24 equal price bins over the window; POC is the modal bin; value area is grown from the POC until 70 % of
volume is covered; nodes are classified against the mean bin volume:

```js
hvn = bin.v >= 1.3 * meanBin      // line 72
lvn = bin.v <= 0.6 * meanBin      // line 73
```

Both are bare multiples of a mean, so in a flat session with no structure, bins cluster near the mean and neither
HVN nor LVN fires — the detector silently returns "no structure", which is correct but indistinguishable from
"not enough data".

Delta proxy: `Σ v·sign(close − open)` over the window, normalised by total volume (`../../../../../lib/bias/volume.js:176`). It is a
*conviction-weighted close position* aggregate, not true order-flow delta, and the code does not pretend otherwise.

Absorption is the most interesting:

```js
rangeRatio <= 0.85 * avg && volumeRatio >= 1.2 && centered        // lines 206-217
```

Large volume, small range, in the middle of the bar = someone absorbing. The `centered` test (close around
30–70 % of the range) is what distinguishes absorption from a rejection wick, and it is the right distinction.

Combination is `conviction = 0.55 * positioned + 0.45 * delta` (`../../../../../lib/bias/volume.js:235`), clamped.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `24` bins | profile resolution | 33 | fixed regardless of window length |
| `1.3 × mean` | HVN | 72 | data-dependent by construction |
| `0.6 × mean` | LVN | 73 | same |
| `70 %` | value-area coverage | ~60 | standard |
| `0.85 × avg` / `1.2 ×` | absorption range / volume | 206-217 | good pair |
| `0.55 / 0.45` | positioned vs delta blend | 235 | arbitrary weights |

## Findings

**Vo1 · 24 bins is timeframe-blind.** A 100-bar H4 window spans ~17 days; 24 bins over 17 days is
~0.7 days per bin, which is coarser than any structural level on that chart. The profile is only meaningful when
`bins ≈ sqrt(window)` or when bins are ATR-sized. Fixed at 24, the HTF profile is decoration.

**Vo2 · HVN/LVN are relative to a mean that moves every bar.** In a quiet session the mean bin volume is low, so a
routine bin qualifies as HVN. The classification is scale-free, which sounds good and means "HVN" carries no
information about whether the bin is *large in absolute terms* — which is what a magnet is.

**Vo3 · Delta proxy is computed and never enters the score.** `engine.js` consumes `volume.positioned` and the
volume driver weight 7, but not `deltaProxy`. A close-position-weighted volume imbalance is the closest thing to
real order flow available here, and it is the one field with no consumer. Free signal ([C07](../crosscut/c07-upgrade-queue.md)).

**Vo4 · Absorption is never joined to reversals.** See [M11](m11-reversals.md) V4. The two detectors are made for
each other.

**Vo5 · `conviction` naming collision again** (third module exporting a field called conviction that is not the
brain's conviction). Naming discipline item.

## Variants

- **V1 · ATR-sized bins** — bin width = 0.25 ATR, so the profile is comparable across regimes and timeframes.
- **V2 · Absolute-and-relative node test** — HVN requires both `≥ 1.3 × mean` and `≥ 0.15 × day volume`.
- **V3 · Delta as a scored driver** (the highest-value single change in this module).
- **V4 · Absorption-conditioned reversal grade.**

## Upgrade queue

1. ATR-sized bins (V1).
2. Consume `deltaProxy` in the driver assembly (V3).
3. Rename the module-level `conviction` field (Vo5).
