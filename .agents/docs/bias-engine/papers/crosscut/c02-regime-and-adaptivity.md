# C02 · Regime, adaptivity and dynamicness

**Subject:** how much the engine changes its behaviour with market conditions, and what "more dynamic" should mean
here. **Depends on:** [M02](../micros/m02-adaptive.md), [M17](../micros/m17-lenses.md), [M19](../micros/m19-engine.md).

## Abstract

"Adaptive" in this codebase currently means one thing: a volatility label (`compressed | normal | expanded`) that
scales ATR-relative tolerances by 0.85/1.15 and tilts two of eight lens fitness values by ±5–8 %. Weighed against the
676 threshold comparisons in the engine, **the regime scales 19 of them** (2.8 %), in five modules, and it never touches a driver weight,
a base lens weight, a decay half-life, a session multiplier or a gate.

The engine is therefore *parameterised* but not *dynamic*. This paper separates three levels of adaptivity, measures
where the code sits on each, and specifies a regime layer that adds real dynamism without adding overfitting risk.

## 1. Three levels, and where the code sits

| Level | Meaning | Cost | Where the code is |
|---|---|---|---|
| **A0 · Tolerance scaling** | same rule, wider/narrower trigger | free | **implemented** — `../../../../../lib/bias/adaptive.js:89`, consumed by ranges/zones/liquidity/reversals |
| **A1 · Conditional weighting** | same evidence, different authority | one weight table per state | **absent** except the reversal override (`../../../../../lib/bias/lenses.js:118-125`) and the ±8 % zone tilt |
| **A2 · Stateful learning** | parameters updated from outcomes | needs a calibration loop | **absent** — no parameter in the engine is fitted |

Note what A1 is *not*: it is not learning. It is a small, hand-specified table chosen because it is defensible, and a
table can be validated. That is the right next step — A2 without A1 is how backtests get ruined.

## 2. Measured inventory

What regime signal exists:

- `volRegime.state` — 3-bar TR vs 60-bar median TR (`../../../../../lib/bias/adaptive.js:61-90`), 3 states.
- `efficiencyRatio` — Kaufman ER over 20 bars, continuous 0..1 (`../../../../../lib/bias/adaptive.js:108`).
- `buildup.compressionRatio` — candle ranges vs baseline ATR, "tight" at 0.85 (`../../../../../lib/bias/buildup.js:172-183`).
- `ranges.revision` — structural churn count, `CONSOLIDATION` at 3 (`../../../../../lib/bias/ranges.js:229`).
- `sessionOf` / killzones — per-bar session tag (`../time.js`), used only to *label* sweeps.

What consumes it:

| Consumer | Uses | Effect |
|---|---|---|
| `zones.js` (2), `reversals.js` (14), `liquidity.js` (1), `structure.js` (1), `retracement.js` (1) | `regime.scale` | tolerance × 0.85 / 1.15 |
| `../../../../../lib/bias/ranges.js:317` | `volRegime(...).state` | **labels the output only** — no threshold is scaled |
| `../../../../../lib/bias/lenses.js:62` | `regime` | fvg/ob fitness × 0.92 / 1.05 |
| `buildup.js` | own ratio | `isTight` boolean, unconnected to `volRegime` |
| everything else (17 modules) | — | nothing |

And the regime handed to `lenses.js` comes from **M15** (`../../../../../lib/bias/engine.js:671`), the noisiest frame, with a 3-bar window — a
45-minute statement used to tilt an H4 thesis.

## 3. Why more dynamicness is the right lever for *this* failure

The measured failure is ρ ≈ 0 between conviction and R, with a book 1.0 pp below break-even because the average win is
1.39R instead of the nominal 2R. Two implications:

1. **The loss side is where the money is.** A 1.39R average win against 0.94R average loss means the exits are
   truncating winners. Nothing in the scoring layer can fix that; the *entry* can, by preferring setups whose
   invalidation is tight relative to the target — which is a regime- and location-dependent quantity.
2. **Agreement is the wrong currency; location is the right one.** A sweep-and-reverse in a discount quarter of the
   dealing range has a different payoff distribution from the same pattern in the premium quarter. Today both score
   identically because `pos` enters only through the 0.78 dampener above 85 %.

