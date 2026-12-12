# Bias engine — phased upgrade plan

Written as a plan for an implementing model, not as a code change. Each phase states what must be
preserved, what may change, how it is verified, when to ship, and how to roll back. Phases are
ordered so that **every intermediate state is live-safe**: nothing in the list requires two phases to
be half-applied.

Order rationale (one axis at a time):

1. **Risk controls and observability** — before touching behaviour, remove fail-open paths and make
   the output reproducible, otherwise no measurement afterwards can be trusted.
2. **Measurement** — build the validity harness. No behaviour change.
3. **Shadow model** — compute a calibrated gate, log it, do not enforce.
4. **Enforcement** — behind a flag, per symbol, with rollback.
5. **Consistency and hygiene** — Python parity, CI, constants, test relocation.

Do not reorder 3 before 2. A gate that cannot be measured is a guess with extra steps.

---

## What must be preserved exactly (all phases)

| Contract | Where | Why |
|---|---|---|
| `computeSymbolBias` result keys and types | `lib/bias/engine.js:800-833` | UI, `aggregate`, entry engine read them |
| the 11 `verdict` strings | `lib/bias/brain.js:423-608` | `test_master_bias_brain.mjs` and the UI copy depend on them |
| `score` semantics and range | `engine.js` / `lib/bias/lenses.js:142` | absolute thresholds across `engine.js` |
| `executionReadiness` field names | `lib/bias/engine.js:818-830` | consumed by `lib/autonomous/*` |
| lens ids and base weights | `lib/bias/lenses.js:23` | `test_lens_ensemble_audit.mjs` asserts them |
| closed-bar discipline | `lib/bias/data.js:63` | a lookahead bug here invalidates every backtest |
| seeded determinism of `stability` | `lib/bias/lenses.js:197` | reproducibility of the audit scripts |

Anything not in this table may change, provided the phase's own gate is met.

---

## Phase B0 — Fail closed, one source of truth for the numbers

**Problem it closes:** a missing brain silently trades at conviction 70, which clears 8 of 10 model
gates (`lib/autonomous/scanner.js:270`, findings F2/F8).

**Changes**

1. `lib/autonomous/scanner.js:270`: replace `brain.conviction || 70` with an explicit finite check; a missing or
   non-finite conviction produces a distinct veto code (`BIAS_UNAVAILABLE`) and **never** a value.
2. Export one constants object (suggested `lib/bias/constants.js`) with
   `CONVICTION = { fallback: 0, floor: 35, ceiling: 95, gateDefault: 75 }` and import it from
   `brain.js`, `engine.js`, `store.js`, `scanner.js`. No numeric literals for these five concepts
   anywhere else.
3. Log the veto code in the same place the other vetoes are logged so the outage is visible.

**May change:** behaviour when the brain is missing (no trade instead of a 70-gated trade).
**Must not change:** any behaviour when the brain is present. Verify with a replay diff: 2 weeks of
XAUUSD before/after must be byte-identical (the replay fixture in `scripts/evidence/discover.mjs`
gives this for free).

**Gate to ship:** replay diff identical on a 2-week window; one unit assert that
`computeSymbolBias(...).brain` missing → veto `BIAS_UNAVAILABLE`.

**Rollback:** revert the commit. The phase has no persisted state.

---

## Phase B1 — Make the output reproducible and auditable

**Problem it closes:** results are never byte-identical (`lib/bias/engine.js:832`), caches change which drives
fire (`lib/bias/context.js:43/84/127`), and the served bias can be 15 minutes old (`app/api/bias/route.js:16`, `app/api/bias/route.js:32`) — findings F9.

**Changes**

1. `computeSymbolBias(symbol, frames, extras)` takes `extras.now` (default `Date.now()` at the API
   boundary only) and returns `asOf: <that now>`. Everything inside — including `context` cache
   reads and `stability` — uses the passed clock.
2. Split the result: keep `score` exactly as today, add `scoreRaw` (pre-category-boost) and
   `contextAdj` (the category/currency/spillover total). This is additive and unblocks B2/F5 without
   changing any existing consumer.
3. Record the resolution: `{ asOf, frameCloseTimes, lensWeights, engineVersion }` on the result.
   `engineVersion` is a constant string bumped per phase.

**May change:** nothing observable except new fields and a new `asOf` value that equals the old `at`.
**Must not change:** `score`, `verdict`, `conviction` for identical inputs.

**Gate to ship:** two runs with identical inputs and identical `now` are byte-identical
(`JSON.stringify` equal); a 2-week replay diff against pre-B1 is identical except the new fields.

**Rollback:** revert. The API contract is additive, so old consumers keep working with a revert at
any time.

---

## Phase B2 — Validity harness (no production change)

**Problem it closes:** 81 green mechanical assertions and zero predictive ones (F6).

**Build:** one script, suggested `scripts/bias/validity.mjs`, that takes a replay artifact directory
and emits a machine-readable report plus a human table:

| Metric | Definition | Current baseline |
|---|---|---|
| rank information | Spearman ρ(conviction, net R) with bootstrap CI | **0.004** pooled (n=2,637) |
| monotonicity | sign of mean R across 5-point buckets, n ≥ 100 | fails (70–74 < 65–69) |
| decile table | mean R and n per conviction decile | to be recorded |
| calibration | Brier score and reliability curve for `conviction/100` as a probability of a win | to be recorded |
| payoff geometry | win rate, avg win, avg loss, break-even WR per symbol | pooled 39.1 % vs 40.2 % |
| stability | share of trades whose model id differs from the highest-conviction candidate | to be recorded |

