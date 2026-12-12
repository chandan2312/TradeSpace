# Bias engine — findings

Severity is about money risk, not code taste. "Evidence" is either a measured number from the
replay work (`docs/evidence/`) or a `file:line` I read in this tree. Nothing here is a guess: where
something is untested it says so.

Summary table:

| # | Severity | Finding | One-line impact |
|---|---|---|---|
| F1 | **Critical** | Conviction carries no measured rank information | the gate sorts trades by a label with ρ = 0.004 |
| F2 | **Critical** | Missing conviction fails *open* at 70 | a dead brain still clears 8 of 10 model thresholds |
| F3 | High | Conviction is quantised (7 constants + 20 rules) | at most 37 usable values; no probability semantics |
| F4 | High | Python brain has no calibration layer (no DBCC) | backtest scores a different number than production |
| F5 | High | Category consensus is double-counted into currency strength | currency strength is not independent evidence |
| F6 | High | No CI and no test runner; tests assert mechanics only | 81 green assertions coexist with a negative book |
| F7 | Medium | `score` is not a weighted mean | absolute `|score|` thresholds are uncalibrated points |
| F8 | Medium | Three different fallback convictions (70 / 60 / 75) | same symbol can pass one path and fail another |
| F9 | Medium | Output is not reproducible (`Date.now`, TTL caches, 60 s / 15 min route cache) | live vs replay comparisons drift silently |
| F10 | Low | `bias-v4-test.mjs` is a self-declared temporary script and the only v5 behavioural test | regression net for the lens engine is one file outside any runner |
| F11 | Low | `stability()` returns `null` below `|score| < 5` | low-conviction symbols have no confidence value at all |

---

## F1 — Conviction carries no measured rank information (Critical)

**Measured.** Population: every decided trade in the four-symbol replay at production capacity
(`docs/evidence/artifacts/cap10`, n = 2,637, window 2024-01-25 → 2025-07-01).

| Symbol | n | Spearman ρ (conviction vs net R) |
|---|---|---|
| XAUUSD | 728 | 0.042 |
| EURUSD | 702 | 0.060 |
| GBPUSD | 675 | −0.035 |
| USDJPY | 532 | 0.028 |
| **Pooled** | **2,637** | **0.004** |

Bucketed (n ≥ 100):

| Conviction | n | mean R |
|---|---|---|
| 65–69 | 503 | +0.005 |
| 70–74 | 855 | −0.040 |
| 75–79 | 748 | −0.063 |
| 80–84 | 395 | +0.062 |

Non-monotone, and the 95 % interval on each bucket covers zero.

**Why it cannot work as built.** `conviction` is a fixed label per verdict (7 base constants,
`lib/bias/brain.js:424-608`) plus 20 hand-weighted additive rules (`lib/bias/brain.js:620-621` … `:783`) clamped to
`[35, 95]` (`lib/bias/brain.js:792`). Two different markets that both satisfy "bullish expansion" start from
the same 88 and receive the same ±points for the same flags. The number therefore encodes *which
checklist fired*, not *how often that checklist converts to profit*. Ranking by it is ranking by
scenario type.

**What this does to the system.** `lib/autonomous/scanner.js:282-284` vetoes any setup whose conviction is below a
per-model threshold — so the entire entry population is conditioned on a variable with ρ = 0.004.
Everything downstream (grades, confluence, models) is selecting inside that arbitrary partition.

**Fix direction (not a threshold change).** Replace the gate's decision variable with a measured
quantity: either a calibrated probability of the exit rule firing in profit, or a per-regime
expected R. See [04-upgrade-plan.md](04-upgrade-plan.md) phase B3 and
[05-techniques-research.md](05-techniques-research.md) §2.

---

## F2 — Missing conviction fails open at 70 (Critical)

`lib/autonomous/scanner.js:270`:

```js
const macroConviction = Number(brain.conviction || 70);
```

`||` treats `0`, `NaN`, `undefined` and `null` as "use 70". Consequences:

1. If the bias engine returns nothing (bridge down, symbol not in the bundle, exception swallowed
   upstream), the setup is gated at **70**, not rejected.
2. 70 clears **8 of the 10** per-model thresholds (`lib/autonomous/store.js:151-160`): 70, 58, 65, 62, 60, 60, 65,
   60 pass; only `ote_continuation` (75) and `displacement_breakout` (78) still fail.
3. The comment directly above it says conviction "must not be diluted by model scores" — the code
   then invents one when it is absent.

Also note `brain.conviction` is overwritten in place on the same object (`lib/autonomous/scanner.js:273-275`), so a
downstream consumer reading `brain.conviction` afterwards sees the fallback, not the engine's value.

