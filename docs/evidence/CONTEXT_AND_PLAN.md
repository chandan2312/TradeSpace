# TradeSpace — Bias Engine v2 + Entry Layer v2: context and plan

**Purpose of this file.** Handoff so a fresh conversation (or a teammate) can continue without re-deriving anything. It records what is on this branch, what the measurements showed, the audit of the entry layer, the agreed plan, and what is still open. Every line reference was checked against this branch when the file was written; all paths are relative to the repository root.

- Branch: `feature/bias-engine-v2`, cut from `main` (`dcf45b4`).
- Branch head when this file was written: `9c7be72` — `feat(bias): adaptive control kernel and micros upgrade (v2)`.
- `main` and `chandan2312/TradeSpace_DEV` are untouched. Merge only through a PR after every gate below passes.
- Commit `9c7be72` touches 12 files (+873/−151): the 10 upgraded `lib/bias/*` micros, the new `lib/bias/adaptive.js`, and `test_adaptive_kernel.mjs`. This file is a separate documentation commit on top.

---

## 1. What is already built (bias engine v2)

`lib/bias/adaptive.js` (151 lines) is the new control kernel. It adds causal ATR, volatility regime, efficiency ratio, adaptive legs, signal decay and conviction — all computed only from closed bars, no lookahead. The upgraded micros consume it, so the bias engine now scales its own windows and thresholds with the tape instead of using fixed constants:

- `lib/bias/structure.js`, `lib/bias/reversals.js`, `lib/bias/liquidity.js`, `lib/bias/ranges.js`, `lib/bias/retracement.js`, `lib/bias/institutional.js`, `lib/bias/volume.js`, `lib/bias/lenses.js`, `lib/bias/playbook.js`, `lib/bias/engine.js`, `lib/bias/adaptive.js`.
- Tests: `test_adaptive_kernel.mjs` (270 lines, 8 groups) plus `bias-v4-test.mjs`, `test_reversals_audit.mjs`, `test_zones_audit.mjs`, `test_liquidity_audit.mjs`, `test_htf_liquidity_audit.mjs`, `test_ranges_audit.mjs`, `test_noise_immune_dealing_range.mjs`, `test_retracement_engine.mjs`, `test_institutional_audit.mjs`, `test_lens_ensemble_audit.mjs`, `test_master_bias_brain.mjs` — 12 suites, all green on the branch head.

Two real defects were fixed during the QA pass: `sessionVolRatio` returned null on every call because the session key was an object rather than an id (`lib/bias/volume.js:159`), and a stale comment claimed behaviour the code no longer had (`lib/bias/adaptive.js:53`).

### Measured effect (walk-forward replay, XAUUSD only)

Both engines, same rule, same bars: 2024-01-25 → 2025-12-31 (519 days, 706k M1 bars) plus a 2026-02-25 → 05-26 slice (86.8k bars). Rule: playbook sweep setup + bias alignment (|score| ≥ 20), entry at next M1 open, SL beyond the swept pool + 0.25·ATR15, 2R target, one position at a time, 0.30 spread.

| | baseline | upgraded | delta |
|---|---|---|---|
| trades (2 yr) | 478 | 513 | +7.3% |
| win rate | 55.2% | 54.0% | −1.2 pp |
| net R | 265.2 | 268.6 | +1.3% |
| avg R/trade | 0.555 | 0.524 | −0.031 |
| profit factor | 2.23 | 2.13 | −0.10 |
| max drawdown | 7.9R | 10.2R | +2.3R |

Reading: the upgrade bought a **better-described** trade, not better P&L. 51 of 56 per-tape outputs differ, but net result is flat (avg-R Welch 95% CI −0.149 to +0.212R; bootstrap −0.216 to +0.160R; year by year the sign flips). The genuinely new capability is that **conviction became a monotone ranking axis**: <0.6 → 0.374R, 0.6–0.7 → 0.493R, ≥0.7 → 0.798R (95 trades, PF 3.20, maxDD 3.2R) over 513 trades. Nothing in the execution path consumes that axis yet — which is exactly what the entry-layer plan below is for.

