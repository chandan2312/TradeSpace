# Bias engine — analysis dossier

Prepared 2026-12-12 by the architect/reviewer pass. **No production code was changed.** Everything in
this folder is analysis, measurement and recommendation, for a separate implementing model to act on.

> **Path convention.** Every code path in these documents is **repository-relative** (the repository
> root is `R:\TradeSpace_Opus\TradeSpace_opus`, three levels above this folder as it currently sits at
> `.agents/docs/bias-engine`). To open a citation from inside this folder, prefix it with `../../../`.
> If the folder is moved to `<repo>/docs/bias-engine`, the prefix becomes `../../`.

## The one-sentence verdict

The bias engine is a well-built, heavily unit-tested **mechanical** system whose only trade-facing
output — `conviction` — has **no measurable predictive value** (Spearman ρ = 0.004 over 2,637 replayed
trades), and the pooled book sits **1.0 percentage point below its own break-even hit rate**; the next
upgrade is therefore a change of decision variable, not more labels or higher thresholds.

## Folder map

| File | What it is | Read it when |
|---|---|---|
| [01-system-map.md](01-system-map.md) | architecture, 22 modules, data flow, call graph, Python mirror, determinism | orienting yourself |
| [02-findings.md](02-findings.md) | 11 severity-ranked findings, each with `file:line` and evidence | deciding what to fix first |
| [03-conviction-analysis.md](03-conviction-analysis.md) | deep dive on the gate variable: construction, measured failure, economics, three replacement options | designing the gate |
| [04-upgrade-plan.md](04-upgrade-plan.md) | phases B0–B5, acceptance gates, preservation contract, rollback per phase, risk register | planning the work |
| [05-techniques-research.md](05-techniques-research.md) | calibration, meta-labelling, triple-barrier, regime detection, validation methodology, sizing | choosing the method |
| [06-test-and-validation-plan.md](06-test-and-validation-plan.md) | characterisation tests, metamorphic invariants, validity harness, CI job, definition of done | before touching code |

## The five numbers that carry the argument

| Number | What it means |
|---|---|
| **ρ = 0.004** (n = 2,637) | conviction does not rank outcomes — pooled, four symbols, 18 months |
| **39.1 % vs 40.2 %** | measured win rate vs break-even win rate from the engine's own payoff (1.39R win / 0.94R loss) |
| **37 distinct values** | conviction's resolution: 7 base constants plus 20 hand-weighted rules; 381 trades land on 76 |
| **8 of 10** | per-model conviction thresholds a fallback of 70 clears (`lib/autonomous/scanner.js:270` fails open) |
| **2,637** | trades available; ~3,140 are needed to detect ρ = 0.05 at 80 % power, so threshold tuning is unfalsifiable |

## Read order

1. This file.
2. `02-findings.md` — F1, F2, F4 first.
3. `03-conviction-analysis.md` §3–§4.
4. `04-upgrade-plan.md` — B0 → B5 in order.
5. `06-test-and-validation-plan.md` before the first commit.

## State of the world (read before changing anything)

**Tree analysed.** `R:\TradeSpace_Opus\TradeSpace_opus` (the working copy on this machine). It is
**not a git repository** — there is no `.git` at its root — and it has no `node_modules`, no Python
environment and no `.github/workflows`. All `file:line` citations refer to this tree.

**This folder is untracked.** It lives at `.agents/docs/bias-engine/`, outside any repository, because
that is the only writable location from this session. If the implementing model works in a real clone,
move these files into `docs/bias-engine/` there; the paths inside the documents are relative to the
repo root, so they stay valid.

**Divergence you must not trip over.** A separate branch copy
(`feature/entry-model-v2`, in the session work area) already contains two of the fixes described here:

| Finding | This tree (`R:`) | `feature/entry-model-v2` copy |
|---|---|---|
| F2 fail-open | `lib/autonomous/scanner.js:270` uses `\|\| 70` | uses `?? CONVICTION_FALLBACK` |
| F8 constants | inline per-model numbers in `lib/autonomous/store.js:151-160` | extracted to `lib/autonomous/thresholds.js` |

So F2 is **already fixed there** and unfixed here. Check which tree you are in before applying B0 —
do not double-fix and do not regress it.