So the most valuable dynamism is **location × regime**, not more indicators.

## 4. The regime vector

Define one object, computed once per symbol per evaluation, and threaded everywhere:

```
R = {
  vol:      "compressed" | "normal" | "expanded",   # from volRegime, but on H1, not M15
  trend:    ER bucket  (0..0.25 | 0.25..0.5 | 0.5..1),   # from efficiencyRatio
  loc:      "discount" | "equilibrium" | "premium",      # from the D1 dealing range
  session:  "asia" | "london" | "ny" | "overlap",
  liq:      "thin" | "normal" | "thick"                  # volume.positioned bucket
}
```

Five dimensions, 3×3×3×4×3 = 324 cells — far too many to fit. Two rules keep it honest:

- **Bucket, then shrink.** Estimate per-cell weights only where *n ≥ 100 trades*, and shrink toward the global weight:
  `w_cell = λ·w_cell_hat + (1−λ)·w_global`, `λ = n/(n+100)`. Cells with no data simply inherit the global table.
- **Three dimensions first.** Start with `vol × trend × loc` (27 cells). Add session and liquidity only if the first
  three show a stable, monotone effect across symbols.

## 5. What becomes dynamic, concretely

| Element | Today | With R |
|---|---|---|
| Driver weights (3-18) | literals | table lookup `W[driver][R.vol][R.trend]` |
| Base lens weights | literals 0.7-1.1 | `B[lens][R.vol]`, shrunk |
| Reversal override (`../../../../../lib/bias/lenses.js:118`) | boolean on "active reversal" | graded by `R.loc` — reversals in discount/premium get 1.35×, mid-range 1.0× |
| Exhaustion dampener | 0.78 step at 85 % | continuous `f(|pos−0.5|, R.vol)` |
| Sweep weight | 15 flat | × session multiplier (killzone already available, unused — [M07](../micros/m07-liquidity.md) L4) |
| Decay half-life | 8 bars flat | `8 / R.vol` (faster decay in expansion) |
| Gap minimum | 0.20 ATR | `0.20 × scale × f(R.trend)` — gaps in trends are rarer and mean more |

Every one of these is a lookup, not a learning algorithm. All are testable with the existing replay slice, one at a
time, against the same acceptance gates as [C01](c01-scoring-system.md).

## 6. Hysteresis: the missing piece for "dynamic but stable"

The current regime label has no hysteresis. `ratio` crossing 0.78 flips `compressed → normal`, which changes tolerances
by 35 % and (through the tilt) two lens weights by 8 %. Near the boundary the label flaps every few bars, and because
`ranges.js` measures position from the live price, the *downstream* effect of a flap is amplified intrabar
([M05](../micros/m05-ranges.md) R2, [M19](../micros/m19-engine.md) E3).

Minimum fix: enter a regime at 0.78 but leave it at 0.85 (Schmitt trigger), and require the new state to persist 3 bars
before it is published. That is 10 lines and removes an entire class of score flutter.

## 7. What must not be made dynamic

- **The break-even arithmetic.** Win/loss averaging is a measurement, not a parameter.
- **The verdict vocabulary.** Eleven strings; the UI and scanner depend on them.
- **The ATR definition.** Any change to `computeCausalAtr` invalidates every stored parameter and every cross-symbol
  comparison. Freeze it and version it.
- **Instrument-specific constants.** If XAUUSD needs a 1.4× wider tolerance than EURUSD, that belongs in a symbol
  profile, not in a regime cell — conflating the two makes both unfittable.

## 8. Rollout, with rollback

1. Publish `R` in the output without using it. One PR, zero behaviour change, telemetry becomes possible.
2. Use `R` for the dampener only (continuous form). Measure ρ and G4 from [C01](c01-scoring-system.md).
3. Use `R` for driver weights (`W[driver][R.vol]`). Measure again.
4. Add `R.trend` and `R.loc`. Measure again. Stop at the point where a new dimension stops improving out of sample.

Rollback at every step is a flag returning the literal table, because literals are never deleted until a table beats them
on the test fold.
