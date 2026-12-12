# C07 · Upgrade queue: 42 items in five phases

**Subject:** every proposed change from the 22 micro papers and the eight cross-cutting papers, ordered so that each
phase ships a working engine. **Depends on:** all papers in this folder; phases align with `../04-upgrade-plan.md`
(B0-B5).

## How to read a row

`id · change · module · type · rollback`. Types: **H** hygiene (no behaviour change), **S** scoring, **R** regime,
**E** evidence/entry, **P** productionisation, **X** research. Every phase ends with build, tests, a smoke run and the
rollback named in the row; any item whose rollback is not a flag must ship with one.

## Phase B0 — hygiene and observability (no behaviour change)

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-01 | resolve `timestampSemantics` once per call | data | H | revert (pure) |
| U-02 | add `barsVersion` to the frame envelope | data | H | revert (additive) |
| U-03 | `assertClosedBars` at the four public entry points | data, engine, brain | H | flag `STRICT_BARS` |
| U-04 | thread injectable `now` from the API boundary | engine, news, context | H | default `Date.now()` |
| U-05 | `withIsolatedState()` in the replay harness | harness | H | harness-only |
| U-06 | tombstone the unused `aggregate` boost path and `adaptive.conviction` | engine, adaptive | H | revert |
| U-07 | rename `adaptive.conviction` → `weightedMean` | adaptive | H | revert |
| U-08 | rename `volume.conviction` field | volume | H | revert |
| U-09 | `WEIGHTS` / `DAMPS` tables replacing 13 literals | engine | H | revert |
| U-10 | emit per-driver contribution in the output | engine | H | additive |
| U-11 | emit the brain's cascade path (`vetoes`, `checks`) | brain | H | additive |
| U-12 | log `base`, `fitness`, `mass` per lens | lenses | H | additive |
| U-13 | emit `usedFrame` + `members` from group confirmation | group | H | additive |
| U-14 | emit `distAtr` on every zone | zones | H | additive |
| U-15 | memoise currency strength per scan | context | H | revert |

**B0 exit:** suite green, output extended additively, and a scan produces the same `conviction` as before on the
committed fixtures. If conviction moved in B0, something was not pure and the phase is not done.

## Phase B1 — the score

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-16 | compute lens weights once; reuse for the agreement pass | lenses | S | revert |
| U-17 | true weighted mean, split-mass fitness returns `null` | lenses | S | flag `LENS_MEAN=weighted` |
| U-18 | evidence-scaled conviction inside each verdict | brain | S | flag `CONV_EVIDENCE` |
| U-19 | continuous, symmetric exhaustion dampener | engine | S | flag `DAMP=continuous` |
| U-20 | split `confidence` into `dataQuality` and `thesisAgreement` | engine | S | additive, then flag |
| U-21 | logistic `p_win` + isotonic calibration + shadow gate | new module | S | flag `BIAS_GATE=er` |

**B1 exit:** [C01](c01-scoring-system.md) gates G1-G4 measured on the time-ordered split; the shadow gate has logged at
least 200 live decisions with no orders placed. If G1 (AUC ≥ 0.55) fails, stop and report — that is a result, not a
blocker to work around.

## Phase B2 — regime and dynamicness

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-22 | regime hysteresis (0.78 in / 0.85 out, 3-bar persistence) + publish `R` | adaptive | R | flag `REGIME_HYST` |
| U-23 | take the lens regime from H1 instead of M15 | engine | R | revert |
| U-24 | session-weighted sweeps using the existing killzone tag | liquidity, engine | R | flag |
| U-25 | per-regime weight table with shrinkage (`λ = n/(n+100)`) | engine | R | flag `W_REGIME` |
| U-26 | one exported compression ratio for `buildup` and `volRegime` | adaptive, buildup | R | revert |

**B2 exit:** each dimension added only if it improves out-of-sample; a dimension that does not is removed and recorded as
a negative result.

## Phase B3 — evidence and entry quality

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-27 | rank zones; two-scale gap minimum (0.20 intraday / 0.35 HTF) | zones | E | flag |
| U-28 | graded FVG stacks + inversion as its own high-weight driver | htfFvg, engine | E | flag |
| U-29 | frame-scaled clusters, top-2 draws, `RECLAIMED` state | htfLiquidity | E | flag |
| U-30 | continuous depth credit + impulse precondition | retracement | E | flag |
| U-31 | sweep-conditioned reversal (×1.5 with pool context) | reversals, engine | E | flag |
| U-32 | soften the five grind gates into a summed score | reversals | E | flag |
| U-33 | ATR-sized profile bins + delta proxy as a driver | volume, engine | E | flag |
| U-34 | second and third setup kinds (`sweep→FVG reclaim`, `compression→expansion`) | playbook | E | additive |
| U-35 | compose freshness windows (`age + confirmBars ≤ budget`) | playbook | E | flag |

**B3 exit:** trade count and quality both measured; a setup kind that does not clear the same gates is removed. This is
the phase that answers the "too few trades after disabling breaker block" problem.

## Phase B4 — productionisation

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-36 | truncation-equality test in CI on committed fixtures | tests | P | revert |
| U-37 | primitive-list snapshot test | tests | P | revert |
| U-38 | replay harness: isolated state + pinned clock + versioned fixtures | harness | P | harness-only |
| U-39 | scanner fail-closed conviction fallback (`?? CONVICTION_FALLBACK`, never `\|\| 70`) | scanner | P | revert |

**B4 exit:** the causality test ([C03](c03-leakage.md) §7) runs on every PR and passes on `main`.

## Phase B5 — research

| id | change | module | type | rollback |
|---|---|---|---|---|
| U-40 | SMT as a conditional multiplier instead of an additive driver | context, engine | X | flag |
| U-41 | tri-state SMT (`divergent | unknown | absent`) | context | X | additive |
| U-42 | tri-state news risk + size response instead of a boolean | news | X | flag |

**B5 exit:** nothing here is promoted without an out-of-sample improvement and a second-symbol confirmation.

## Sequencing rules

- **B0 before anything.** Without U-09/U-12 the score's behaviour cannot be attributed, and every later measurement is
  uninterpretable.
- **U-16 before U-17.** Fixing the duplicate pass first means the mean switch has one code path to test.
- **U-21 (the model) before U-25 (regime weights).** A regime table fitted on top of a broken score fits the breakage.
- **U-36 early in B0 if possible.** The causality test is what makes every later change safe; it is listed in B4 only
  because it needs the fixtures work in U-38 to be trusted.
- **Nothing in B2 or B3 ships without B1's acceptance numbers**, because "did this help?" is unanswerable otherwise.

## Rollback, in one paragraph

Every flag introduced above is read once at module load and logged with the result, so any evaluation can be reproduced
by replaying its logged flag set. Flags default to today's behaviour; promoting a flag means changing its default in one
commit, and reverting is that commit in reverse. The two items with no flag (U-17's `null` fitness and U-39's fallback)
are single-expression changes and carry their old expression in a comment for the revert.
