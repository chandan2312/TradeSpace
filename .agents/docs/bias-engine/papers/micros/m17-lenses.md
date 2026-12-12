# M17 · `lib/bias/lenses.js` — the eight-lens vote

218 lines · imports nothing (pure) · imported by `engine.js` (`lensFitness`, `lensVote`, `stability`).

## Abstract

This is where the engine's single number is made. Eight lenses — structure, liquidity, reversal, fvg, ob, sr, volume,
flow — each score the same market through one concept; each has a base weight and a *fitness* for the current
conditions; the vote is then scaled by evidence mass and deadlock-corrected. The module is small, pure, deterministic
given its inputs, and contains the most consequential arithmetic in the folder.

## Contract

```
lensFitness(scores, ctx)  -> per-lens {score, fitness, n}   (fitness 0..1, null when no evidence)
lensVote(drives, ctx)     -> {final, agreement, lenses, dominant}
stability(drives, final)  -> {survived, band} | null
```

## The arithmetic, exactly

Base weights (`../../../../../lib/bias/lenses.js:23-31`): structure 1.0, liquidity 1.0, reversal 1.1, fvg 0.8, ob 0.85, sr 0.9, volume 0.9,
flow 0.7.

Fitness is a product of independent 0..1 factors per lens — e.g. structure uses ER, persistence and displacement;
sr uses rejection, HVN and regime tilt; fvg/ob use confluence and zone fullness (`lensFitness`, lines 44-108).

The vote (lines 109-146):

```js
const cap = (id === "volume" || id === "flow") ? 9 : 16;
const massMult = clamp(Math.sqrt(wTotal / cap), 0.6, 1.0);
let baseWeight = BASE[id];                            // reversal override ±0.35/1.35
const wt = baseWeight * l.fitness * massMult;
const effWeight = wt * (0.35 + 0.65 * Math.abs(l.score) / 100);
num += l.score * wt;                                  // <-- wt
den += effWeight;                                     // <-- effWeight
const final = den ? clamp(num / den, -100, 100) : 0;
```

**The numerator uses `wt`; the denominator uses `effWeight`.** That is not a weighted mean. For a single active lens
it reduces to

```
final = score / (0.35 + 0.65 × |score|/100)
```

which maps score 10 → **24**, score 30 → **55**, score 50 → **74**, score 100 → 100. The transformation is strongly
convex below 40 and saturating above 80. So the number the whole system trades on is not "the lenses' average score";
it is that average passed through a compressive-then-saturating curve whose shape was chosen to fight *deadlock*, and
whose side effect is that weak evidence is reported as moderate.

`agreement` is computed in a second, nearly identical pass over the same lenses (lines 148-186) — the weight
arithmetic is duplicated verbatim, including the reversal override, with one difference: in the agreement pass the
reversal elevation condition omits the `l.score === 0` case present in the vote pass. A zero-scored reversal lens
therefore counts in the vote's numerator but not identically in agreement.

`stability` re-runs the vote 200 times under jitter: each lens weight × (0.75 + 0.5·rand) and each drive weight
× (0.92 + 0.16·rand), seeded with `mulberry32(drives.length * 7919 + |final|)` (lines 197-218). It returns the share
of trials that keep `|final| > 5`, i.e. a **sign-persistence** measure under weight perturbation — genuinely useful,
and cheap. It returns `null` when `|final| < 5`, which quietly makes "unstable" and "small" the same answer.

## Findings

**L1 · The score is not a mean, and every consumer treats it as one.** `engine.js` compares the final score to fixed
bands, `brain.js` maps verdicts to constants, `aggregate()` scales by 0.12 and clamps ±8. All of that assumes a
roughly linear 0-100 conviction scale. The actual transform compresses 0-40 into 0-60, so a "weak" market reads as
"moderate" systematically. This single formula is the mechanical reason the trade log shows conviction clustered in
the 59-95 range with 381 trades on exactly one value ([`../../03-conviction-analysis.md`](../../03-conviction-analysis.md)).

**L2 · Deadlock correction is a patch for the symptom.** The comment is explicit: a lens with score near zero
"acts as a 1.0x dead-weight anchor pulling the entire market bias to zero". Reducing its denominator weight to 0.35
helps, but the real issue is that a lens with no evidence (`n = 0`) is skipped while a lens with *balanced* evidence
(`n > 0`, score ≈ 0) is weighted — which is the right distinction, just implemented at the wrong end of the pipeline.
The clean fix is for `lensFitness` to return `null` when its internal mass is split, not to discount it after the fact.

**L3 · Fitness and base weight are confounded.** `wt = base × fitness × massMult` multiplies three quantities with
three different meanings (prior authority, conditional relevance, and evidence volume). Nothing can be attributed:
when the reversal lens dominates, is it because reversals matter here (fitness) or because the prior is 1.1 (base) or
because nine drives fired (mass)? A log-linear decomposition would answer that at zero cost.

**L4 · `agreement` and `final` can disagree in sign.** `agreement` measures the share of directional mass; `final`
is a ratio that includes the deadlock curve. With two lenses at +60/+10 and one at −70, agreement can say 50 % while
final is positive. `brain.js` then gates on both, producing an outcome that neither quantity alone explains.

**L5 · 200-trial stability is a good idea with a weak null.** When `|final| < 5` the function returns `null` and the
downstream `stability` score falls back to a constant. So the engine's uncertainty measure is unavailable exactly
when uncertainty is highest.

**L6 · The two passes are a performance defect** ([C06](../crosscut/c06-optimizations.md)) and a divergence risk:
they are the same computation written twice.

## Variants

- **V1 · Make it an actual weighted mean** (`num/Σwt`) and move the deadlock handling into fitness (return `null` on
  split mass). One-line change, large behavioural change, easily measured on the replay slice.
- **V2 · Rank instead of magnitude.** Emit the ordering of lenses and let downstream consume percentile, which is
  immune to the scale problem entirely.
- **V3 · Log the three factors separately** (`base`, `fitness`, `mass`) in the lens output for attribution.
- **V4 · Convergence of the two passes** — compute weights once, use them for both vote and agreement.

## Upgrade queue

1. Log the three factors per lens (V3) — no behaviour change, unlocks diagnosis.
2. Unify the two passes (L6).
3. Switch to a true mean behind a flag and measure it (V1).
