# Conviction — deep analysis

This document is about one number: `brain.conviction`. It is the only bias-engine output that reaches
a trade decision (`lib/autonomous/scanner.js:270-284`), so it deserves more scrutiny than the other
80 fields.

Everything measured here comes from the four-symbol replay at production capacity
(`docs/evidence/artifacts/cap10`): 53,538 staged candidates, 2,637 decided trades, window
2024-01-25 → 2025-07-01, spread charged per symbol, 2R target with the live TP cascade.

---

## 1. How the number is manufactured

```
base = one of {40, 50, 65, 75, 80, 84, 88}      chosen by the 11-verdict ladder   lib/bias/brain.js:424-608
     + Σ 7 bonus rules      (+3 SMT alignment, +4 sweet spot, …)                 lib/bias/brain.js:620 … :783
     − Σ 13 deduction rules (−8 dead-zone timing, −6 conflicting HTF, …)         lib/bias/brain.js:621 … :783
     ─────────────────────────────────────────
     clamp(round(...), 35, 95)                                                   lib/bias/brain.js:792
```

Two properties follow directly from that construction and both are visible in the data:

1. **It is a label, not a measurement.** Two markets that both print "strong bullish expansion"
   start from the same 88. The only thing that can separate them is the ±20 rules, all of which are
   boolean flags with hand-chosen point values.
2. **Its resolution is coarse.** 7 base values plus 20 whole-point rules produce 37 observed values
   over 2,637 trades, with 381 trades landing on the single value 76.

