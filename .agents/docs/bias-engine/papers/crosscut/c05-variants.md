# C05 · Variants: an alternative formulation for every micro

**Subject:** for each module, the variant worth trying, when it wins, and what it costs. **Depends on:** all 22 micro
papers; the five highest-value variants are elaborated in §2.

## Abstract

The engine has one formulation per concept. That is a reasonable default and a bad research position: with one
formulation you cannot tell whether a result is the concept or the implementation. This paper collects the variants
proposed across the micro papers into a single ranked list, picks the five that are worth building first, and states the
variant-testing protocol so that 22 experiments do not become 22 false discoveries.

## 1. The table

| Module | Current formulation | Variant | When it wins | Cost |
|---|---|---|---|---|
| data | cache TTL per TF | TTL = bar interval − 5 s + `barsVersion` | always | S |
| adaptive | 3-bar/60-bar median ratio | regime hysteresis + H1 (not M15) source | whenever scores flutter | S |
| structure | single BOS/MSS + `dir` sign | two-bar confirmation; sequence score in [-1,1] | slow grinds, false shifts | M |
| institutional | `penetration > 1.5 ATR` | graded raid/break pair | every raid near the threshold | S |
| ranges | `dispNext` break acceptance | `breakConfirmedAt = i+1` | replay/live parity | S |
| zones | unranked zones, 0.20 ATR gap | ranked by `quality/(1+age/20)`, 2-scale gap | crowded driver sets | M |
| liquidity | flat sweep weight | session-weighted sweep, pool clustering | Asia vs London sessions | M |
| htfFvg | integer stack count | `sqrt(count) × size/ATR × exp(−age/20)` | long-lived 4H gaps | S |
| htfLiquidity | 3-bar cluster spacing, one draw | frame-scaled spacing, top-2 draws, `RECLAIMED` | level fragmentation | M |
| retracement | 3 depth buckets | continuous `gauss(depth; 0.65, 0.15)` + impulse precondition | all | S |
| reversals | 5-gate grind, pool-blind wick | sweep-conditioned reversal, summed soft gates | the whole reversal lens | M |
| buildup | own `isTight` 0.85 | one shared compression ratio | consistency | S |
| volume | 24 fixed bins, delta unused | ATR-sized bins, delta as driver | HTF profiles | M |
| context | boolean SMT | tri-state SMT as a multiplier | when partners are missing | S |
| group | two dead bands | one vote path + conflict state | call-order dependence | S |
| playbook | one setup kind | `sweep→FVG reclaim`, `compression→expansion` | trade scarcity | L |
| lenses | `num/ΣeffWeight` | true weighted mean; rank-based output | the score's whole scale | S |
| brain | verdict → constant | verdict prior + evidence-scaled conviction | the gate itself | M |
| engine | literal weights | `WEIGHTS`/`DAMPS` tables + continuous dampener | everything downstream | M |
| news | boolean risk | tri-state + size response | safety | S |
| notify | tombstone | — | — | — |
| primitive | primitive list | fixture snapshot | regression safety | S |

Cost: S ≤ 1 day, M ≤ 1 week, L > 1 week for one engineer with the replay harness.

## 2. The five to build first

**V-1 · Evidence-scaled conviction inside the verdict ([M18](../micros/m18-brain.md) B1).**
Keep the eleven verdict strings and their values as *priors*; add a monotone evidence term:
`conviction = base + 12·(evidenceScore/100) − 6`, clipped inside the verdict's band. It is the smallest change that
attacks the measured problem (ρ ≈ 0) without touching the gate or the UI, and it is testable on the existing replay
slice in one afternoon. If ρ does not move, that is a decisive negative result about the whole score.

**V-2 · True weighted mean in the lens vote ([M17](../micros/m17-lenses.md) L1).**
`final = Σ(score·wt)/Σ(wt)` with deadlock handled by returning `null` fitness on split mass. This removes the
`score/(0.35+0.65·s/100)` distortion that maps 10 → 24. Expect: lower absolute scores, wider spread, likely better rank
correlation. One line behind a flag; compare distributions before comparing ρ.

**V-3 · Sweep-conditioned reversals ([M11](../micros/m11-reversals.md) V1).**
A wick reversal that follows a pool sweep within 3 bars gets weight × 1.5; one with no pool context keeps base weight.
This joins two modules that already have the data and should raise precision on the highest-weighted lens.

**V-4 · Ranked zones and drivers ([M06](../micros/m06-zones.md) V1, [M19](../micros/m19-engine.md) E5).**
Consume the top zone per side and the top-*k* drivers per pillar instead of everything that fires. Reduces score noise
without changing any threshold — the natural pair to any softening ([C04](c04-overstrict-identifiers.md)).

**V-5 · A second setup kind ([M16](../micros/m16-playbook.md) V1).**
`sweep → FVG reclaim` and `compression → expansion` in `playbook.js`. This is the only entry-model variant that directly
addresses trade scarcity without lowering quality: it adds *distinct* setups rather than loosening the existing one.

## 3. Variant protocol (so 22 experiments are 22 tests, not 22 discoveries)

1. **One variant at a time on the committed replay slice** (one symbol, 3 months, ~2.5 min per run) — the loop already
   used for the entry-model work.
2. **Pre-register** the expected direction and the metric before running. Anything found after looking is exploratory
   and must be labelled so.
3. **Report three numbers**, always: Δρ (rank), Δ mean R, Δ trade count. A variant that raises R only by halving trade
   count has not been tested.
4. **Confirm on a second symbol** before promoting. A variant that only works on XAUUSD is a gold finding, not an engine
   finding.
5. **Log every attempt** in one table with outcome, including failures. The failures are the asset: they are the only
   defence against re-trying the same idea in three months.

## 4. What not to build

- **Another indicator lens.** Eight lenses is already more than the evidence supports; a ninth adds a vote, not
  information.
- **A neural model over the existing features.** With ~2,600 trades and ~40 effective independent regimes, a deep model
  would fit noise. Logistic on 16 features is the right ceiling for this sample size ([C01](c01-scoring-system.md)).
- **Full reinforcement learning for position sizing.** The reward signal is too sparse and the sample too small; a
  fixed-fractional rule with a regime multiplier captures most of the value.
