# Bias engine — system map

Read this first. Everything below was read from the code in this tree on 2026-12-12 and every
`file:line` was checked against the file it points at.

Scope of the "bias engine":

| Area | Path | Size |
|---|---|---|
| JS bias engine | `lib/bias/*.js` | 22 modules, 8,711 lines |
| Serve layer | `app/api/bias/route.js` | 1 route |
| UI | `components/BiasPanel.jsx`, `components/MiniBiasHeader.jsx` | 2 components |
| Consumer that trades on it | `lib/autonomous/scanner.js` | conviction gate at `lib/autonomous/scanner.js:271` |
| Python mirror | `quant_service/core/engine.py`, `quant_service/core/brain.py` | 808 + 510 lines |
| Parity contract | `quant_service/tests/test_bias_parity.py` | fixtures exported from JS |

---

## 1. What the engine returns

One object per symbol from `computeSymbolBias(symbol, frames, extras)` — `lib/bias/engine.js:52`.
The shape (verified at `lib/bias/engine.js:800-833`):

| Field | Meaning |
|---|---|
| `score` | −100..100 directional bias, produced by the lens vote |
| `lenses` | per-lens `{ label, score, fitness, n }` |
| `pillars` | grouped factor totals |
| `factors` | the 9 strongest drives, each `{ pillar, lens, label, dir, w, note }` |
| `damps` | dampener multipliers that were applied (`structure chop` etc.) |
| `ranges` | dealing ranges per timeframe (H4/H1/M15), premium/discount, coverage |
| `htfFvg`, `htfLiquidity`, `retracements` | structural context blocks |
| `liquidity` | draws above/below, sweeps |
| `brain` | the market thesis object from `evaluateMarketBrain` |
| `executionReadiness` | flattened copy of the trade-relevant brain fields (`lib/bias/engine.js:818-830`) |
| `at` | `Date.now()` at assembly time (`lib/bias/engine.js:832`) |

`brain` (`lib/bias/brain.js:26`) is what the autonomous trader consumes:

```
verdict, narrative, action, conviction, convictionBreakdown, primaryDrag,
allowedToLong, allowedToShort, invalidationPrice, targetDOL,
catalysts, blockReasons, conflicts, warning, h4CoveragePct, m15CoveragePct
```

`verdict` has 11 fixed values (`lib/bias/brain.js:423-608`): `BULLISH_REVERSAL_CONFIRMED`,
`BEARISH_REVERSAL_CONFIRMED`, `STRONG_BULLISH_EXPANSION`, `STRONG_BEARISH_EXPANSION`,
`EXHAUSTED_BULLISH`, `EXHAUSTED_BEARISH`, `BULLISH_PULLBACK_DEFENDED`,
`BEARISH_PULLBACK_DEFENDED`, `BULLISH_EQUILIBRIUM_ACCUMULATION`,
`BEARISH_EQUILIBRIUM_DISTRIBUTION`, `RANGE_EQUILIBRIUM_CHOP`.

---

## 2. Module inventory

Verified with `wc -l lib/bias/*.js`:

| Module | Lines | Role |
|---|---|---|
| `engine.js` | 1109 | orchestrator: `computeSymbolBias`, `classifySymbol`, `aggregate` |
| `brain.js` | 1041 | 11-verdict scenario ladder + conviction calibration (DBCC) |
| `liquidity.js` | 655 | draws, sweeps, QML, session mapping |
| `institutional.js` | 615 | institutional context drives |
| `primitive.js` | 556 | shared primitive factors |
| `htfFvg.js` | 535 | HTF fair-value-gap order flow |
| `htfLiquidity.js` | 519 | HTF liquidity, SMT divergence |
| `retracement.js` | 444 | retracement grading |
| `zones.js` | 412 | supply/demand zones |
| `context.js` | 411 | cross-asset / risk context, TTL caches |
| `ranges.js` | 400 | dealing ranges |
| `reversals.js` | 354 | reversal playbook drives |
| `buildup.js` | 327 | setup buildup |
| `volume.js` | 238 | volume lens |
| `lenses.js` | 218 | lens definitions, `lensVote`, `stability` |
| `data.js` | 214 | frame loading, closed-bar validation, caches |
| `structure.js` | 201 | swing structure, ranges, breaks |
| `group.js` | 165 | group pass helpers |
| `adaptive.js` | 151 | adaptive weighting |
| `playbook.js` | 78 | playbook labels |
| `news.js` | 62 | news events |
| `notify.js` | 6 | notification stub |

