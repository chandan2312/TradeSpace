# M15 · `lib/bias/group.js` — group confirmation

165 lines · imports `avgRange`, `analyzeStructure`, `getBars` · imported by `engine.js`.

## Abstract

"No symbol trades alone." A USD-derived move should show up in both pairs of its group; if the dollar is genuinely
strong, EURUSD and GBPUSD should both be falling. This module encodes that constraint and is therefore the engine's
only cross-sectional check *during* signal formation (as opposed to `context.js`, which reads other symbols as
context rather than as confirmation).

## Contract

```
groupConfirmation(symbol, result, structures) ->
  { dir, v, n, members[], agreement, damp }
```

Two resolution paths exist:

```js
if (r) return { dir: Math.abs(r.score) >= 10 ? Math.sign(r.score) : 0, ... }   // line 59
return { dir: Math.abs(v) >= 0.5 ? Math.sign(v) : 0, v, n };                    // line 81
```

The first uses a partner's **already-computed bias score** with a ±10 dead band; the second uses a **vote** over
partner scores with a ±0.5 dead band. Two different scales (score points vs. vote units) and two different dead
bands for the same concept.

Missing partners are fetched inline (`getBars(p, "M15")`, line 105) — fail-soft and cached, per the source comment.
That inline fetch is why a bias computation can block on a symbol nobody asked about.

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `±10` score dead band | partner "has an opinion" | 59 | 10 of 100; reasonable |
| `±0.5` vote dead band | vote "has an opinion" | 81 | different unit, same intent |
| `M15` | timeframe used for a missing partner | 105 | **frame choice undocumented** |

## Findings

**G1 · The dead bands are incommensurable.** A partner score of +9 is "neutral" via path 1 but would vote +1 via path
2. Since which path runs depends on whether a partner result was already computed, the same market state can produce
different confirmation depending on call order. This is a determinism smell of the same family as
[M05](m05-ranges.md)'s `dispNext`.

**G2 · `M15` is a silent assumption.** When a partner is missing, its structure is rebuilt from M15 bars, i.e. the
group check for an H4 thesis is performed on an intraday frame. Nothing in the return value records which frame was
used, so the engine cannot discount it.

**G3 · The damp is applied to the score, not to the drivers.** Group disagreement scales the aggregate rather than
removing the offending driver, so the score loses magnitude without losing the *reason* — the user sees a weaker
signal but not the conflict. In a diagnostic UI (and in `primitive.js`) the conflict is invisible.

## Variants

- **V1 · One vote path.** Delete the score path (or convert it to votes) so the dead band is one number.
- **V2 · Record the frame and the member list** on the output, and let the engine weight by member count.
- **V3 · Conflict as a state** — `CONFIRMED | CONTRADICTED | ABSENT`, surfaced in the output, instead of a silent
  multiplier.
- **V4 · Async prefetch** of group members at scan start, so the inline fetch never happens on the critical path.

## Upgrade queue

1. Unify the dead band (G1).
2. Emit `usedFrame` and `members` (G2).
3. Emit the conflict state for the UI (G3).