**Fix direction.** Fail closed: `const macroConviction = Number.isFinite(brain?.conviction) ? brain.conviction : 0;`
and emit a distinct veto code (`BIAS_UNAVAILABLE`) so the outage is visible in telemetry instead of
silently trading at 70. This is a one-line behaviour change and belongs in the first upgrade phase
because it is a risk control, not a strategy change.

---

## F3 — Conviction is quantised (High)

Measured on the same 2,637 trades: **37 distinct conviction values** across the range **59–95**
(the clamp is 35–95; nothing below 59 was ever permitted). Highest-count levels:

| conviction | n | mean R | | conviction | n | mean R |
|---|---|---|---|---|---|---|
| 76 | 381 | +0.033 | | 72 | 158 | −0.096 |
| 70 | 253 | −0.019 | | 77 | 157 | −0.289 |
| 73 | 238 | −0.089 | | 79 | 147 | −0.081 |
| 80 | 222 | −0.051 | | 83 | 116 | +0.317 |
| 68 | 217 | −0.081 | | 67 | 52 | −0.669 |

Adjacent integers differ by up to ±0.6R with no pattern (67 → −0.669, 65 → +0.583), and the
extreme cells hold 52–61 trades. The quantisation is structural: 7 base constants plus a small set
of ±3/±4/±5/±8 rules cluster the distribution (381 of 2,637 trades land on the single value 76).

**Implication for any future tuning.** With σ(R) ≈ 1.25R per trade (measured on XAUUSD: SE 0.047 ×
√728), separating two adjacent conviction levels that differ by, say, 0.05R needs about **10,000
trades per level** at 80 % power. The dataset has 2,637 in total. Conviction-level tuning is
therefore not just unproven — it is statistically unreachable at this sample size.

---

## F4 — The Python brain is not the JS brain (High)

`quant_service/core/brain.py` (510 lines):

- same 11-verdict ladder with the same base constants (`quant_service/core/brain.py:240-340`);
- **no DBCC at all**: `grep -c "bonuses|deductions"` = 0;
- returns `conviction` only — no `net_conviction`, no `convictionBreakdown`, no `primaryDrag`
  (`quant_service/core/brain.py:397-420`).

So for identical inputs, JS and Python agree on `verdict` and disagree on `conviction` by up to the
sum of 20 rules. `quant_service/tests/test_bias_parity.py` does not catch this: it compares
`compute_symbol_bias` and `aggregate` fixtures, and its own docstring states that extras-driven
drives (SMT, risk tape, news) never fire in fixtures.

**Impact.** `quant_service/backtest` scores a different gate variable than the one that trades. Any
backtest conclusion about the entry layer inherits that gap.

**Fix direction.** Either (a) implement the DBCC in Python and add a conviction-parity fixture set,
or (b) declare the Python brain display-only and delete it from any decision path. Do not leave it
ambiguous — see phase B5.

---

## F5 — Category consensus is double-counted into currency strength (High)

`lib/bias/engine.js:886 aggregate()` runs in two passes over the same objects:

1. **Category pass** (members ≥ 3): mutates each member in place —
   `m.score = clamp(m.score + boost, -100, 100)` with `boost = clamp(mean × 0.12, −8, 8)`.
2. **Currency-strength pass**: reads `r.score` for every FX pair when building the strength matrix.

Because pass 1 mutated `r.score`, the currency strength of USD already contains the FX-category
tailwind/headwind. Two consequences:

- **Double counting**: the same consensus evidence enters `score` twice — once via the category
  boost, once via currency strength → USD spillover → metal/pair adjustments.
- **Order dependence**: the group pass reads `results` positions; anything that changes member
  order or the set of symbols present (e.g. a watchlist with 2 vs 3 FX pairs) changes the boost,
  which changes strength, which changes other symbols. A 2-pair watchlist gets no boost at all
  (`members.length >= 3` guard), a 3-pair watchlist does.

The in-code comment says "dampeners applied LAST", but there is no separation between "raw score"
and "context-adjusted score" anywhere in the result object, so no consumer can reconstruct it.

**Fix direction.** Keep `rawScore` immutable, accumulate context adjustments into a separate
`contextScore`, and build currency strength from `rawScore` only. This also makes the audit trail
honest (`factors` already records the boost as a `flow` factor, `lib/bias/engine.js:902-905`).

---

## F6 — Green tests, negative book (High)

- `.github/workflows` does not exist in this tree: **no CI**.
- `package.json` has `dev`, `build`, `start` only — **no `test` script**, so no runner ever runs
  the 45 root `test_*.mjs` files (16 of them touch `lib/bias`).