---

## 3. Runtime data flow

```
bridge / rates cache
      │  lib/bias/data.js  getFrames(symbol)
      ▼
closed-only frames per TF  (lib/bias/data.js:36 normalizeClosedBars, lib/bias/data.js:63 closed check)
      │
      ▼
computeSymbolBias  (lib/bias/engine.js:52)
      ├── per-lens drives from structure / liquidity / reversals / htfFvg / zones / volume / flow
      ├── lensVote(drives, fitness)            (lib/bias/lenses.js:87)   → score
      ├── dampeners  (structure chop 0.65, …)  (lib/bias/engine.js:692-)
      ├── evaluateMarketBrain(...)             (lib/bias/engine.js:772 → lib/bias/brain.js:26)
      │        base conviction constant + 20 additive rules → clamp(35,95)   (lib/bias/brain.js:792)
      └── stability(drives, fitness, score)    (lib/bias/lenses.js:197)  → expiry / confidence
      │
      ▼
aggregate(results)  (lib/bias/engine.js:886)   group pass over all symbols:
      category consensus ±8, currency strength matrix, USD spillover into metals, dampeners last
      │
      ▼
app/api/bias/route.js  → 60 s cache (app/api/bias/route.js:16), 24 symbols cap (app/api/bias/route.js:17)
      │
      ▼
lib/autonomous/scanner.js:271  macroConviction = brain.conviction ?? CONVICTION_FALLBACK
lib/autonomous/scanner.js:283  minConviction   = modelThresholds.minConviction ?? cfg.minConviction ?? 60
      │
      ▼
entry models (lib/autonomous/models.js) → gate → trade
```

The single most important line in the whole chain for P&L is `lib/autonomous/scanner.js:283`: whatever the bias
engine says, it reaches the trade only through the conviction comparison there.

---

## 4. The lens ensemble

`LENSES` (`lib/bias/lenses.js:23`) — eight lenses with fixed base weights:

| Lens | id | base weight |
|---|---|---|
| Structure | `structure` | 1.00 |
| Liquidity | `liquidity` | 1.00 |
| Reversal | `reversal` | 1.10 |
| FVG | `fvg` | 0.80 |
| Order Block | `ob` | 0.85 |
| S/R | `sr` | 0.90 |
| Volume | `volume` | 0.90 |
| Flow | `flow` | 0.70 |

`lensVote` (`lib/bias/lenses.js:87`) computes, per lens, a weighted sum over member drives, then combines:

```
num  = Σ  score_lens × weight_lens
den  = Σ  weight_lens × (0.35 + 0.65 × directionalConviction)
score = num / den            clamped to ±100
```

The asymmetry between `num` (uses `weight`) and `den` (uses the attenuated `effWeight`) is
deliberate per the in-code comment — a deadlocked lens keeps only 35 % of its denominator vote — but
it means `score` is **not** a weighted mean and its absolute value is not comparable across symbols
or sessions. Absolute thresholds such as `Math.abs(score) >= 15` appear throughout `engine.js` and
are therefore uncalibrated points, not probabilities (finding F6).

`stability` (`lib/bias/lenses.js:197`) re-runs the vote 200 times with seeded jitter and returns agreement;
it returns `null` when `|finalScore| < 5`.

---

## 5. The conviction model (the part that gates trades)

From `lib/bias/brain.js`:

1. `let conviction = 50` (`lib/bias/brain.js:59`) is the default.
2. The scenario ladder assigns a **fixed base constant** per verdict:
   `88` (`:424`, `:446`), `84` (`:466`, `:488`), `65` (`:508`, `:517`), `80` (`:528`, `:548`),
   `75` (`:570`, `:591`), `40` (`:608`).
   → **7 distinct base values**: 40, 50, 65, 75, 80, 84, 88.
