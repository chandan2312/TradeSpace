# C01 · A proper scoring system for the bias engine

**Subject:** the number that gates trades. **Status:** proposal, with the diagnosis measured and the remedy specified.
**Depends on:** [M17](../micros/m17-lenses.md), [M18](../micros/m18-brain.md), [M19](../micros/m19-engine.md).

## Abstract

The engine computes a scalar in [-100, 100], maps it to one of eleven verdicts, assigns each verdict a constant
conviction, clamps the aggregate to [35, 95], and lets `../../../../../lib/autonomous/scanner.js:270` gate on `conviction > threshold` with a
fail-open fallback of 70. Over 2,637 replayed trades on four symbols this scalar has a Spearman ρ of **0.004**
(CI −0.034..0.042) with realised R — indistinguishable from zero — while the book sits **1.0 pp below its own break-even**
(39.1 % win rate against 40.2 % required, because the average win is 1.39R and the average loss 0.94R).

This paper argues that the cause is structural rather than a matter of tuning: the engine has a *heuristic index*, not
a *score*, because nothing in the pipeline defines what the number should predict. It then specifies a score that does:
a calibrated probability of the trade's outcome, converted to expected R, gated on expected R.

## 1. What the current number actually is

Five transformations stand between evidence and gate:

| Stage | Where | Transform | Property |
|---|---|---|---|
| 1 | `../../../../../lib/bias/engine.js:52-780` | drivers with literal weights → 8 lens scores in [-100, 100] | additive, unbounded input |
| 2 | `../../../../../lib/bias/lenses.js:109-146` | `final = Σ(score·wt) / Σ(wt·(0.35 + 0.65·|score|/100))` | **not a weighted mean** |
| 3 | `../../../../../lib/bias/engine.js:744-758` | × 0.78 per applicable exhaustion damp | discontinuous |
| 4 | `../../../../../lib/bias/engine.js:1029` | `conviction = clamp(round(w), 35, 95)` | floor/ceiling |
| 5 | `../../../../../lib/bias/brain.js:424-591` | verdict → one of six base constants (40/65/75/80/84/88) | **ordinal → cardinal** |

Stage 2 is the one nobody would guess. For a single active lens the expression collapses to

```
final = s / (0.35 + 0.65·|s|/100)         s = lens score
```

