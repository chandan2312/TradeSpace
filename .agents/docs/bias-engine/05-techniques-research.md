# Techniques and research

A catalogue of the techniques worth considering for this engine, each with: the idea, why it matters
*here* (with the measured numbers from `02-findings.md`), how it would land in this codebase, the risk,
and roughly what it costs.

Citations are given by author and title only. **They were not fetched in this environment** (no
general web access from this machine), so treat the references as pointers to look up, not as verified
quotations, and do not copy numbers from them without opening the source.

---

## 1. Calibration: turning a score into a probability

**Idea.** A score is a ranking; a probability is a decision input. Platt scaling fits a one-parameter
logistic map from score to probability; isotonic regression fits a monotone step function
(non-parametric, needs more data, can overfit small samples).

**Why here.** The gate compares conviction against a threshold (`lib/autonomous/scanner.js:282-284`) as if 75 meant a
75 % chance. Measured, conviction has ρ = 0.004 against outcomes and 37 distinct values on 2,637
trades. Calibration would at least answer "what does 76 mean", and the Brier score would make the
answer falsifiable.

**Landing.** Fit isotonic on trades before the cut date, export the step table as JSON, evaluate with a
table lookup in JS. No runtime fitting, no new dependency. This is Phase B3.

**Risk.** Isotonic overfits in the sparse tails (the extreme conviction levels hold 52–61 trades).
Fix: fit on conviction deciles, not raw values, or use Platt scaling with one parameter.

**Cost.** Small: a fitting script, a JSON table, a lookup function.

**Sources.** Platt, *Probabilistic Outputs for SVMs* (1999); Zadrozny & Elkan, *Transforming
classifier scores into accurate multiclass probability estimates* (2002); Brier (1950) for the score;
Gneiting & Raftery, *Strictly Proper Scoring Rules, Prediction, and Estimation* (2007).

---

## 2. Meta-labelling: use the existing model as a filter, not an oracle

**Idea.** Keep the primary signal (here: the entry models) and train a second model that predicts
*whether the primary signal will be profitable*. The second model overrides or sizes the first.

**Why here.** This is exactly the shape of the current system — a primary entry engine and a
secondary bias gate — but the secondary gate is hand-built. Meta-labelling formalises the same
architecture with a fitted secondary model on the trade outcomes the replay already produces. It also
degrades gracefully: if the meta-model has no edge, it outputs a constant and the system behaves as
today.

**Landing.** The replay rows are already the right table: features (`session`, `model_id`, `symbol`,
`zone_score`, `atr_pct`, `retracement`, `stability`) and label (net R sign or triple-barrier outcome).

**Risk.** Label leakage across trades that overlap in time — two trades on the same symbol can share
the same future bars. Use purged splits (§5).

**Sources.** López de Prado, *Advances in Financial Machine Learning* (2018), chapters on
meta-labelling and triple-barrier labelling.

---

## 3. Triple-barrier labelling

**Idea.** Label a setup by which barrier it hits first: profit target, stop, or a vertical (time)
barrier.

**Why here.** The engine's exit geometry is *not* the nominal 2R: measured average win is **1.39R** and
average loss **0.94R**, so break-even is **40.2 %**, and the pooled book delivers **39.1 %**
(`03-conviction-analysis.md` §4). Any model trained on a "2R hit/no hit" label is training on a
different question than the one the exit rule asks.

**Landing.** Label from the replay's own simulation (it already resolves TP-cascade vs SL vs timeout)
rather than reconstructing barriers independently.

**Risk.** Sessions and news events cluster outcomes; the barrier horizon must be identical across
symbols or the label mixes horizons.

**Sources.** López de Prado (2018), triple-barrier method.

---

## 4. Regime detection

Four families, cheapest first:

| Family | Idea | Fit here |
|---|---|---|
| Efficiency ratio (Kaufman) | \|net move\| / Σ\|bar moves\| over n bars — 0 = chop, 1 = trend | already computable from frames; cheap and explainable |
| Volatility regime | realized vol or ATR percentile vs its own history | **already present** (`atr_pct`); measured **no** effect on outcomes (H7), so use it as a feature, not a regime switch |
| Change-point detection | CUSUM / Bayesian online change-point flags a distribution shift | useful for *invalidating* stale bias, not for direction |
| Markov-switching / HMM | latent state with transition probabilities, fitted by EM | strongest, heaviest; gives P(trend) directly, which fits §1 and §2 |

**Why here.** The engine has a hand-written regime concept — 11 verdicts including
`RANGE_EQUILIBRIUM_CHOP` — but no fitted notion of regime. The `RANGE` verdicts already suppress
trades through conviction, and conviction does not predict, so the suppression is arbitrary.

**Landing.** Start with efficiency ratio and a 2-state HMM on returns; use the regime as a *feature*
for §1/§2 before ever gating on it.

**Risk.** Regime models are notoriously unstable out of sample; never let a regime label veto trades
until it has been shown to separate outcomes on a held-out window.

