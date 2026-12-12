# C06 · Optimisation: where the engine spends its time, and what to do about it

**Subject:** structural hot spots in the bias pipeline. **Status:** the analysis here is structural (read from the code);
the timings quoted from earlier work are labelled as such and are not re-measured in this pass.

## Abstract

A bias evaluation is O(bars × modules × lenses) with several redundant passes and two cross-symbol fan-outs. On an
8 GB developer machine that matters less for a single symbol than for a 12-symbol scan, where the fan-outs become
quadratic. This paper lists the six hot spots that are unambiguous from the code, gives the fix and the expected order of
improvement, and specifies the measurement that should precede any of it.

## 1. Hot spots, from the code

**H1 · `lensVote` computes its weights twice.** The vote pass (`../../../../../lib/bias/lenses.js:109-146`) and the agreement pass
(`../../../../../lib/bias/lenses.js:148-186`) both iterate 8 lenses and both call `drives.filter(...)` and `drives.reduce(...)` per lens. That is
2 × 8 = 16 filter/reduce passes over the whole driver list, per symbol, per bar. Computing the weights once and reusing
them is a pure refactor with zero behaviour change (and it removes a real divergence: the two passes already disagree on
the zero-score reversal case, [M17](../micros/m17-lenses.md) L6).

**H2 · Pivot detection repeats per timeframe.** `findPivots` is called by `structure.js`, `ranges.js`, `zones.js`,
`liquidity.js` and `reversals.js` on overlapping arrays. For a 4-TF evaluation that is 4 frames × ~5 callers. A
per-frame, per-width memo (`WeakMap<barsArray, Map<width, pivots>>`) collapses this to one computation per frame and is
safe if the arrays are treated as immutable (see §4).

**H3 · `avgRange` is recomputed inside modules that were already given it.** Several call sites pass `avg` in and several
others recompute it (`avgRange(bars)`) — e.g. `volume.js`, `reversals.js`, `buildup.js` each have a local default.
Memoising by array identity is the same one-line pattern.

**H4 · Currency strength is recomputed per symbol.** `context.js` builds the FX strength panel from the frames it is
given, once per call, so a 12-symbol scan builds it 12 times — the only genuinely quadratic term in the pipeline
([M14](../micros/m14-context.md) C3). One cache keyed by scan id removes it.

**H5 · Group confirmation can fetch inline.** When a partner is missing, `../../../../../lib/bias/group.js:105` awaits `getBars(partner, "M15")`
on the critical path. A cold scan therefore serialises partner fetches. Prefetching the group members at scan start makes
the cost parallel instead of additive.

**H6 · Trading-day key is recomputed per bar.** On the `feature/entry-model-v2` work tree this was measured as the single
largest prefilter cost in the replay, and hoisting/memoising `getStartOfTradingDay` produced a **3.2× replay speedup with
byte-identical output** (`lib/autonomous/scanner.js` area, commit on that branch). The bias engine's `volume.js` and
`liquidity.js` call `getTradingDayKey`/`sessionOf` per bar, so the same pattern applies — but it has *not* been applied
or measured here.

## 2. Expected effect, as orders not percentages

| Fix | Order | Confidence |
|---|---|---|
| H1 single weight pass | removes ~50 % of lens work | high (structural) |
| H2/H3 per-frame memo | O(1) instead of O(callers) pivot work | high |
| H4 scan-level ccy cache | removes O(N²) in scans | high |
| H5 prefetch | latency, not CPU | high |
| H6 day-key memo | ~3× on replay (measured elsewhere) | medium here |

No percentage is claimed for this engine because nothing was profiled in this pass. Optimising before profiling is how a
pipeline gets faster and wrong.

## 3. Measure first

A minimal profiler, one script, no dependencies:

```
for each symbol, for each of ~40 sampled bar timestamps:
   t0 = performance.now();
   computeSymbolBias(sym, frames.slice(0, t));
   record(performance.now() - t0);
report: p50/p95 per symbol, and per-module share via a global counter incremented in each module's entry point
```

Budget: **< 50 ms per symbol per bar** at 4 timeframes. Above that, H6 first (it is the cheapest), then H1.

## 4. The risk that makes caching dangerous

Every memo above assumes bar arrays are immutable. They are *not* guaranteed to be: `normalizeClosedBars` builds new
arrays per fetch, but callers can slice and reuse. A stale cache keyed by array identity would then serve pivots for
different bars — a silent, invisible bug of exactly the class [C03](c03-leakage.md) catalogs.

Mitigation: key on `(arrayIdentity, bars.length, lastBar.time, lastBar.close)`. That tuple changes whenever the data does,
and costs nothing.

## 5. What not to optimise

- **The driver assembly.** It is 118 comparisons on a list of ≤ 40 drivers. Micro-optimising it would obscure the weight
  table that [M19](../micros/m19-engine.md) argues should be made *explicit*, which is the opposite goal.
- **`primitive.js`.** It is a renderer; its cost is bounded by label count.
- **The brain's cascade.** 1,041 lines but each branch is cheap; its cost is in repeated structure analysis, which H2
  already addresses.