**Evidence source.** Every measured number comes from the replay artifacts of the four-symbol run at
production capacity (`docs/evidence/artifacts/cap10`, 2,637 decided trades, window 2024-01-25 →
2025-07-01), plus the committed summaries under `docs/evidence/` in the branch copy. The confirmation
window (2025-07-01 → 2026-01-01) has **never been replayed** — it is still available for one
pre-registered test, which is the most valuable asset in this project.

## Decisions this dossier asks for

These are strategy calls, not code calls, so they are proposed rather than assumed:

1. **Which replacement for conviction** — Option A (calibrated probability, recommended), B (expected-R
   regression), or C (keep the label, use it only to pick the model). Trade-offs in
   `03-conviction-analysis.md` §5.
2. **Per-symbol gates or one global gate** — the evidence says per-symbol, because break-even differs
   (37.4 % GBPUSD vs 41.2 % EURUSD) and only XAUUSD clears its own (+6.3 pp).
3. **The Python brain** — implement the missing calibration layer, or remove it from every decision
   path. Leaving it as-is means backtests and production disagree by up to 20 rules' worth of points.
4. **Whether to spend the confirmation window** on the gate, or first on the exit geometry (avg win
   1.39R vs 2R nominal). The gap to profitability is 1.0 pp; a fix to either side closes it.

## Verified in this task

- **Citations:** 100 `file:line` references in these seven documents, across 10 distinct files, all
  resolve from the repo root (the file exists and the line is within EOF). Examples, printed and
  matched to the claim: `lib/autonomous/scanner.js:270` = `const macroConviction = Number(brain.conviction || 70);`,
  `lib/bias/engine.js:902` = `const boost = clamp(mean * 0.12, -8, 8);`, `lib/bias/brain.js:792` = the 35/95 clamp.
- **Content of each document checked against its own description:** 11 findings (`02`), 6 phases B0–B5
  (`04`), the six advertised techniques including calibration, meta-labelling, triple-barrier, regime
  detection, validation and sizing (`05`), 8 sections each in `01` and `06`.
- **Headline numbers recomputed from the replay artifacts** and matched to the text: n = 2,637,
  win rate 39.1 %, avg win 1.39R, avg loss 0.94R, break-even 40.2 %, gap −1.0 pp, pooled ρ 0.0041,
  per-symbol ρ 0.042 / 0.060 / −0.035 / 0.028.
- `node bias-v4-test.mjs` → `ALL PASS` (exit 0); `node test_lens_ensemble_audit.mjs` → 8/8 (exit 0);
  `node test_master_bias_brain.mjs` → `73 PASSED, 0 FAILED` (exit 0, reproducible: 21 consecutive runs).
- Counts: 22 bias modules / 8,711 lines; 45 root `test_*.mjs`; 16 importing `lib/bias`; 11 verdicts;
  7 bonuses + 13 deductions; clamp 35–95; 37 distinct conviction values; ρ values per symbol and pooled.
- The Python parity suite was **not** run (no Python environment in this tree).

## Not verified

- External literature citations (author/title only) — no general web access from this machine; open
  the sources before quoting them.
- Runtime performance numbers — no benchmark was run; `06-test-and-validation-plan.md` §7 specifies it.
- Live trading behaviour — no live capture was compared against a replay.

## How to regenerate the headline numbers

**Where the harness lives.** This `R:` tree has no `scripts/evidence/` directory — the replay harness
was built on the `feature/entry-model-v2` working copy, and the artifacts quoted here are in that
copy at `scripts/evidence/artifacts/discovery-cap10/` (four `trades_<SYMBOL>.csv` files) plus
`docs/evidence/artifacts/cap10/{summary.json,REPORT.md}`.

From that tree:

```bash
node scripts/evidence/analyze.mjs --dir scripts/evidence/artifacts/discovery-cap10 --out docs/evidence/artifacts/cap10
```

Then recompute ρ, buckets and payoff geometry from `discovery-cap10/trades_<SYMBOL>.csv` (columns
`conviction`, `r_net`, `model_id`, `session`). Every figure in the five-number table and in
`02-findings.md` was recomputed that way from those four CSV files on 2026-12-12: 2,637 rows,
pooled ρ 0.0041, 37 distinct conviction values in 59–95, and 39.1 % / 1.39R / 0.94R / 40.2 %.