which maps 10 → 24, 30 → 55, 50 → 74, 100 → 100. The curve is strongly convex below 40 and saturates above 80. It exists
to stop a zero-scoring lens from dragging the vote to the middle (the source comment calls this the "Intra-Lens Deadlock
correction"), and it succeeds at that — at the cost of reporting weak evidence as moderate evidence everywhere.

Stage 5 then discards whatever magnitude survived: two `STRONG_BULLISH_EXPANSION` theses with six agreeing drivers and
with one are both 84.

## 2. Why ρ ≈ 0 is the expected outcome

Three independent reasons, each sufficient:

**R1 · The variable is nearly constant.** The observable range after stages 4-5 is six base values (40/65/75/80/84/88)
spread across eleven verdicts, and the replay shows 37 distinct values between 59 and 95 with **381 trades on the single
value 76**. A variable with that little entropy cannot rank 2,637 trades, whatever the underlying model's skill.

**R2 · Nothing in the pipeline is fitted to an outcome.** Every weight is a literal a human chose. Base lens weights,
driver weights (3-18), fitness factors, dampeners, the 0.35 deadlock floor, the [35, 95] clamp — all priors. A prior can
be a good prior; it cannot be *calibrated* without ever being compared to results.

**R3 · The scale is not monotone in profitability, only in agreement.** Conviction rises with driver agreement. Profit
rises with payoff asymmetry, which depends on entry geometry (where in the dealing range the trade starts) and the exit
plan, not on how many lenses agree. Agreement and expected R are correlated only weakly, and the correlation is
*negative* at range extremes — which is exactly where the exhaustion dampener fires (and only above score +10).

## 3. What a proper score must do

A score for position-taking must satisfy four properties. Today's number satisfies only the third, weakly.

| Property | Definition | Test | Current |
|---|---|---|---|
| **Calibration** | among events scored *p*, the win rate is *p* | reliability curve, ECE | not attempted |
| **Discrimination** | higher score ⇒ higher win rate, monotonically | AUC, Somers' D | ρ = 0.004 |
| **Strict propriety** | the score is optimised only by reporting the truth | Brier, log loss | not applicable (no probability) |
| **Economic utility** | the gate maximises realised R, not accuracy | mean R above vs below gate | gate at 70 is arbitrary |

Note that calibration and discrimination are *different* failures with different fixes. A score can rank perfectly and
still be 20 points too optimistic (calibration only), or be perfectly calibrated in aggregate and rank randomly
(discrimination only). The engine has the second problem, and no mechanism to detect either.

## 4. The proposed score: probability → expected R

### Stage A — keep the lenses, drop the scalar

`lensFitness` already produces eight bounded, meaningful features plus context. Emit them as a vector, not a vote:

```
x = [ s_structure, s_liquidity, s_reversal, s_fvg, s_ob, s_sr, s_volume, s_flow,
      agreement, completeness, dampMult, groupDir, regimeCode, posD1, posH4, atrRatio ]
```

Sixteen numbers, all already computed. Nothing new is measured; only the aggregation changes.

### Stage B — a two-head model

```
p_win  = σ(β·φ(x))                        # logistic, φ = monotone features + interactions
E[R]   = p_win·avgWinR − (1 − p_win)·avgLossR
```

`avgWinR` and `avgLossR` are not constants: the TP cascade in `lib/autonomous/tpCascadingEngine.js` defines the payoff
shape, so the model can be `p_win` alone if the exit plan is fixed, or a two-head model (win probability × expected
payoff) if it is not. Start with one head and a fixed exit plan; add the second only when the exit plan varies.

### Stage C — calibration, out of sample

Fit on a time-ordered split (never random): train 2024-04 → 2025-04, calibrate 2025-04 → 2025-08, test 2025-08 → 2025-12.
Apply isotonic regression on the calibration fold. Report the reliability curve, not just AUC.

### Stage D — gate on economics

```
trade if E[R] ≥ c          where c = 0.0 for a flat book, or the cost-adjusted threshold (spread + slippage in R)
```

and keep conviction as a *display* field, explicitly labelled as a heuristic index.

## 5. Acceptance gates (pre-registered)

These are the numbers a change must beat to enter `main`. They are deliberately conservative because 2,637 trades across
four symbols is a small, correlated sample: the effective independent count is closer to the number of *regimes*
(~40-60), not the number of trades.

| Gate | Metric | Pass |
|---|---|---|
| G1 | AUC of `p_win` on the test fold | ≥ 0.55 |
| G2 | ECE on the calibration fold | ≤ 0.05 |
| G3 | Spearman ρ(score, R) on test | ≥ 0.08, CI excluding 0 |
| G4 | Mean R per trade above the gate | ≥ +0.05R |
| G5 | Max drawdown | ≤ 40R (vs 179.6R measured for the current gate) |
| G6 | Stability of G1-G4 across the four symbols | no symbol flips sign |

G1 at 0.55 is a low bar on purpose. If a 16-feature model cannot clear 0.55 on 17 months of data, the features do not
contain the signal — which is itself a decisive, valuable result.

## 6. Migration and rollback

1. **Add, do not replace.** Compute `x`, store `p_win` and `E[R]` alongside `conviction`. Zero behaviour change.
2. **Shadow-gate.** Run the existing gate and the new gate in parallel on live scans; log both decisions. No orders.
3. **Switch the gate** behind an env flag (`BIAS_GATE=er`), with `conviction` still emitted for the UI.
4. **Rollback** is the flag: `BIAS_GATE=conviction` restores today's behaviour exactly, since nothing was removed.

## 7. What must be preserved exactly

- The eleven verdict strings (UI and scanner depend on them).
- `conviction` as a field, with today's values, until the cutover.
- The fail-*closed* fix: whatever the gate, a missing brain must not score 70 (`../../../../../lib/autonomous/scanner.js:270`).

## 8. Traps to avoid

- **Label leakage.** The label must be the trade's realised R under the exit plan, evaluated at entry time with no
  knowledge of the exit bar. Any feature computed from bars after entry is a leak.
- **Non-stationarity.** Gold's 2025 regime is not 2024's. Time-ordered splits and per-symbol reporting, never pooled-only.
- **Multiple testing.** Every variant tried must be logged; with 20 variants tried, an AUC of 0.55 on one is noise. The
  pre-registration in `../06-test-and-validation-plan.md` exists for this reason.
- **Optimising accuracy.** A model that predicts "win" for the 40 % of setups that win is useless; the objective is
  realised R at the gate, not classification accuracy.