- Run manually on 2026-12-12: `bias-v4-test.mjs` → `ALL PASS`; `test_lens_ensemble_audit.mjs` →
  8/8; `test_master_bias_brain.mjs` → 73/73.

Those assertions are real and useful — they pin verdict mapping, dealing-range zones, FVG handling,
lens saturation and stability behaviour. But every one of them tests **mechanics**: given this input,
is this label produced. None tests **predictive validity**: does a higher output mean a better
outcome. That is why 81 green assertions coexist with a pooled −0.024R book.

**Fix direction.** Add a validity harness (phase B2) and a CI job (phase B5) that fails when
predictive metrics regress. Keep the existing mechanical tests exactly as they are.

---

## F7 — `score` is not a weighted mean (Medium)

`lib/bias/lenses.js:87 lensVote`:

```js
num += lensScore * weight;                     // numerator uses weight
den += weight * (0.35 + 0.65 * conviction);    // denominator uses attenuated weight
const final = den ? clamp(num / den, -100, 100) : 0;   // lib/bias/lenses.js:142
```

The intent (a deadlocked lens should not act as a 1.0× anchor) is reasonable, but the arithmetic
makes `score` a ratio whose scale depends on how many lenses were deadlocked. Two symbols with
identical evidence get different `score` magnitudes if one has more low-conviction lenses.

Every absolute threshold in the engine (`Math.abs(score) >= 15`, `>= 25`, `>= 40` appear across
`engine.js`) therefore compares numbers on an unstable scale. This is invisible in tests because
the tests feed hand-built drives with known conviction.

**Fix direction.** Either normalise (`den += weight` and apply the deadlock discount to the
numerator as well) or, better, keep the raw weighted mean as `scoreRaw` and expose the discounted
value as a separate field. Do not silently change `score` — other modules and the UI read it.

---

## F8 — Three different fallback convictions (Medium)

| Location | Fallback | Meaning |
|---|---|---|
| `lib/autonomous/scanner.js:270` | `\|\| 70` | missing brain → gate at 70 |
| `lib/bias/brain.js:59` | `50` | base before the ladder runs |
| `lib/autonomous/store.js:21` | `75` | global `minConviction` |
| `lib/bias/engine.js:937-939` | `60` | aggregate's weight inputs when fields are absent |
| Python `brain.py` | base constants only | no calibration |

The same symbol can therefore be "70 by fallback", "50 by default", "60 by weighting" and "75 by
policy" depending on which path reads it. Any upgrade that changes one number must change all of
them or the paths diverge further.

**Fix direction.** One exported `CONVICTION` constants object (fallback, floor, ceiling, gate
default) and no numeric literals in modules.

---

## F9 — Output is not reproducible (Medium)

- `lib/bias/engine.js:832` puts `at: Date.now()` in the result → no two results are byte-identical.
- `lib/bias/context.js:43`, `:84`, `:127` cache risk/context with `Date.now()` TTLs → a warm cache changes
  which drives fire.
- `app/api/bias/route.js:16` caches 60 s per request bundle, 15 min in the shared cache (`app/api/bias/route.js:32`) → the UI can show a bias
  up to 15 minutes old while the trader computes a fresh one.

The evidence harness is unaffected (it calls `evaluateSymbol` directly), which is why replay results
are reproducible. But any comparison of live behaviour against a replay will differ for these
reasons and the diff will look like a strategy change.

**Fix direction.** Pass an explicit `now` into `computeSymbolBias` (it already accepts `extras`),
record it in the output as `asOf`, and make the caches take the same clock. Then a replay can be
made byte-identical to a live capture.

---

## F10 — The only v5 behavioural test says "delete me" (Low)

`bias-v4-test.mjs:1-4` — "Temporary — run with `node bias-v4-test.mjs`, then delete." It is still
in the repo, is the only script that exercises the current lens engine end to end with synthetic
frames, and it is not referenced by any runner.

**Fix direction.** Move it to `tests/bias/lens-ensemble.spec.mjs` (or keep the location, drop the
"temporary" header) and add it to the CI job. Do not delete it: it is the closest thing to a
characterisation test the lens engine has.

---

## F11 — Low-conviction symbols have no stability value (Low)

`lib/bias/lenses.js:197 stability()` returns `null` when `|finalScore| < 5`. Consumers that read
`r.stability` (e.g. `lib/bias/engine.js:938-939`, `:1004-1005`) then fall back to `60`, which is a *neutral*
value, not "no information". Near-symmetric markets therefore get a fabricated mid-range stability
that feeds currency-strength weighting.

**Fix direction.** Return `{ trials, agreement: null }` or an explicit `insufficient` flag, and make
weighting exclude rather than impute.