The Brier row is the important one nobody has computed: it turns "conviction is a probability" from
an assumption into a measured claim (it will score badly, which is the point — it is the baseline the
new gate must beat).

**Gate to ship:** the script reproduces the numbers in `02-findings.md` (ρ 0.004, geometry table)
from the committed artifacts.

**Rollback:** none needed; the phase touches no runtime code.

---

## Phase B3 — Calibrated gate in shadow

**Problem it closes:** the gate sorts by an uninformative label (F1/F3).

**Build (from [03-conviction-analysis.md](03-conviction-analysis.md) Option A):**

1. Feature extraction from the replay rows: session, model id, symbol, dealing-range position,
   HTF alignment, ATR percentile, `stability` agreement. Explicitly **exclude** conviction.
2. Fit isotonic regression (or Platt scaling) `P(win)` on data **before** a cut date; write the model
   as a versioned JSON table so production does not need a fitting runtime.
3. Compute `pGate = P(win)` for every candidate, store it in the candidate/trade row, and log the
   veto decision it *would* make with per-symbol thresholds `p* = avgLoss/(avgWin+avgLoss)`
   (pooled 0.402; GBPUSD 0.374; EURUSD 0.412).
4. **Do not enforce.** Shadow only.

**Gate to ship (shadow acceptance), all on the confirmation window 2025-07-01 → 2026-01-01, which
has not been replayed yet:**

- shadow-admitted population must beat the live population on mean R by ≥ 0.05 with a CI excluding 0;
- shadow-admitted trade count ≥ 300 on the primary symbol (statistical floor from the
  pre-registration, `docs/evidence/PRE_REGISTERED.md` gate 1);
- Brier score of `pGate` must be strictly better than `conviction/100` on the same rows;
- no single symbol contributes more than 60 % of the admitted population (guards against re-learning
  "Gold only" and calling it a model).

**If the gate fails:** stop. Ship B0/B1/B2 as the deliverable (they are pure risk reduction and
observability) and record the negative result. A negative result here is worth more than a shipped
unvalidated gate.

**Rollback:** delete the shadow log path — nothing is enforced.

---

## Phase B4 — Enforcement behind a per-symbol flag

**Build:** `gateMode: "conviction" | "shadow" | "probability"` in the stored config (`store.js`),
default `"conviction"`; per-symbol override map. `lib/autonomous/scanner.js:282-284` branches on it. Keep the old
path byte-identical when the mode is `"conviction"`.

**Cutover mechanics:** turn on `"shadow"` first, then `"probability"` for one symbol with the best
evidenced geometry (XAUUSD +6.3 pp edge), leaving the other three in `"conviction"` for at least two
weeks of live data. Compare live admitted populations, not just backtest.

**Gate to ship each symbol:** the shadow metrics from B3 hold **out of sample** on the live window,
and the live admitted population's mean R exceeds the mode-`"conviction"` population on the same
symbol over the same weeks.

**Rollback:** flip the flag back to `"conviction"` — one config value, no deploy. This is the reason
the flag exists; do not ship B4 without it.

---

## Phase B5 — Consistency, parity and CI

**Problem it closes:** Python divergence (F4), no CI (F6), temporary test (F10), duplicated constants
(F8, partly done in B0).

1. **Decide the Python brain's fate, explicitly.** Either implement the DBCC in
   `quant_service/core/brain.py` and add conviction fixtures to `test_bias_parity.py`, or mark it
   display-only and remove it from any decision path. Leaving two brains is not an option; pick one
   and write the decision in the docstring.
2. **CI job** (`.github/workflows/bias.yml`) that runs, on every PR touching `lib/bias/**`,
   `lib/autonomous/**` or `quant_service/**`:
   - `node bias-v4-test.mjs` (moved to `tests/bias/`, header corrected),
   - `node test_lens_ensemble_audit.mjs`, `node test_master_bias_brain.mjs`,
   - `python -m pytest quant_service/tests/test_bias_parity.py`,
   - `node scripts/bias/validity.mjs` and fail the job if ρ or the geometry table regresses beyond the
     recorded baseline.
3. **Baseline file** for the validity metrics, committed, bumped deliberately per phase.

**Gate to ship:** CI green on the PR that adds it, and the same commands green locally.

**Rollback:** remove the workflow file; the scripts remain usable by hand.

---

## Stop-and-ship rules

- Ship B0 and B1 together as soon as their replay diffs are identical. They are risk reduction and
  they cost nothing in strategy terms.
- Ship B2 as soon as it reproduces the committed numbers. It is the instrument everything else needs.
- **Do not ship B4** on shadow evidence alone if the confirmation window was used to choose the
  features. Choose features on discovery, name them in the pre-registration, then run confirmation
  once.
- If B3's confirmation run lands with a CI that includes zero, stop and write it up. The correct
  next move is then the exit geometry (avg win 1.39R vs 2R nominal, §4 of the conviction analysis),
  not another gate iteration.

---

## Risk register

| Risk | Phase | Mitigation |
|---|---|---|
| Fail-closed change stops all trading | B0 | the brain is present in every live path; if the bridge is down the scanner has no frames anyway — verify in staging before deploy |
| `scoreRaw` split drifts from `score` | B1 | assert `score == scoreRaw * contextAdj` within ±1 for 1,000 replayed grids |
| Calibration overfits the discovery window | B3 | feature choice pre-registered; single confirmation run; isotonic fitted on the earlier half only |
| Flag left in `"shadow"` and believed | B4 | shadow logs must be alarmed: if mode is `shadow` for > 14 days, raise an ops alert |
| Python service silently keeps old brain | B5 | delete the decision path, do not deprecate it |
