# C08 · The smart layer: what "smart" should mean, and the guardrails that keep it honest

**Subject:** the meta-controller above the score — calibration, allocation, governance and drift. **Depends on:**
[C01](c01-scoring-system.md), [C02](c02-regime-and-adaptivity.md), [C05](c05-variants.md).

## Abstract

The engine is *ruleful*: 22 modules of hand-specified geometry with hand-picked weights. It is not *smart* in any
operational sense — nothing in it learns from outcomes, nothing measures whether its own confidence was justified, and
nothing reallocates authority when a lens stops working. This paper defines four capabilities that would make it smart,
specifies each with the smallest sufficient mechanism, and — more importantly — specifies the guardrails, because a
self-adjusting gate on 2,600 trades is a machine for manufacturing false confidence.

## 1. Four capabilities, and where the engine stands

| Capability | Question | Mechanism | Current |
|---|---|---|---|
| **Sense** | what is happening? | the 22 modules | strong |
| **Anticipate** | what is the outcome distribution? | calibrated probability → expected R | absent ([C01](c01-scoring-system.md)) |
| **Allocate** | how much authority per lens/regime? | shrinkage tables, then bandits | absent (literals) |
| **Govern** | how much risk, and when to stop? | drift detection, drawdown governor, kill switch | absent |

The engine is excellent at Sense and has nothing for the other three. That asymmetry is why the trading layer currently
compensates with a hard threshold on a heuristic number.

## 2. Anticipate — meta-labelling

The primary model already exists: it is the eleven-verdict ladder. Do not replace it. Put a second, small model beside it:

```
label      y = 1 if realised R > 0 under the fixed exit plan, else 0
features   x = 16 numbers from [C01](c01-scoring-system.md) §4 Stage A
meta model p = σ(β·φ(x))     φ = standardised features + three interactions
                               (reversal×loc, sweep×session, mss×regime)
```

Why a second model rather than a bigger first one: the first is an *interpretable prior* that a human can audit, and the
second is the only part that is fitted. Keeping them separate means the fitted part can be switched off without losing
the engine.

**Interaction budget:** three interactions, chosen a priori from the micro papers' findings, not searched. Every
interaction searched is a test, and there is only enough data for a handful ([C05](c05-variants.md) §3).

## 3. Allocate — from shrinkage to bandits

**Step 1 (do this first): shrinkage.** `w[lens][regime] = λ·ŵ[lens][regime] + (1−λ)·w_global`, `λ = n/(n+100)`. This is
not learning — it is a weighted average with a sample-size-aware weight, and it cannot run away because `λ ≤ 1` and the
global weight is fixed. It is also the honest way to answer "does the reversal lens really matter more in compression?"

**Step 2 (only if step 1 pays): Thompson sampling over lenses within a regime cell.** Each lens becomes an arm whose
reward is the R it would have contributed. Priors come from the current base weights, so day one behaviour is unchanged.
Constraints that make this safe:

- **Minimum-pull floor:** every lens is pulled at least 5 % of the time, so a lens cannot be starved by an early run of
  bad luck.
- **Reward smoothing:** reward is R over a 20-trade window, not per trade. Single-trade bandits converge on noise.
- **Freeze window:** arms freeze for 90 days after convergence; re-opening requires a drift alert (§5).

## 4. Govern — calibration monitoring and a kill switch

**Rolling calibration.** Maintain the last 200 closed trades with their `p_win` and outcome. Compute the reliability
curve. If ECE > 0.10, shrink `p_win` toward the base rate (`p' = 0.5·p + 0.5·baseRate`) until ECE ≤ 0.10. This is a
governor, not a refit: it cannot improve the model, only stop it from being confidently wrong.

**Drawdown governor.** Track R-drawdown from peak. At −20R, halve size; at −40R, stop new entries and require human
review. The measured worst case for the current gate is **179.6R**, so these thresholds are not hypothetical — they are
inside the observed distribution.

**Kill switch.** Three independent triggers, any of which stops trading: (a) drawdown governor at −40R, (b) 20
consecutive losses, (c) the feed reporting `completeness < 0.75` for a full session (a data problem, not a market one).

## 5. Drift detection, with a threshold that means something

Three monitors, each cheap:

| Monitor | Statistic | Alert |
|---|---|---|
| Feature drift | PSI on the 16 features vs the training distribution | PSI > 0.25 on ≥ 3 features |
| Outcome drift | rolling 100-trade hit rate vs calibrated `p` | z < −2 |
| Structural drift | share of trades whose verdict is `RANGE_EQUILIBRIUM_CHOP` or whose `completeness < 1` | > 30 % of a week |

On alert: **degrade, do not adapt.** Fall back to prior weights and base-rate probability, page a human, and keep
logging. Automatic re-fitting on a drift alert is how a model chases a regime change into a hole.

## 6. The sample-size reality that constrains all of this

To distinguish AUC 0.55 from 0.50 at 80 % power you need roughly **1,500 events per class**. The replay gives 2,637
trades total across four symbols — about 1,030 winners — and those are *correlated* (clustered by regime), so the
effective count is lower still. Consequences:

- A 16-feature model with 3 interactions is at the edge of identifiable. No deep model, no per-symbol models, no
  per-regime models with 27 cells fitted independently.
- Weekly refits are not identifiable. Weekly *calibration checks* are.
- A backtest that "improves" by 0.02 AUC after 20 variants is noise; the pre-registration in
  `../06-test-and-validation-plan.md` exists exactly for this.

## 7. Cadence

| Cycle | What happens | What may change |
|---|---|---|
| every trade | log features, `p`, verdict, outcome, flags | nothing |
| daily | calibration monitor, drift monitors, drawdown governor | exposure only (governor) |
| weekly | reliability curve review | calibration map only |
| monthly | refit meta model on all data before the month | `β` |
| quarterly | full re-validation on a held-out quarter; promote or roll back | weights, interactions, setup kinds |

## 8. Implementation map

| Component | Lives in | Hook |
|---|---|---|
| feature vector | `engine.js` output, extended (U-10, U-12) | additive |
| label | `lib/autonomous` TP cascade result | already recorded per trade |
| meta model | new `lib/bias/meta.js` | pure function of `x`, coefficients in a versioned file |
| calibration map | same file | isotonic knots, versioned |
| governors | `lib/autonomous` execution layer | pre-order veto, not in the bias engine |
| monitors | `scripts/` job, not the request path | batch |

Note what is deliberately *not* in the bias engine: no learning, no state, no I/O. The engine stays a pure function of
`(symbol, frames, now)`; the smart layer wraps it. That separation is what makes [C03](c03-leakage.md)'s truncation test
possible and keeps a self-adjusting component from contaminating a deterministic one.

## 9. What would make this worse than doing nothing

- **Per-trade online learning.** Feedback is delayed by the trade's life and dominated by noise; it would chase the last
  three trades.
- **Optimising accuracy instead of R.** A model that says "win" for the 40 % and takes them at 1.39R against 0.94R is
  still below break-even.
- **Adapting on a drift alert.** Degrade and page; never re-fit on the signal that the world changed.
- **Removing the human.** The governor's last stage is a human review, and that is a feature, not a gap.