---

## 2. Entry layer today — audit findings

Ten models in `lib/autonomous/models.js`, each a strict causal detector, funnelling through one scorer (`makeCandidate`, `lib/autonomous/models.js:292`) → arbitration (`evaluateAllEntryModels`, `lib/autonomous/models.js:1402`) → a second scorer (`lib/autonomous/entryDecisionEngine.js:811`) → the scanner gate (`lib/autonomous/scanner.js:283`).

| model | detect at | fires on |
|---|---|---|
| ICT 2022 | `lib/autonomous/models.js:539` | sweep + displaced MSS + FVG CE |
| turtle soup | `lib/autonomous/models.js:699` | raid window in absolute pips |
| breaker block | `lib/autonomous/models.js:729` | failed OB + displacement |
| OTE continuation | `lib/autonomous/models.js:864` | 0.618–0.786 pocket |
| silver bullet | `lib/autonomous/models.js:949` | time window + FVG |
| displacement breakout | `lib/autonomous/models.js:990` | momentum bar + close |
| judas swing | `lib/autonomous/models.js:1092` | raid + reversal displacement |
| SMT sweep | `lib/autonomous/models.js:1175` | correlated divergence |
| FVG rejection | `lib/autonomous/models.js:1256` | FVG + rejection body |
| PO3 daily cycle | `lib/autonomous/models.js:1323` | daily open + expansion |

The detectors are sound and causal. The failure is that they are **blind and self-scoring**:

1. **Conviction is a gate, never a rank or a size.** `lib/autonomous/scanner.js:283` compares brain conviction to `minConviction` and nothing else consumes it. `stagedLevel.conviction` is overwritten with the macro number at `lib/autonomous/scanner.js:275`, so the model's own read never exists downstream.
2. **The grade axis is inverted and it gates.** `lib/autonomous/entryDecisionEngine.js:831` bands zone score into A+/A/B/C. At equal conviction ≥0.65: grade A earned 0.375R (n=46), grade B 0.689R (n=198). The same heuristics feed `evaluateModelFitness` (`lib/autonomous/entryDecisionEngine.js:300`), so the layer systematically prefers the worse half.
3. **Scores saturate and points are free.** Positive components clamp to [10,100] (`lib/autonomous/models.js:458`); displacement scores 14 with no displacement (`:361`), killzone gives 10 for merely not being a dead zone (`:375`), retracement gives 10 with no data (`:364`). An unremarkable setup lands near 60–80 before penalties, against a `minConfluence` of 70 in the model threshold table (`lib/autonomous/store.js:151`). The confluence gate is mostly a baseline-points test.
4. **Two uncalibrated 100-point scores are averaged.** Evidence is scored once at `lib/autonomous/models.js:347` and again at `lib/autonomous/entryDecisionEngine.js:811` with overlapping inputs; `:836` returns their mean. Double counting, and neither scale was ever fit to outcomes.
5. **Nothing scales with volatility.** Raid eligibility is a per-category pip window (`lib/autonomous/models.js:494` region: FX 2–35, metal 5–120), model age is a flat 14 bars (`:562` and six further sites), staleness is a bar count, spread tolerance is a fixed 0.12 of risk (`:433`). Compressed tape → turtle soup cannot fire; expansion → fires on noise. `lib/bias/adaptive.js` exists but no `lib/autonomous/*` file imports it.
6. **The models use a fraction of the bias engine.** They read `brain.dealingRange`, `smtEvidence`, `retracement`, `macroDir`, `htfLiquidity.pools` and the verdict string. Never used: volume lens (session-normalised volume, absorption, signed delta), raid conviction, reversal/structure quality grades, ranges grade, lens ensemble.
7. **Nine of ten models run on one hardcoded timeframe.** The M5 bifurcation path (`lib/autonomous/models.js:1447`) evaluates only `ict_2022`, `breaker_block`, `judas_swing`, and only with a verified HTF sweep anchor and a non-scalp, non-swing scenario.
8. **No direction when the market is neutral.** `lib/autonomous/models.js:1403` returns `null` unless `dir` is ±1, and `dir` is `brain.macroDir`. Ranging regimes produce zero candidates instead of range-extreme fades.
9. **Entry price is a binary choice.** `selectBestEntryCandidate` (`lib/autonomous/models.js:520`) picks proximal or distal purely on whether RR still clears `minRR`. No fill probability, time-to-touch, cost or limit expiry.
10. **Nothing learns.** `lib/journal` records outcomes, but no expectancy table per model × regime × session exists. Thresholds are hand-picked constants with no versioning or shadow mode.
11. **Bugs and drift to fix in passing.** `brain.conviction || 70` fails open on conviction 0 (`lib/autonomous/scanner.js:270`); `symbolUnits` exists twice with different return shapes (`lib/autonomous/models.js:49`, `lib/autonomous/entryDecisionEngine.js:14`); `BREAKDOWN_WEIGHTS` is exported and never applied while real weights sit inline (`lib/autonomous/models.js:25`); retracement-grade parsing is triplicated (`lib/autonomous/models.js:366`, `lib/autonomous/scanner.js:109`, `lib/autonomous/entryDecisionEngine.js:497`); the retracement lookup hardcodes M15 for every candidate (`lib/autonomous/models.js:363`); TP ladder labels say 40%/70% while sending 0.5/0.3 (`lib/autonomous/tpCascadingEngine.js:420`).

