# M18 · `lib/bias/brain.js` — the thesis and the conviction table

1,041 lines · imports `ranges`, `liquidity`, `htfLiquidity`, `htfFvg`, `retracement`, `playbook`, `news`, `context` ·
imported by `engine.js`, the API route, the scanner.

## Abstract

The brain is the part a human reads: a verdict, a conviction, an action, an invalidation, a list of reasons. It is
also the module the trading layer actually gates on, because `../../../../../lib/autonomous/scanner.js:270` reads `brain.conviction`. Structurally it
is a decision tree over timeframes with vetoes, and its conviction is a **lookup table**: each verdict assigns a
constant.

## The verdict set

Eleven strings, six families:

| Family | Verdicts | Conviction |
|---|---|---|
| Reversal | `BULLISH_REVERSAL_CONFIRMED`, `BEARISH_REVERSAL_CONFIRMED` | 88 |
| Expansion | `STRONG_BULLISH_EXPANSION`, `STRONG_BEARISH_EXPANSION` | 84 |
| Pullback | `BULLISH_PULLBACK_DEFENDED`, `BEARISH_PULLBACK_DEFENDED` | 80 |
| Equilibrium | `BULLISH_EQUILIBRIUM_ACCUMULATION`, `BEARISH_EQUILIBRIUM_DISTRIBUTION` | 75 |
| Exhausted | `EXHAUSTED_BULLISH`, `EXHAUSTED_BEARISH` | 65 |
| Chop | `RANGE_EQUILIBRIUM_CHOP` | 40 (fall-through, `../../../../../lib/bias/brain.js:606-608`) |

Assignments: 88 at 424/446, 84 at 466/488, 80 at 528/548, 75 at 570/591, 65 at 508/517, 40 at 608. The 50 that
initialises `conviction` at line 59 never escapes: every cascade branch assigns a conviction and the fall-through
assigns 40.

## Structure

The evaluation is a cascade of horizon checks, each able to veto:

- **M30 coverage veto** — in the constructive branch (`m30Dir === 1 || setupDir === 1`), a 30-minute range beyond 70 %
  coverage or `EXHAUSTED_HIGH` sets the veto and `WAIT_PULLBACK` (`../../../../../lib/bias/brain.js:383-388`); the mirror branch
  fires below 30 % or `EXHAUSTED_LOW` (`:397-401`).
- **M5 trigger status** — `m5TriggerStatus ∈ {APPROVED, WAIT_PULLBACK, WAIT_SHIFT, NEUTRAL}` (`:381-407`), plus
  `m5VetoReason`; it gates `PULLBACK_DEFENDED` and times `REVERSAL_CONFIRMED`.
- **HTF alignment** — a bullish reversal is blocked when both H4 and D1 point down (`:419`) and needs a respected bullish
  FVG or a bullish setup/15m direction (`:420`).

Every branch appends to a reasons list; the outputs carry `invalidation` and `action`.

## Findings

**B1 · Conviction is a function of the verdict, not of the evidence.** Two `STRONG_BULLISH_EXPANSION` theses — one with
seven agreeing drivers, full timeframe coverage and volume confirmation, one with a single MSS — both report 84 before
calibration. There are 320 distinct driver-weight combinations and six base values (88/84/80/75/65/40). This is the
measurement that the replay confirms
([`../../03-conviction-analysis.md`](../../03-conviction-analysis.md)): ρ = 0.004 between conviction and trade R. It is not a
bug in the maths; it is the maths: the variable carries almost no information by construction.

**B2 · Two families bypass calibration entirely.** The bonus/deduction stage is guarded at
`../../../../../lib/bias/brain.js:623` by `verdict !== "RANGE_EQUILIBRIUM_CHOP" && !verdict.startsWith("EXHAUSTED")`, so
`EXHAUSTED_BULLISH`, `EXHAUSTED_BEARISH` and `RANGE_EQUILIBRIUM_CHOP` always emit exactly 65, 65 and 40 while every
other verdict is adjusted and clamped into [35, 95] (`../../../../../lib/bias/brain.js:793`). The three verdicts that
tell a trader to stand aside are the only ones whose number can never move, so no amount of confirming or conflicting
evidence separates a marginal exhaustion from a total one.

**B3 · The order of the cascade is the policy and it is undocumented.** Reversal beats expansion beats pullback beats
equilibrium, and each can veto the next. Nothing states whether that ordering is a preference (reversals are the best
trade) or a precedence rule (a confirmed reversal *invalidates* the expansion read). The distinction matters because the
first is a ranking and the second is a filter.

**B4 · `action` and `invalidation` are derived after the verdict from fixed rules.** So the action for a given verdict is
constant, which means the brain cannot express "BULLISH but too extended to enter" — that state exists in
`engine.js`'s dampeners ([M19](m19-engine.md) E3) but not in the brain's vocabulary.

**B5 · The brain is the gate the scanner uses, and its numbers are the most rigid in the system.** `../../../../../lib/autonomous/scanner.js:270`'s
`Number(brain.conviction || 70)` fallback plus this eleven-string, six-value table means the entire autonomous layer is
gated on a six-value ordinal. That is the single most consequential coupling in the codebase.

## Variants

- **V1 · Continuous conviction within a verdict** — `base + f(evidence)` with the six bases kept as priors. Small,
  reversible, and directly testable against the existing replay (does ρ improve?).
- **V2 · Verdict as a probability distribution** — `{expansion: 0.55, pullback: 0.30, equilibrium: 0.15}` instead of one
  label; the UI can show the contested hypothesis.
- **V3 · Action decoupled from verdict** — a separate entry-eligibility test (extension, spread, time to news).
- **V4 · Emit the cascade path** (`vetoes[]`, `checks[]`) so a human can see why a plausible setup was downgraded.

## Upgrade queue

1. Add evidence-scaled conviction inside each verdict (V1) — highest-leverage single change in the folder.
2. Emit the cascade path (V4) — diagnostic, no behaviour change.
3. Test the calibration bypass (B2): a table test asserting `EXHAUSTED_*` and `RANGE_EQUILIBRIUM_CHOP` ignore bonuses.
