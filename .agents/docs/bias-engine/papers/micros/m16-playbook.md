# M16 · `lib/bias/playbook.js` — the named setup

78 lines · imports `structure.js`, `volume.js`, `adaptive.js` · imported by `engine.js`, `brain.js`.

## Abstract

The smallest substantive module and the only one whose output is a *trade idea* rather than a *measurement*: a sweep
on a strong pool, then an MSS against the sweep direction, optionally confirmed by volume, graded A/B with a graded
conviction. It is the clearest statement in the codebase of what the engine believes an entry is.

## Contract

```
detectSetup(sweeps, bars) -> { dir, kind, grade, conviction, mss, sweep, reasons[] } | null
```

## Internals

Three filters, in order:

```js
const fresh = sweeps.filter((s) => s.age <= 12).sort((a, b) => a.age - b.age);   // line 23
const mss = mssConfirm(bars, dir, sweepTime, 16, avg);                          // line 28
const conviction = 0.40 * poolStrength + 0.35 * mssQuality + 0.25 * volStrength;  // line 36
```

- `age <= 12` bars: a sweep older than 12 bars is not an entry trigger. M1/M5 were removed by design (line 8).
- `mssConfirm(..., 16, ...)`: the MSS must print within 16 bars of the sweep bar — the "confirmation window".
- Volume grades the setup rather than gating it: `volRatio ≥ 1.8 → A`, `< 0.6 → B`, otherwise the pool's own grade.
- A grade-A setup is downgraded to B if pool conviction `< 0.45` or MSS quality `< 0.45` (line 42).

The composition weights `0.40/0.35/0.25` are the only weights in the engine that sum to exactly 1 and are applied to
consistently-normalised inputs. That is why this module's `conviction` is more trustworthy than the brain's.

The source comment at line 62 records a real past failure: an earlier walk let structure *veto* the setup, which
suppressed correct setups. The fix was to make structure confirm rather than veto. That is the right lesson and it
argues directly against the hard gates in [C04](../crosscut/c04-overstrict-identifiers.md).

## Thresholds

| Value | Meaning | Line | Assessment |
|---|---|---|---|
| `12` bars | maximum sweep age | 23 | tight; drops late entries |
| `16` bars | MSS confirmation window | 28 | the de-facto entry horizon |
| `1.8` / `0.6` volRatio | climactic / thin | 38-40 | asymmetric but sensible |
| `0.45` | quality floor for grade A | 42 | cliff on a continuous score |
| `0.40/0.35/0.25` | pool / MSS / volume weights | 36 | clean |

## Findings

**PB1 · This module *is* the entry model and it is 78 lines.** The engine's most explicit trade logic is also its
least developed: one setup kind (`sweep → MSS`), one confirmation window, one volume test. `engine.js`'s
`setup` driver carries weight 18 — equal to the entire MSS driver — and the object it carries is built here.

**PB2 · `age <= 12` and the 16-bar window overlap inconsistently.** A sweep 12 bars old has only 4 bars of the 16
available for confirmation; a sweep 1 bar old has all 16. So old sweeps are silently held to a much stricter
confirmation standard. Either the two windows should compose (`age + confirmBars <= 20`) or the age filter should be
wide and the composition applied once.

**PB3 · `STRONG_POOLS` is a regex on pool names.** `STRONG_POOLS.test(s.name)` decides grade A for named pools.
Name-based logic is brittle: rename a pool in `liquidity.js` and the grade silently changes.

**PB4 · No invalidation.** The setup object carries no level at which the idea is wrong. `brain.js` derives invalidation
separately, which is why the two can disagree.

## Variants

- **V1 · Multiple setup kinds** — `sweep→MSS`, `sweep→FVG reclaim`, `compression→expansion`, each with its own
  confirmation window and weight. This is the natural place for "more variants" ([C05](../crosscut/c05-variants.md)).
- **V2 · Composed freshness** (`age + confirmBars <= budget`).
- **V3 · Grade from a score, not from a regex plus overrides** — one monotone function of the three inputs.
- **V4 · Carry `invalidation` from the setup into the brain.**

## Upgrade queue

1. Compose the two windows (PB2).
2. Add a second setup kind (V1) — the single highest-leverage content change in the engine.
3. Carry invalidation (V4).