Config note: `lib/autonomous/store.js:21` sets `minConviction: 75` in `DEFAULT_AUTONOMOUS_CONFIG` (documented range 50–95). The audited working copy read 60 at the same line, most likely a live Mongo-saved config overriding the default — **read the effective runtime config, not just the code default, before measuring anything.**

---

## 3. Pre-registration rules (no guesswork, no overfitting, no cherry-picking)

1. **Frozen data windows.** Discovery = 2024-01-25 → 2025-06-30 (all tuning happens here only). Confirmation = 2025-07-01 → 2025-12-31 (not looked at during design). The 2026 slice stays untouched as a final audit. A hypothesis changed after seeing confirmation results counts as new and must be re-tested on the untouched slice.
2. **Hypotheses written before the runs.** Before any measurement, `docs/evidence/PRE_REGISTERED.md` records per planned change: the claim, the exact metric, the pass/fail number, and the file it will modify. Commit it before pulling new data.
3. **Report everything, not winners.** All 10 models × all sessions × both directions, including the ones that look bad. With ~20+ comparisons, control family-wise error (Benjamini–Hochberg) and state the test count.
4. **Effect sizes with uncertainty.** A change ships only with a bootstrap 95% CI excluding null on discovery **and** the same direction holding on confirmation. Point estimates alone never justify a change.
5. **Balance gates (hard constraint from the user).** Do not keep a change if: trade count falls below 400/2yr on the replay, net R regresses beyond its CI, PF drops, or conviction→R monotonicity breaks. **Weak setups get smaller, not filtered out.**
6. **Determinism.** Every replay run must be byte-identical on repeat. Hard gate.

---

## 4. Evidence to collect, per planned change