3. The "Dynamic Conviction Breakdown" (DBCC) adds **7 bonuses** and **13 deductions**
   (arrays declared `lib/bias/brain.js:620-621`; rules through `lib/bias/brain.js:783`), values in whole points
   (e.g. `+3` SMT alignment, `−8` dead-zone timing).
4. `netConviction = clamp(round(base + Σbonus + Σdeduction), 35, 95)` (`lib/bias/brain.js:792`), then
   assigned back to `conviction` (`lib/bias/brain.js:793`).

So `conviction` is a hand-scored integer built from 7 labels plus 20 hand-weighted rules. It is a
**ranking label**, not a calibrated probability, and the measured evidence in
[03-conviction-analysis.md](03-conviction-analysis.md) confirms it carries no usable rank
information (pooled Spearman ρ = **0.004** on 2,637 trades).

---

## 6. The Python mirror and the parity contract

- `quant_service/core/engine.py` (808 lines) re-implements `compute_symbol_bias` and `aggregate`
  with the same lens ensemble (22 lens references).
- `quant_service/core/brain.py` (510 lines) re-implements `evaluate_market_brain` with the same
  **base constants** (`quant_service/core/brain.py:240-340`) but **no DBCC**: `grep -c "bonuses|deductions"` = **0**,
  and the return object has `conviction` only — no `net_conviction`, no `convictionBreakdown`,
  no `primaryDrag` (`quant_service/core/brain.py:397-420`).
- Parity is asserted by `quant_service/tests/test_bias_parity.py` against fixtures exported from
  JS. Its own docstring states the scope limit: the exporter calls `computeSymbolBias(symbol, frames)`
  with **no extras**, so SMT-divergence, risk-tape and news drives never fire in the parity fixtures.

Consequence: the two implementations agree on structural bias, and **disagree by construction on
conviction**. Anything that consumes the Python brain (backtests, `quant_service/backtest`, any
future service) is scoring a different number than production.

---

## 7. Determinism and caching

Good properties already present — keep them when changing anything:

- Pips, money and prices are handled in integers/parse-safe helpers throughout; no float thresholds
  on prices.
- `data.js` refuses unclosed or inconsistent bars (`lib/bias/data.js:63`), normalises to UTC, dedupes and
  returns `[]` instead of throwing on network failure.
- The lens stress test uses a seeded PRNG (mulberry32), so `stability` is reproducible.
- `data.js` has single-flight de-duplication for concurrent frame requests.

Known nondeterminism and staleness sources:

| Source | Where | Effect |
|---|---|---|
| `at: Date.now()` in the result | `lib/bias/engine.js:832` | result object is never byte-identical between runs |
| context / news TTL caches | `lib/bias/context.js:43`, `lib/bias/context.js:84`, `lib/bias/context.js:127` | a warm cache changes the drives that fire |
| route cache | `app/api/bias/route.js:16` (60 s), shared cache 15 min (`app/api/bias/route.js:32`) | served bias can be up to 15 min old |

The replay harness (`scripts/evidence/replay.mjs`) calls `evaluateSymbol`, not this API, so
caches do not affect evidence runs — but a live-vs-backtest comparison will differ for this reason.

---

## 8. Where behaviour is tested today

- **No CI**: there is no `.github/workflows` in this tree.
- **No test runner**: `package.json` has only `dev`, `build`, `start` — no `test` script.
- 45 root-level `test_*.mjs` scripts, 16 of which import `lib/bias`; they run with
  `node <file>.mjs` and print their own pass/fail banner.
- Bias-relevant ones, all run on 2026-12-12 with `node`:

| Script | Result |
|---|---|
| `bias-v4-test.mjs` (synthetic frames for the v5 lens engine) | `ALL PASS` |
| `test_lens_ensemble_audit.mjs` | 8/8 `PASS` |
| `test_master_bias_brain.mjs` | 73/73 `PASS` |
| `quant_service/tests/test_bias_parity.py` | not run — no Python env in this tree |

These tests prove **internal consistency** (labels, ranges, verdict mapping, lens saturation). None
of them measures whether the output predicts anything. That gap is the subject of
[02-findings.md](02-findings.md).