There is no fitting anywhere: no rule has been estimated from outcomes, and no probability mapping
exists between the score and a hit rate. The comment at `lib/autonomous/scanner.js:269` ("institutional conviction
is sovereign") asserts authority the number has never been shown to have.

---

## 2. What was measured

**Rank information.** Spearman ρ between conviction and net R:

| Population | n | ρ | 95 % CI |
|---|---|---|---|
| XAUUSD | 728 | 0.042 | −0.030 .. 0.115 |
| EURUSD | 702 | 0.060 | −0.014 .. 0.134 |
| GBPUSD | 675 | −0.035 | −0.111 .. 0.040 |
| USDJPY | 532 | 0.028 | −0.057 .. 0.113 |
| **Pooled** | **2,637** | **0.004** | **−0.034 .. 0.042** |

(Per-symbol intervals are approximate: SE(ρ) ≈ 1/√(n−1). The pooled interval is the one that matters
and it straddles zero.)

**Monotonicity.** Bucketed by 5 points, n ≥ 100: 65–69 → +0.005, 70–74 → −0.040, 75–79 → −0.063,
80–84 → +0.062. Non-monotone in the middle, and no bucket's interval excludes zero except 80–84
where the interval still touches it (−0.006 .. +0.130).

**Level-level noise.** Highest-count levels: 76 → +0.033 (n=381), 70 → −0.019 (n=253),
73 → −0.089 (n=238), 80 → −0.051 (n=222), 68 → −0.081 (n=217), 77 → −0.289 (n=157).
Extremes with n≥30: 67 → −0.669 (n=52), 65 → +0.583 (n=61), 83 → +0.317 (n=116).

None of this is evidence that conviction is *harmful*. It is evidence that conviction is
**uninformative**: the population it admits performs like a random sample of the same setups.

---

## 3. Why tuning it cannot work (statistical, not philosophical)

- σ(R) ≈ 1.25R per trade (XAUUSD: SE 0.047 × √728).
- To resolve a 0.05R difference between two conviction levels at 80 % power:
  n per level = 2 × (1.96 + 0.84)² × σ² / δ² ≈ **2 × 7.84 × 1.56 / 0.0025 ≈ 9,800 trades**.
- The whole dataset holds 2,637 trades, spread over 37 levels.
- To detect ρ = 0.05 at 80 % power by Fisher z: n ≈ ((1.96 + 0.84)/atanh(0.05))² ≈ **3,140 trades**.

So: a ρ of 0.05 would need ~3,100 trades to detect (we have 2,637 — close), and a *level-by-level*
0.05R edge would need ~9,800 per level (hopeless). Any proposal of the form "raise `minConviction`
for model X by 3 points" is unfalsifiable with this data and must be rejected on those grounds
alone. The measured evidence already covers 2,637 trades and finds ρ = 0.004.

---

## 4. The economics the gate has to move

Measured win/loss geometry of the same 2,637 trades:

| Symbol | win rate | avg win | avg loss | break-even WR | edge |
|---|---|---|---|---|---|
| XAUUSD | 47.0 % | 1.33R | 0.91R | 40.6 % | **+6.3 pp** |
| EURUSD | 38.9 % | 1.33R | 0.93R | 41.2 % | −2.3 pp |
| GBPUSD | 31.9 % | 1.62R | 0.97R | 37.4 % | −5.6 pp |
| USDJPY | 38.0 % | 1.35R | 0.92R | 40.7 % | −2.7 pp |
| **Pooled** | **39.1 %** | **1.39R** | **0.94R** | **40.2 %** | **−1.0 pp** |

Read that last row carefully. The average **win is 1.39R**, not the nominal 2R — the TP cascade takes
partials on the way, so the strategy's own geometry sets break-even at a **40.2 % hit rate**, and it
delivers **39.1 %**. The book is **one percentage point** below its own break-even, not catastrophically
broken; and Gold clears it by 6.3 points.

This reframes the upgrade. The gate does not need to find a new edge; it needs to supply **+1 pp of
hit rate (pooled)**, or the exit geometry needs about **+0.07R of average win**. Both are small,
measurable targets — and both are far more actionable than "raise conviction to 80", which the data
says changes nothing (20 trades at 0.199R on the test slice).

---

## 5. What a usable gate looks like

Three candidate decision variables, in order of preference. Each is a *design* choice; none of them
is implemented here.

### Option A — calibrated probability of a winning trade (recommended)

Replace the veto `conviction < threshold` with `P(win | features) < threshold`, where:

- **label** = trade outcome (win/loss), ideally triple-barrier (TP, SL, and a time stop) — the replay
  already produces exactly this.
- **features** = a small, fixed set that the evidence says is available and not duplicated: session,
  model id, symbol, dealing-range position (premium/discount), HTF alignment flag, ATR percentile,
  and the *lens disagreement* (`stability`). Deliberately **not** conviction.
- **fit** = isotonic regression or Platt scaling on data before a cut date; **evaluate** on the
  confirmation window (2025-07-01 → 2026-01-01), which has never been replayed.
- **threshold** = the probability whose expected value is zero given the measured payoff geometry:
  `p* = avgLoss / (avgWin + avgLoss)` = 0.402 pooled, per symbol for per-symbol gating.

Why this and not a score: the gate's job is a binary decision under uncertainty, and the only
variable that combines naturally with a payoff ratio is a probability. It also gives a principled
answer to "what threshold": 0.402, not 75.

### Option B — expected R per setup (equally defensible, better with sizing)

Model `E[R | features]` directly by regression (gradient boosting or a simple linear model on the
same features) and open only when `E[R] > c`. This is the plan's "rank by expected edge" idea done
with a fitted quantity instead of a hand score. It composes with position sizing (`k · E[R]`),
which conviction never could because it has no cardinal meaning.

### Option C — keep the label, change its job

Stop gating on conviction at all; use it only to choose **which model** is allowed to act in a
regime, with the model list itself ranked by measured expectancy. This is the smallest change and the
weakest claim: it preserves all existing behaviour except the veto variable.

Guardrails for all three: run the new gate in **shadow** (compute, log, do not veto) for at least one
confirmation window, and require the shadow population to beat the live population on the same
metrics before it is allowed to veto.

---

## 6. Findings that constrain the implementation

1. **Do not change `score`** to feed the new gate. `score` is consumed by the UI, `aggregate` and the
   entry engine; changing its scale silently shifts every absolute threshold in `engine.js` (F7).
2. **Do not let a missing bias fall back to 70** (F2). Any new gate must fail closed with an explicit
   veto code, otherwise the first outage of the bridge becomes a trading event.
3. **Keep the Python mirror honest** (F4). If the new gate is a model, the Python service either
   hosts the same model or is removed from the decision path — a second, subtly different
   implementation is the fastest way to lose money invisibly.
4. **Record the inputs.** The gate cannot be audited after the fact unless every veto row stores the
   feature vector and the model version. The replay CSVs already carry `conviction`, `zone_score`,
   `atr_pct`, `session`, `model_id`; add the gate output and version.
5. **Per-symbol break-even differs** (37.4 % GBPUSD vs 41.2 % EURUSD). A single global probability
   threshold imports Gold's geometry into GBPUSD, which is exactly the mistake the current single
   `minConviction` makes at the label level.

---

## 7. What must not be done

- Raising `minConviction`, per model or globally, on the strength of a bucket table. Measured: the
  80+ bucket gives 20 trades at 0.199R on a slice where the same book gives 125 at 0.299R.
- Adding more DBCC rules. Twenty hand-weighted rules already exist and the sum of them has ρ = 0.004
  against outcomes; rule 21 will not change that.
- Using `stability` as a gate. It is a jitter-agreement measure of the lens ensemble; it says how
  stable the *label* is, not whether the label is right. It may be a useful *feature* (Option A), and
  that is the only role it should have until measured.