| # | Claim | Data to collect | Ship gate |
|---|---|---|---|
| 1 | Conviction should rank and size, not just gate | Per-trade conviction vs realised R on the 478+513 replay | Spearman ρ>0 with CI excluding 0; tercile returns monotone |
| 2 | Grade A+/B bands inverted | R by grade per model; bands re-derived from the R curve | New bands monotone in discovery AND confirmation |
| 3 | Scores saturate / free points | Component score distributions, p10–p90 span, clamp pile-up; zero-free-points ablation | Span ≥50 pts; ablation does not reduce net R beyond CI |
| 4 | Two uncalibrated scores averaged | Correlation of the two scores; single-score vs mean ablation | No PF/net-R regression beyond CI |
| 5 | Nothing scales with volatility | ATR percentile vs per-model hit rate; adaptive windows (k×ATR) fitted on discovery only | Adaptive windows beat fixed on confirmation |
| 6 | Bias micros unused by the entry layer | One-at-a-time feature additions (volume lens, reversal quality, ranges grade) with ΔPF per feature | Each feature's ΔPF CI > 0; failures stay out |
| 7 | 7 of 10 models never see M5 | Shadow-run those 7 on the M5 path; hypothetical fills vs M15-only | Measured edge exists before any wiring |
| 8 | No neutral-regime behaviour | Range-tape detection vs hypothetical range-extreme fades | Positive expectancy with CI before adding candidates |
| 9 | Binary entry-price choice | M1 touch/fill-probability curves; proximal vs distal EV including spread | Fill-prob model beats a coin-flip baseline |
| 10 | Nothing learns | Journal outcomes per model × regime × session; minimum n=30 per cell before any cell may gate | Walk-forward backtest of the table itself |

Bug fixes (conviction-0 fail-open, duplicate `symbolUnits`, dead `BREAKDOWN_WEIGHTS`, TP label drift) ship as plain fixes with replay-diff proof — no statistical gate, but their effect is still measured and reported, not hidden.

---

## 5. Implementation plan

**Phase A — stop the bleed (most P&L per line changed)**
1. `lib/autonomous/models.js`, `lib/autonomous/scanner.js` — rank candidates by expected edge instead of the blended score: order `evaluateAllEntryModels` output on conviction × weighted RR × fill probability. Keep the gate, add three size tiers (<0.65, 0.65–0.75, ≥0.75) so weak setups shrink instead of vanishing. Check: replay trade count ≥300, net R ≥265, max DD ≤10R, conviction monotonicity preserved.
2. `lib/autonomous/entryDecisionEngine.js:831` — re-derive A+/A/B/C bands from the realised R-per-band curve and stop any gate reading the letter (gate on zone score). Check: R by grade monotone on the replay.
3. `lib/autonomous/models.js:361` and `lib/autonomous/entryDecisionEngine.js:836` — remove free points (no displacement means zero), remove the clamp pile-up at 100, replace the mean of two scores with one calibrated score, keep the other as a diagnostic field. Check: score p10–p90 span ≥50 points, no pile-up at the clamp.
4. `lib/autonomous/entryDecisionEngine.js:300` — make fitness earn its 20 points: remove constants (`silver_bullet` is always 20), remove overlap with the location score, drop the unused `dir` parameter.

**Phase B — make each model regime-aware**
5. `lib/autonomous/models.js` — import `lib/bias/adaptive.js` and replace the pip windows (`:494`), the flat 14-bar age (`:562`), bar-count staleness and the fixed spread ratio (`:433`) with regime-scaled values. Check: per-model fire count within ±30% of baseline across low/normal/high volatility tapes.
6. `lib/autonomous/models.js`, `lib/autonomous/entryDecisionEngine.js` — feed the ignored micros into fitness as 0–1 multipliers: volume (session-normalised, absorption, delta), raid conviction, reversal and structure quality, ranges grade, lens ensemble. Per-model requirements (turtle soup needs raid conviction; FVG rejection needs absorption). Check: each model's hit rate improves or holds.
7. `lib/autonomous/models.js:363` — look up retracement on the candidate's own timeframe, not M15.
8. `lib/autonomous/models.js:1403` — let direction-agnostic models (turtle soup, SMT, PO3) fire when `macroDir` is neutral, sized down and tagged counter-trend. Check: ranged tapes produce candidates and the counter-trend cohort's R is not negative.
9. `lib/autonomous/models.js:1447` — M5 confirmation pairing for all ten models instead of three.

