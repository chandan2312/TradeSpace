# C04 · Over-strict identifiers: 676 thresholds and where they cost money

**Subject:** the engine's hard-coded constants, which of them are decisions, and how to soften them without
overfitting. **Depends on:** every micro paper; the census below is reproducible with the script in §9.

## Abstract

A scan of `lib/bias/*.js` finds **676 comparison sites carrying a numeric literal**, of which **175 compare against a
bare decimal or two-digit constant** rather than a count, a guard or a layout value. These constants are what makes the
engine feel precise and what makes it brittle: most are conjunctions of the form `if (a >= X && b <= Y && c > Z)`, so a
pattern's detection rate is the *product* of its gate probabilities — the engine detects far fewer institutional events
than the method describes, while scoring the ones it detects as if they were unambiguous.

This paper quantifies the census, dissects three representative cliffs, and proposes two rules plus a parameter registry
that would make the constants auditable.

## 1. Census

Definition used (and reproduced in §9): a *site* is a line with a numeric literal in a comparison; a *magic* site is one
where the literal on the right of the operator is a decimal fraction (`0.xx`) or a two-digit integer. Some of those are
bar counts rather than market constants — that ambiguity is itself part of the finding, since nothing in the code
distinguishes a count from a threshold.

| Module | sites | magic | comment |
|---|---|---|---|
| `engine.js` | 118 | 34 | driver weights, gates, dampeners |
| `brain.js` | 85 | 47 | **the eleven verdict constants and their boundaries** |
| `institutional.js` | 66 | 2 | mostly width/bar guards |
| `liquidity.js` | 53 | 10 | pool geometry |
| `reversals.js` | 43 | 14 | the five-gate grind detector |
| `retracement.js` | 39 | 13 | fib bands, ATR margins |
| `primitive.js` | 34 | 5 | layout only — correctly outside the decision space |
| `htfLiquidity.js` | 31 | 0 | |
| `buildup.js` | 30 | 3 | |
| `ranges.js` | 27 | 9 | zone ladder |
| `volume.js` | 26 | 9 | profile classification |
| `zones.js` | 22 | 1 | |
| `context.js` | 21 | 9 | SMT tolerance, risk bands |
| `htfFvg.js` | 19 | 0 | |
| `lenses.js` | 16 | 7 | **base weights and the deadlock floor** |
| `adaptive.js` | 14 | 1 | |
| `structure.js` | 9 | 2 | |
| `group.js` | 8 | 4 | two dead bands |
| `playbook.js` | 6 | 4 | freshness, grade floor |
| `data.js` | 5 | 1 | |
| `news.js` | 4 | 0 | |
| `notify.js` | 0 | 0 | tombstone |
| **total** | **676** | **175** | |

The distribution is the argument: `brain.js` (47) and `engine.js` (34) own the *scoring* constants, and both are the
files whose numbers the trading layer actually consumes.

## 2. Anatomy of a cliff: the grind→displacement detector

`../../../../../lib/bias/reversals.js:216-233` requires, over the same 8 bars:

```
meanBody   < 0.65 × ATR
maxBody    < 0.95 × ATR
|drift|    ≥ 0.75 × ATR × scale
dBody/meanBody ≥ 2.0
displacement body ≥ 1.25 × ATR × scale
```

Five independent gates. If each passes with probability *p*, the pattern's detection rate is *p⁵*: at *p* = 0.8 that is
33 %; at *p* = 0.7 it is 17 %. These are illustrative — the true rates must be measured on the replay, which is the
first item in the queue — but the shape is what matters: five defensible gates conjoined describe one very specific
candle sequence, score everything else as "no pattern", and keep no record that a pattern *almost* fired.

The sharpest instance in the file is the counter-drift test: a drift of 0.74 ATR scores 0, a drift of 0.76 scores full.
That is a one-cent difference in gold deciding a pattern's existence.

## 3. The twelve cliffs that matter most

| # | Constant | Where | What it decides | Replace with |
|---|---|---|---|---|
| 1 | `1.5 × ATR` | `../../../../../lib/bias/institutional.js:588` | raid vs break — **opposite score directions** | graded `penetration/atr` |
| 2 | `0.78` | `../../../../../lib/bias/engine.js:744-758` | 22 % of the entire score, toggled by a price crossing 85 % | continuous `f(|pos−0.5|)` |
| 3 | `>= 0.70` close location | `../../../../../lib/bias/institutional.js:191` | wick evidence is yes/no | the ratio itself |
| 4 | `0.65 / 0.95 / 0.75 / 1.25 / 2.0` | `../../../../../lib/bias/reversals.js:216-233` | the grind pattern's existence | summed soft score |
| 5 | `0.85` "tight" vs `0.78` "compressed" | `../../../../../lib/bias/buildup.js:173` vs `../../../../../lib/bias/adaptive.js:88` | two answers to "is it compressed?" | one exported ratio |
| 6 | `0.786` "origin breached" | `../../../../../lib/bias/retracement.js:245` | a deep pullback is labelled a failure | 0.95, and rename |
| 7 | `0.45` grade floor | `../../../../../lib/bias/playbook.js:42` | A→B downgrade on a continuous score | monotone grade |
| 8 | `0.35` deadlock floor | `../../../../../lib/bias/lenses.js:137` | the score's whole nonlinearity ([C01](c01-scoring-system.md)) | return `null` on split mass |
| 9 | `dirSum >= ±25` | `../../../../../lib/bias/engine.js:118` | reversal gate that is a weight-sum in disguise | explicit count of drivers |
| 10 | `coverage >= 85 / <= 15` | `../../../../../lib/bias/engine.js:744` | exhaustion dampener | continuous location |
| 11 | `1.5 / 0.6` volRatio | `../../../../../lib/bias/engine.js:87` | ±15 % on every MSS | continuous multiplier |
| 12 | `±10` vs `±0.5` dead band | `../../../../../lib/bias/group.js:59` vs `81` | same concept, two units | one unit |

