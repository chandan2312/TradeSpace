# Bias engine — test and validation plan

Goal: keep the 81 existing mechanical assertions, and add the two things the engine has never had —
**characterisation tests that pin today's behaviour** and **validity tests that fail when the output
stops predicting outcomes**.

Current state, verified in this tree on 2026-12-12:

- no `.github/workflows` (nothing runs automatically);
- `package.json` has no `test` script;
- 45 root `test_*.mjs` scripts, 16 importing `lib/bias`, run by hand;
- `bias-v4-test.mjs` → `ALL PASS`; `test_lens_ensemble_audit.mjs` → 8/8;
  `test_master_bias_brain.mjs` → 73/73;
- `quant_service/tests/` exists but there is no Python environment in this tree, so the parity suite
  was **not** run here.

---

## 1. Layer map — what to test where

| Layer | Module | What a test pins | Exists today |
|---|---|---|---|
| Frame intake | `data.js` | closed-bar rejection, dedupe, UTC, `[]` on failure | no |
| Lenses | `lenses.js` | weights, vote arithmetic, saturation, seeded stability | partial (`test_lens_ensemble_audit.mjs`) |
| Verdicts | `lib/bias/brain.js:423-608` | 11 verdicts map to the right branch and base constant | yes (73 asserts) |
| Calibration (DBCC) | `lib/bias/brain.js:620-793` | each of the 20 rules fires under the right flag, clamp at 35/95 | partial |
| Group pass | `lib/bias/engine.js:886` | category boost, currency strength, USD spillover, order independence | no |
| Gate | `lib/autonomous/scanner.js:270-284` | fail-closed behaviour, per-model thresholds | no |
| Parity | `quant_service/core/*` | JS ≡ Python on fixtures | exists, scope-limited (no extras, no DBCC) |
| Validity | whole chain | ρ, calibration, payoff geometry | **none** |

---

## 2. Characterisation tests to write *before* any behaviour change

These pin today's output so an upgrade can be proven non-regressive. All of them must pass on the
current code before phase B0 starts.

### 2.1 Determinism snapshot (the backbone)

- Build frames from a committed small fixture (2 weeks of XAUUSD M15/H1/H4, ~1,000 bars).
- Call `computeSymbolBias("XAUUSD", frames)` twice with the same injected `now` (after phase B1) and
  once before it (use a stub clock or compare with `at` stripped).
- Assert `JSON.stringify(strip(at, asOf))` is identical.
- Store the golden JSON next to the fixture; a diff is a **reviewable** change, not a crash.

### 2.2 Lens arithmetic

- `lensVote` with one lens at +100 and one at 0 must equal 74.07 % of the single-lens score
  (this is the current asymmetric-denominator result: `1.00 / 1.35`). Pin the number so a future
  normalisation (F7) is a deliberate, visible change.
- Assert the vote never exceeds ±100 for any combination.
- Assert `stability` with a fixed seed is reproducible and returns `null` below `|score| < 5`.

### 2.3 Verdict table

- One test per verdict: construct the minimal structures that satisfy it and assert both
  `verdict` and the base constant (40/50/65/75/80/84/88). `test_master_bias_brain.mjs` covers most;
  add the two `RANGE_*` verdicts and `EXHAUSTED_*` explicitly if missing.

### 2.4 DBCC rules (20 of them)

- For each of the 7 bonuses and 13 deductions: a case where the flag is present and one where it is
  absent, asserting the exact delta on `netConviction`.
- Two clamp tests: floor 35 and ceiling 95 (both are reachable — verify with a stacked-flag case).

### 2.5 Gate (new, critical)

- `brain` missing → veto `BIAS_UNAVAILABLE` and **no trade** (this is the phase B0 requirement).
- `brain.conviction = 0` → must **not** be treated as 70 (today `\|\|` makes it 70).
- per-model thresholds from `lib/autonomous/store.js:151-160` respected: 70 passes 8 models, fails
  `ote_continuation` (75) and `displacement_breakout` (78).

### 2.6 Frame intake

- A bar whose close time is in the future is rejected (`lib/bias/data.js:63`).
- Duplicate timestamps are deduped, output sorted ascending.
- Bridge failure returns `[]` and does not throw.
- Freshness: a frame older than `FRAME_SPEC[tf].ttl` is refreshed (fix the clock, no sleeps).

---

## 3. Metamorphic tests (cheap, catch real bugs)

| Transformation | Expected invariant |
|---|---|
| Multiply all prices (and pip size) by 10 | `score`, `verdict`, `conviction` unchanged (±1) |
| Shift all timestamps by exactly one week (same weekday/time-of-day) | only session-dependent fields may change; `verdict` must not flip for structural setups |
| Append a duplicate of the last bar | output unchanged |
| Remove the last bar | output may change but must not throw and must not produce `NaN` |
| Shuffle the `results` array passed to `aggregate` | each symbol's final values unchanged (this **fails today** if the category pass mutates scores — finding F5; fix the code, then enable the test) |
| Re-run with a warm vs cold `context`/`news` cache at the same `now` | identical output (after phase B1) |