**Sources.** Hamilton, *A New Approach to the Economic Analysis of Nonstationary Time Series and the
Business Cycle* (1989); Page (1954) on CUSUM; Kaufman's efficiency ratio (1995); Wilder's ADX (1978).

---

## 5. Validation methodology (this is where most of the value is)

**Idea.** Financial data is serially dependent and overlapping; ordinary cross-validation leaks. Use
purged K-fold with an embargo, or combinatorial purged CV; report deflated Sharpe / PBO when many
variants are tried.

**Why here.** The upgrade work has already produced several "improvements" that measured as no-ops
(free points removed: 121 vs 125 trades; one score: 123 vs 125; ranking change: 125/125 identical;
gate at 80: worse). Those are cheap negative results *because* the comparison was like-for-like. The
same discipline must apply to the calibrated gate: one pre-registered configuration, one confirmation
window, no fishing.

**Landing.** The pre-registration file already exists (`docs/evidence/PRE_REGISTERED.md`) and the
confirmation window (2025-07-01 → 2026-01-01) is untouched. Reuse it: register features, thresholds
and metrics **before** the run.

**Risk.** Reusing the confirmation window twice silently turns it into a second training set. Track
the number of confirmation runs in that file.

**Sources.** López de Prado, *Advances in Financial Machine Learning* (2018) — purged K-fold,
combinatorial purged CV; Bailey & López de Prado, *The Deflated Sharpe Ratio* (2014); Bailey, Borwein,
López de Prado & Zhu, *The Probability of Backtest Overfitting* (2015).

---

## 6. Combining evidence: naive Bayes instead of hand-weighted points

**Idea.** The DBCC (`lib/bias/brain.js:620-783`) is effectively a naive-Bayes classifier with hand-set weights:
independent flags each contribute fixed points to a log-odds-like scale. Formalising it means
estimating *P(win | flag)* per flag and summing log-likelihood ratios.

**Why here.** It is the smallest rigorous step away from the current design: same structure, same
flags, same code shape — but the 20 weights come from data instead of intuition, and the output is a
probability that §1 can calibrate. If a flag has no information, its estimated weight goes to zero
instead of being fixed at +3 forever.

**Landing.** Keep `bonuses`/`deductions` as the flag inventory. Replace the constants with an exported
table `{ flag: logOdds }`, fitted on discovery, evaluated on confirmation.

**Risk.** Naive Bayes assumes conditional independence; the flags are correlated (SMT and liquidity
sweep fire together). Use it as a *baseline* and compare against a logistic model on the same flags.

**Sources.** Good, *The Estimation of Probabilities* (1965) for the additive log-odds form; any modern
treatment of naive Bayes.

---

## 7. Sizing instead of vetoing

**Idea.** Do not throw away low-probability setups; size them smaller (fractional Kelly or a fixed
ladder of tiers).

**Why here.** The book is 1 pp below its own break-even (39.1 % vs 40.2 %). If a calibrated probability
separates a 35 % cohort from a 55 % cohort, the right action is to trade the second at full size and
the first at reduced size, not to veto both. Vetoes also destroy the sample you need to keep
measuring — every vetoed setup is an unobserved outcome.

**Landing.** Sizing already exists in the model layer (`symbolUnits`, risk per trade in
`lib/autonomous/risk.js`); a `sizeMultiplier` on the candidate is additive.

**Risk.** Sizing multiplies model error; never size up a model that has not cleared a shadow period.

**Sources.** Kelly (1956); fractional-Kelly practice (half-Kelly) for estimation error.

---

## 8. Determinism and point-in-time data

**Idea.** Every input must be as-of the decision timestamp, and re-running the same inputs must
produce the same output.

**Why here.** `data.js` is already strong (closed-bar validation, UTC normalisation, dedupe,
single-flight). The gaps are `Date.now()` inside the computation (`lib/bias/engine.js:832`, `lib/bias/context.js:43/84/127`)
and TTL caches that change which drives fire.

**Landing.** Phase B1 — pass the clock, return `asOf`, record frame close times.

**Risk.** Low. The main risk is a cache that silently keeps a stale risk tape; record cache age in the
result so it is visible.

---

## 9. What the research does *not* support

- **More indicators.** The engine already carries 8 lenses and 20 rules built from dozens of primitives;
  adding a ninth lens changes nothing measurable (H10 shows the spread is by model and session, not by
  indicator).
- **Higher thresholds as a quality filter.** Every measured threshold increase reduced sample and mean R
  (conviction 80 arm: 20 trades, 0.199R).
- **Per-symbol threshold import.** Break-even differs per symbol (37.4 % GBPUSD, 41.2 % EURUSD); copying
  one symbol's threshold to another imports its geometry, not its edge.

---

## 10. Reading order for an implementing model

1. `02-findings.md` F1–F5 — why the gate is the problem.
2. `03-conviction-analysis.md` §3–§4 — the numbers the new gate has to beat.
3. Section 5 above (validation) — before writing any model.
4. `04-upgrade-plan.md` B2–B4 — the order of work.
5. `06-test-and-validation-plan.md` — what must stay green.