## 4. Two rules

**Rule 1 — one hard gate per module, everything else graded.** A module may veto (an incomplete pattern is not a
pattern), but it may veto *once*. `playbook.js` has three filters and one grade floor — within the rule. `reversals.js`
has five conditions on one detector — outside it. The practical test: for each detector ask "if four of these five held,
what would we want the score to be?" If the answer is "something, just less", it should be a score.

**Rule 2 — ramp every threshold compared to a continuous market quantity; hysteresis every threshold that selects a
state.** A ramp (`smoothstep(x; lo, hi)`) has the same parameters as a cliff and none of the discontinuity; a Schmitt
trigger stops state flapping. Both are drop-in and keep the constant visible.

## 5. A parameter registry

The 175 sites should resolve to one file with provenance:

```js
// lib/bias/thresholds.js
export const THRESHOLDS = {
  raidPenetrationAtr: { value: 1.5, kind: "market", basis: "ICT convention", reviewed: "2026-12-12", source: null },
  exhaustionDamp:     { value: 0.78, kind: "market", basis: "guess",           reviewed: "2026-12-12", source: null },
  grindMeanBodyAtr:   { value: 0.65, kind: "market", basis: "guess",           reviewed: "2026-12-12", source: null },
  pivotMinFrame:      { value: 10,   kind: "count",  basis: "guard" },
  ...
};
```

The `kind` field separates counts from market constants (the ambiguity noted in §1), and `basis` is the honest part: a
census of the engine would find that **almost none of the market constants can be traced to a measurement** — they are
convention, intuition, or a number that survived one manual review. Recording that costs one line per constant and
converts an implicit claim ("calibrated") into an explicit one ("a prior, untested"). `lib/autonomous/thresholds.js` on
`feature/entry-model-v2` is the precedent.

## 6. Worked rewrites

**Close location (cliff 3):**

```js
// now
closeInExtreme: closeLocationRatio >= 0.70
// proposed
closeStrength: clamp((closeLocationRatio - 0.5) / 0.4, 0, 1)   // 0.5 -> 0, 0.9 -> 1
```

**Raid vs break (cliff 1):**

```js
// now
if (penetration > 1.5 * atr) break;
// proposed
const depth = penetration / Math.max(atr, 1e-9);
const raid  = clamp(1 - (depth - 1.0) / 1.0, 0, 1);   // 1.0 ATR -> full raid, 2.0 ATR -> none
push({ ..., raidScore: raid, breakScore: 1 - raid });
```

**Exhaustion (cliff 2):**

```js
// now
if (h4R.coveragePct >= 85 && score > 10) damps.push({ mult: 0.78 });
// proposed
const ext = clamp((Math.abs(pos - 0.5) - 0.30) / 0.20, 0, 1);   // 0.80 -> 0, 1.00 -> 1
score *= 1 - 0.22 * ext;                                        // symmetric, continuous
```

## 7. Acceptance for any softening

Softening raises detections, which raises trade count, which changes the book. Each rewrite must pass the gates in
[C01](c01-scoring-system.md) plus two structural checks:

- **Superset check:** the softened detector must fire on every event the hard detector caught (monotone softening). If
  it misses one, the ramp is misplaced.
- **Distribution check:** the median absolute score must not rise by more than 5 points. A softening that lifts
  everything is a rescaling, not a refinement.

## 8. Risks

- **Softening is not free.** More detections means more drivers means a noisier vote — which is why evidence-mass
  scaling exists ([M17](../micros/m17-lenses.md)) and why softening must be paired with *ranked* driver selection
  ([M06](../micros/m06-zones.md) V1).
- **Hysteresis changes history.** It can only be validated forward or on a replay; back-fitting it to old decisions is
  cherry-picking.
- **The registry can become a dump.** Past ~100 entries nobody reads it. Keep it to the market constants.

## 9. Reproducing the census

```bash
cd lib/bias && node -e '
const fs=require("fs");
const files=fs.readdirSync(".").filter(x=>x.endsWith(".js")).sort();
let total=0,magic=0; const per={};
for(const f of files){ per[f]={cmp:0,magic:0};
  for(const line of fs.readFileSync(f,"utf8").split("\n")){
    const t=line.trim();
    if(t.startsWith("//")||t.startsWith("*")) continue;
    const a=/(>=|<=|>|<|===|!==)\s*-?\d/.test(t);
    const b=/-?\d+(\.\d+)?\s*(>=|<=|>|<)/.test(t);
    if(!a&&!b) continue;
    per[f].cmp++; total++;
    if(/(>=?|<=?)\s*(0\.\d+|\d{2,})/.test(t)){ per[f].magic++; magic++; }
  }
}
console.log(Object.entries(per).map(([k,v])=>k+"\t"+v.cmp+"\t"+v.magic).join("\n"));
console.log("TOTAL\t"+total+"\t"+magic);'
```

Result on 2026-12-12: `TOTAL 676 175`, per-module values as in §1.