**Phase C — entry intelligence**
10. `lib/autonomous/models.js:520` — expected-value price selector: fill probability as a function of distance in ATR × E[R | fill] − cost, plus limit expiry. Check: fill rate and avg R both improve.
11. `lib/journal` into `lib/autonomous/store.js:151` — per-model × regime × session expectancy table, versioned, shadow-run before it may gate.
12. `lib/autonomous/tpCascadingEngine.js:420` — ladder fractions from model and regime instead of fixed 0.5/0.3/0.2.

**Phase D — hygiene**
13. Nullish fix at `lib/autonomous/scanner.js:270`; one `symbolUnits`; delete `BREAKDOWN_WEIGHTS`; one retracement-grade parser; correct the milestone labels.
14. Threshold registry with named constants and range validation (same pattern as `lib/autonomous/store.js:295`) so no more inline 0.12 / 14 / 10.

Decisions already made: the candidate object contract stays as-is — add `conviction`, `fillProb`, `edge` fields, rename nothing; thresholds live in the registry as the engine's single token layer; grades remain reporting fields, not gates. Finished means the replay gate passes on the same tapes, no model is silenced, and every changed band has a unit test.

---

## 6. Status and open items

- Bias engine v2: **done and on this branch** (12 files, committed at `9c7be72`). 12 of the 13 bias suites are green on this branch head (list in section 7); the 13th, `scripts/test_step_bias.mjs`, cannot run without `quant_service/data/*.json`, which is not in the repository.
- Entry layer v2: **not started.** No file under `lib/autonomous/` has been modified. `PRE_REGISTERED.md` has not been written yet.
- First three actions for the next run: (a) write and commit `docs/evidence/PRE_REGISTERED.md` from section 4, (b) rebuild and re-verify the replay harness (see below), (c) run the evidence scripts that fill section 4 — no entry-layer code changes until the gates answer.
- Open: the replay harness is **not in this repository**. It lived at `/tmp/bt` (`prep2.py`, `run.mjs`, `analyze.mjs`) with data at `/tmp/btdata/XAU_M1.csv`. Both are ephemeral and gone in a new session; they must be rebuilt. Data sources used: [Gold M1 2020-2025](https://github.com/parshant65-lang/Gold-XAUUSD-1m-2020-2025-Historical-Data) and [xauusd-data 2026](https://github.com/Sai310421/xauusd-data) (the latter is mid-quote, for strategy comparison rather than deployment numbers). No candle data exists in the repo tree.
- Open: every claim in section 1's numbers is XAUUSD only — one instrument, one cost model, one setup family. Multi-asset (EURUSD/GBPUSD/USDJPY/NAS100) is unmeasured.
- Open: the full scanner + brain path is untested against data — it needs M5/SMT/news frames, which the M1-only replay does not supply. The `WAIT_FOR_15M_TRIGGER` veto makes it unusable on M15-only data.
- Not verified: whether the live runtime config overrides `minConviction` / `minConfluence` from Mongo.

## 7. How to check the branch

```bash
cd TradeSpace_opus
node --check lib/bias/adaptive.js                          # syntax gate on changed bias files
node bias-v4-test.mjs                                      # core bias suite
node test_adaptive_kernel.mjs                              # adaptive kernel, 8 groups
node test_reversals_audit.mjs                              # + zones, liquidity, htf_liquidity, ranges,
node test_noise_immune_dealing_range.mjs                   #   retracement, institutional, lens_ensemble,
node test_master_bias_brain.mjs                            #   master_bias_brain
node scripts/test_step_bias.mjs                            # needs quant_service/data/*.json (not in repo)
```

Per `AGENTS.md:51`, do not run `npm run build` or `npm run dev` autonomously — the project owner handles builds and the dev server.

## 8. Assumptions carried in this document

- "Balanced" means gates become multipliers and ranking keys wherever possible, never new hard cuts.
- The 0.30 round-trip spread and fixed 2R target are replay assumptions, not broker reality; absolute R levels are optimistic and not forecasts.
- Bias score strength (|score| 20 → 70+) does **not** rank outcomes (0.52–0.58R flat), so alignment is a switch, not a size knob. Conviction is the size knob.
