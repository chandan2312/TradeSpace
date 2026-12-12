# M05 · `lib/bias/ranges.js` — the dealing range

400 lines · imports `institutional.js` · imported by `structure.js`, `engine.js`, `brain.js`.

## Abstract

The dealing range (swing low → swing high, or the reverse) is the engine's coordinate system: every
"premium/discount", "exhausted", "OTE" and "uncovered" statement is a position inside one of these boxes.
The box itself is built by walking confirmed pivots — and, uniquely in this engine, it validates a structural
break by looking at the *next* bar. That is the most interesting design decision in the module and the first
leak candidate in the folder.

## Contract

`computeDealingRange(bars, tf, avg, options)` →

```
{ high, low, size, pos, zone, status, direction, revision, isFallback,
  eq, ote..., fibs{...}, structuralLegMeta, id: `${tf}:DR:${low.time}:${high.time}` }
```

`analyzeAllDealingRanges(frames, structures, {symbol})` runs it per available timeframe and returns
`{D1, H4, H1, M15}` where present.

## Internals

Two gates protect the walk (`../../../../../lib/bias/ranges.js:40-41`), both overridable:

```js
const minBodyRatio = options.minBodyRatio ?? 0.50;
const minAtrRatio  = options.minAtrRatio  ?? 0.85;
```

and the break test reads a second bar:

```js
const disp   = displacementAt(bars, i, 1, {...});
const dispNext = (i + 1 < bars.length) ? displacementAt(bars, i + 1, 1, {...}) : { valid: false };
if (disp.valid || dispNext.valid) { ... }
```

Accepting a break because the *following* bar was displaced means the range revision is only correct one bar
after the break. In a live loop where the range is recomputed when bar `i+1` closes, that is harmless — the
revision appears exactly when it becomes knowable. In a replay that evaluates at bar `i` after only bars
`0..i` exist, `dispNext` is `undefined` and the revision does **not** happen; so the same code produces two
different range series depending on evaluation timing. This is a determinism defect, not a lookahead: the two
paths differ by exactly one bar of range revision.

The classification ladder is numeric and saturating:

```
pos  = (price − low) / (high − low)
zone = pos ∈ [0.45, 0.55] ? EQUILIBRIUM
     : pos < 0.25 ? DEEP_DISCOUNT : price < eq ? DISCOUNT
     : pos > 0.75 ? DEEP_PREMIUM : PREMIUM
status = price > high ? EXPANDED_ABOVE : price < low ? EXPANDED_BELOW
       : pos >= 0.88 ? EXHAUSTED_HIGH : pos <= 0.12 ? EXHAUSTED_LOW
       : price < eq ? UNCOVERED_UPSIDE : price > eq ? UNCOVERED_DOWNSIDE : MID_RANGE
```

The `[0.45, 0.55]` equality band exists because float equality on `pos === 0.5` never fires — a good, honest
comment in the source. But it also means the "equilibrium" bucket is 10 % of the range wide, while
`EXHAUSTED_*` is 12 % and `DEEP_*` 25 %. Four different designers' notions of "wide".

`revision >= 3 → CONSOLIDATION` is the only place the engine counts structural churn; it is a crude but
genuinely useful range/trend discriminator that nothing else consumes.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `0.50` body ratio | break must close beyond | 40 | reasonable |
| `0.85 × ATR` | break must displace | 41 | narrow; most real breaks clear 1.0 |
| `[0.45, 0.55]` | equilibrium band | 232 | float-safety driven, not economic |
| `0.88 / 0.12` | exhausted | 237 | used as a dampener trigger in `../../../../../lib/bias/engine.js:744` |
| `0.618 / 0.705 / 0.79` | OTE fibs | 243-248 | static ICT constants |
| `revision >= 3` | consolidation | 229 | unvalidated |

## Findings

**R1 · The range is computed independently per timeframe and never reconciled.** `analyzeAllDealingRanges` returns
four boxes with no nesting constraint (H4 inside D1, etc.). `engine.js` then reads `coveragePct` per box and gates on
it. A D1 range that says "premium" while H4 says "discount" produces two opposing drivers with full weight — this is
*by design* (multi-timeframe disagreement is information) but nothing converts the disagreement into a single
statement, so the score carries the conflict rather than resolving it.

**R2 · `pos` is measured against the current price, not the bar close.** `pos`, `zone` and `status` use
`currentPrice` — for a live frame that is the forming bar's last tick. Two evaluators one minute apart get different
zones from identical closed bars. For replay this is fine (closed bars only); for live it makes the range label
tick-rate dependent, which is why `engine.js`'s dampeners can flap between 0.78 and 1.0 within a bar.

**R3 · Exhaustion is a gate in one place and a dampener in another.** `../../../../../lib/bias/engine.js:744` multiplies the final score by
0.78 when `coveragePct >= 85` **and** `score > 10`. So exhaustion only damps longs above +10, never shorts; the
symmetric case is a separate branch. Two branches, two chances to be asymmetric. (They are symmetric today; the
structure invites drift.)

**R4 · `isFallback` exists and is silently treated as success.** When the walk cannot find a valid leg it returns a
fallback box; consumers use it like any other. A fallback range is a *guess* and it is being fed into the largest
dampener in the engine.

## Variants

- **V1 · Drop `dispNext`.** Accept only `disp.valid`. Removes the one-bar timing dependence at the cost of a small
  loss in revision sensitivity — measure both on the replay slice before choosing.
- **V2 · Percentage-position bands from a distribution, not from round numbers.** Use the empirical quantiles of
  `pos` at the bars where trades were actually taken (`../03-conviction-analysis.md` artifacts) instead of the
  0.25/0.45/0.55/0.75/0.88 ladder.
- **V3 · Nested-range reconciliation.** Emit `posH4` conditioned on `posD1` (a 2-D state) rather than two
  independent scalars — turns a conflict into a state.
- **V4 · Tick-independent labels.** Compute zone/status from the latest *closed* bar's close and carry a separate
  `livePos` for display.

## Upgrade queue

1. Remove or flag `dispNext` so replay and live produce one range series.
2. Make exhaustion a symmetric continuous dampener `f(|pos − 0.5|)`, not two `if` branches.
3. Reject `isFallback` ranges from the dampener path (degrade to no damp instead of guessing).