The `aggregate` shuffle test is the one I expect to fail first. That is the point: it documents F5 as
a bug rather than an opinion.

---

## 4. Validity tests (the ones that matter)

A single script, `scripts/bias/validity.mjs`, run against a replay artifact directory
(`scripts/evidence/artifacts/discovery-cap10` today). It prints a table and writes JSON with:

1. **Rank information** — Spearman ρ(conviction, net R) + 2,000-sample bootstrap CI, per symbol and
   pooled.
2. **Monotonicity** — 5-point buckets with n ≥ 100; pass only if mean R is non-increasing from the
   lowest bucket to the highest.
3. **Calibration** — Brier score and a 10-bin reliability curve treating `conviction/100` as
   P(win), plus the same for the new `pGate` when it exists.
4. **Payoff geometry** — win rate, avg win, avg loss, break-even WR (`avgLoss/(avgWin+avgLoss)`) and
   the gap in percentage points. Current pooled baseline: 39.1 % vs 40.2 %, gap −1.0 pp.
5. **Sample adequacy** — n and the ρ this n can detect at 80 % power (ρ_min ≈ 2.8/√n; at n = 2,637
   that is ≈ 0.055). If the dataset cannot detect the effect the model claims, the test reports
   `insufficient` instead of pass/fail — that is not a failure, it is honesty about power.

Commit the emitted baseline as `docs/bias-engine/validity-baseline.json` and fail CI only on
**regression** beyond a stated tolerance (e.g. ρ dropping more than 0.02, geometry gap worsening more
than 0.5 pp). Baseline bumps are deliberate commits, not silent drift.

---

## 5. CI job

Suggested `.github/workflows/bias.yml`, triggered on PRs touching `lib/bias/**`,
`lib/autonomous/**`, `quant_service/**`, `scripts/evidence/**`:

```yaml
name: bias
on:
  pull_request:
    paths: ["lib/bias/**", "lib/autonomous/**", "quant_service/**", "scripts/evidence/**"]
  workflow_dispatch:
jobs:
  bias:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: "20", cache: npm }
      - run: npm ci
      - run: node bias-v4-test.mjs
      - run: node test_lens_ensemble_audit.mjs
      - run: node test_master_bias_brain.mjs
      - run: node scripts/bias/validity.mjs --dir docs/evidence/artifacts/cap10 --check docs/bias-engine/validity-baseline.json
  python-parity:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: quant_service } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.11" }
      - run: pip install -e . && pip install pytest
      - run: pytest tests/test_bias_parity.py tests/test_master_bias_brain.py
```

Notes for whoever adds this:

- The replay artifacts directory is git-ignored in the working tree, so the CI job needs the committed
  gate table (`docs/evidence/artifacts/cap10/REPORT.md`, `grid_model_symbol_session.csv`) or a small
  committed extract. Do not make CI depend on the 2,637-row trades CSVs unless they are committed
  deliberately — check size first.
- Keep the commands identical to what passes locally. Each `node` command above was run by hand in
  this tree and printed `ALL PASS` / `8/8` / `73/73`.
- The Python job was **not** validated here (no Python environment in this tree). Expect the parity
  job to fail on the DBCC gap until phase B5 decides it.

---

## 6. Fixtures

- One committed JSON per concern, small and named: `frames-xauusd-2w.json`,
  `bias-xauusd-golden.json`, `verdict-cases.json`, `dbcc-cases.json`.
- Build fixtures from the replay feed, never from live bridge data (live data changes under the test).
- Regenerate on purpose, review the diff, bump `engineVersion`. A snapshot that is regenerated
  casually is worse than no snapshot.

---

## 7. Performance budget

Not measured yet. Before phase B3, record on this machine:

- `computeSymbolBias` p50/p95 per symbol on 500 M15 bars,
- full bundle for 24 symbols (the API cap, `app/api/bias/route.js:17`),
- `aggregate` over 24 results.

Set the budget at p95 ≤ 1.5× today's number and fail CI if a change exceeds it. A calibrated gate adds
a table lookup — it must not add measurable latency.

---

## 8. Definition of done for a bias-engine change

A change is done when **all** of these are true:

1. The 81 existing assertions still pass unchanged.
2. Every new behaviour has a characterisation test committed **before** it (or in the same PR with the
   test listed first in the description).
3. `scripts/bias/validity.mjs` runs on the committed artifacts and its numbers are in the PR
   description.
4. CI is green, or the PR says which job was not runnable and why.
5. The phase gate in `04-upgrade-plan.md` is met, or the PR states which gate failed and that the
   phase is therefore not shipped.
6. Rollback is written in the PR body (revert commit, or the exact config flag to flip).

Do not edit, skip or relax an existing test to make a change pass. If a test contradicts a measured
finding, say so explicitly in the PR and change the test in its own commit with the reason.
