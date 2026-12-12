# C03 · Leakage: what can see the future, and how to prove it cannot

**Subject:** lookahead, clock and state leaks in the bias engine. **Depends on:** [M01](../micros/m01-data.md),
[M04](../micros/m04-institutional.md), [M05](../micros/m05-ranges.md).

## Abstract

A bias engine is only as honest as its causality. This one is mostly honest — the fractal walk carries
`pivotConfirmedAt`, gaps and blocks are keyed by bar time, and the feed normaliser drops forming bars — but the
guarantee is **assumed rather than enforced**: 5 of 22 modules check `closed`, one module validates a break with the
next bar, two modules read the wall clock on the decision path, and three process-global caches survive across
evaluations. This paper catalogues every leak class it can find, and specifies a truncation test that turns causality
from a promise into a CI check.

## 1. Leak taxonomy for this engine

| # | Class | Mechanism | Present? |
|---|---|---|---|
| L1 | Forming-bar leak | a not-yet-closed bar is treated as evidence | guarded at the feed, **not asserted downstream** |
| L2 | Future-bar read inside a confirmation window | a pivot's existence depends on bars after it | yes, benign while `right ≥ 2` |
| L3 | Next-bar break validation | a break is accepted because the *following* bar displaced | **yes**, `../../../../../lib/bias/ranges.js:60-64` |
| L4 | Wall-clock leak | `Date.now()` decides behaviour during evaluation | **yes**, `../../../../../lib/bias/news.js:13,28`, `context.js` cache |
| L5 | Cross-evaluation state | module-level caches keyed by symbol/time, not by frame | **yes**, `ratesCache`, `g._tsNews`, `_tsRiskCtx` |
| L6 | Parameter leakage (backtest only) | parameters chosen on the full sample, then "validated" on it | not in code — a harness risk |
| L7 | Universe leakage | symbol set / data availability decided after the fact | out of scope here |

L6 and L7 are not code defects; they are stated because a replay is only as good as its split, and the pre-registration
in `../06-test-and-validation-plan.md` is the mitigation.

## 2. L1 — the feed guards, nothing else does

`data.js` is the only place that stamps `closed: true` and drops bars whose close time is in the future
(`../../../../../lib/bias/data.js:38-70`). Five modules then filter defensively:

```
adaptive.js  (2 occurrences)   ranges.js  (1)   retracement.js (1)
reversals.js (4)               zones.js   (2)
```

The other seventeen — including `engine.js`, `brain.js`, `liquidity.js`, `htfFvg.js` and `htfLiquidity.js` — trust their
input. That is correct **if and only if** every caller goes through `data.js`. Two callers do not: the replay fixtures
and `primitive.js`'s renderer arrays. Neither is a live trading path today, which is why nothing has broken; both are one
refactor away from being one.

**Fix:** a single exported `assertClosedBars(bars, label)` called at the four public entry points
(`computeSymbolBias`, `evaluateMarketBrain`, `analyzeHTFLiquidity`, `groupConfirmation`). Cost: one predicate. Benefit:
the invariant becomes enforced, and a future caller that passes raw bars fails loudly instead of scoring noise.

## 3. L2 — the benign future read

Two lines read ahead of the candidate bar:

```js
if (i + 1 < bars.length && bars[i + 1][field] === price) { ... }   // ../../../../../lib/bias/institutional.js:41  (plateau length)
const nextBar = bars[i + 1];                                       // ../../../../../lib/bias/institutional.js:80  (rejection wick)
```

Both sit inside the confirmation window (`i + right`, `right ≥ 2`), so by the time the fractal is *emitted*, the bar at
`i+1` is already closed. No information reaches the decision earlier than it should. The risk is structural: the safety
argument depends on an invariant (`right ≥ 2`) that is a parameter, not a guard. `confirmedFractals` throws on widths
other than 3 or 5 (`../../../../../lib/bias/institutional.js:18`), which — accidentally — enforces it. That accident should become a comment or
an assert.

## 4. L3 — the real one: `ranges.js`

```js
const disp     = displacementAt(bars, i, 1, {...});
const dispNext = (i + 1 < bars.length) ? displacementAt(bars, i + 1, 1, {...}) : { valid: false };
if (disp.valid || dispNext.valid) { /* accept the break */ }
```

This is not a lookahead into unclosed data. It is a **timing dependence**: whether the break is accepted at bar `i`
depends on whether bar `i+1` exists in the array. In live evaluation the array ends at the last closed bar, so `dispNext`
is `undefined` and the break is accepted one bar later than the code intends; in a replay that slices
`bars.slice(0, i+1)`, exactly the same thing happens — so a truncation test would **not** flag it, and the same code path
yields the same series in both. The defect is that the *semantics* differ from the intent: the model believes the break
was confirmed at `i`, while the range revision actually happens at `i+1`.

The correct fix is to move the acceptance to `i+1` explicitly (`breakConfirmedAt: i+1`) and carry it, so the range object
states when it learned what it knows. That is the same discipline `structure.js` already uses.

## 5. L4 — the clock on the decision path

`news.js` reads `Date.now()` at line 13 and 28 unless a `now` is passed, and `context.js` caches the risk tape with a
TTL. During a replay these make the *same* bars produce different output depending on when they are re-run. The engine
already has the fix pattern in `../../../../../lib/bias/news.js:35` (injectable `now`); it is simply not threaded from the caller.

**Fix:** `computeSymbolBias(symbol, frames, { now })` → pass to `context.js` and `news.js`; default to `Date.now()` only
at the API boundary. Then a replay is a pure function of `(symbol, frames, now)`.

## 6. L5 — caches that outlive an evaluation

Three module-level stores persist across calls: `ratesCache` (bridge JSON), `g._tsNews` (calendar), `_tsRiskCtx`
(risk tape). In production this is exactly right — it is how the engine stays under rate limits. In a replay it means
evaluation *N* can be served data fetched during evaluation *N−1*, with a TTL measured in wall time.

**Fix:** a `withIsolatedState(fn)` wrapper for replay that clears the three stores at start and end. It needs no engine
change and makes the replay hermetic.

## 7. The truncation test that proves causality

Causality has a crisp operational definition here: **the output at bar `t` must be identical whether or not bars after
`t` exist.** That is directly testable:

```js
// for each t in a sample of 200 bars:
const full    = computeSymbolBias(sym, frames);                      // all bars
const cut     = computeSymbolBias(sym, sliceFrames(frames, t));      // bars[0..t] only
assert(deepEqual(pick(cut, FIELDS), pick(fullAtT(frames, t), FIELDS)));
```

`FIELDS` = `{ score, conviction, verdict, lenses[*].score, drivers[*].label, ranges[*].pos }`. Run it for a sample of
bars per symbol, once per CI job, on the committed fixtures.

This test catches L1, L4 and L5 immediately. It does **not** catch L3 (see §4), which is why L3 needs an explicit
`breakConfirmedAt` field and a separate assertion on it.

## 8. What to do first

1. `assertClosedBars` at four entry points — 20 lines, catches L1 forever.
2. Thread `now` — makes replay hermetic (L4).
3. `withIsolatedState` in the replay harness — L5, zero engine risk.
4. Truncation test on fixtures — the CI gate.
5. `breakConfirmedAt` in ranges — the only one that changes behaviour, so it goes last and behind a flag.
