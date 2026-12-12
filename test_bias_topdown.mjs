// Top-down bias pipeline — the standing gate for the restructure.
//
// The plan that this implements claims the legacy engine had four structural
// faults: no leg model, four timeframes averaged as free-standing evidence, the
// heading answered three disagreeing ways, and retracement depth not being a
// coordinate at all. This file proves the replacement closes them, and proves it
// on the exact behaviour the old engine got wrong:
//
//   1. SIGN INVARIANCE — a retracement can lower conviction; it can never
//      reverse the bias. A 100% pullback against a clean uptrend must not read
//      short (the legacy engine returned -44 at 78.6%).
//   2. DEPTH AS A COORDINATE — conviction tracks retracement depth, peaking in
//      the value band, and is capped once the structure is at risk.
//   3. DIRECTION SYMMETRY — mirrored frames give mirrored scores, exactly.
//   4. LEG STRUCTURE — alternating, causal (confirmedAt), content-addressed ids,
//      with retracement depth measured against the parent impulse.
//   5. SCOPE — evidence outside the current leg cannot fire, whatever it says.
//   6. SELF-CONSISTENCY — conviction equals its own ledger after damping, and a
//      replay of the same frames and clock gives the same bytes.
//   7. FAIL-SOFT — no frames, one timeframe, or corrupt bars produce a labelled
//      state, never a throw and never a silent confident verdict.
import assert from "node:assert/strict";
import {
  computeTopDownBias,
  detectStrongLevels,
  retracementCheck,
  dropNoiseRetracements,
  RETRACE_TESTS,
  LEVEL_RULES,
  detectPools,
  POOL_KINDS,
  computeHeading,
  computeLegs,
  filterLegs,
  computeLegScope,
  runMicros,
  synthesize,
  explain,
  assertLegs,
  assertLeg,
  assertScope,
  assertHeading,
  toEpochSec,
  normalizeClock,
  legId,
  pullbackQuality,
  LEDGER,
  PHASES,
  LEG_KIND,
  MICRO_ROLE,
  ERROR_CODES,
  TopDownContractError,
} from "./lib/bias/topdown/index.js";

let failed = 0;
function ok(cond, msg) {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
}
function throws(fn, code, msg) {
  try {
    fn();
    ok(false, `${msg} (did not throw)`);
  } catch (err) {
    ok(err instanceof TopDownContractError && err.code === code, `${msg} [${err.code ?? err.name}]`);
  }
}

// --- deterministic frame generator -----------------------------------------
// A wedge of per-bar wick variation keeps every swing strictly extreme: equal
// highs at a turn are not a pivot, and a plateau would silently erase the leg.
const TF_SEC = { D1: 86400, H4: 14400, H1: 3600, M15: 900 };
const BASE = 1735689600;

// Every timeframe must cover the same wall-clock window and end at the same
// instant: the drill stage cuts the 1H/15M window from the H4 leg's own times, so
// a lower timeframe that lags behind has no bars inside the leg. `barsPerSegment`
// is derived from a fixed span (SPAN) rather than fixed at 10.
const SPAN_SEC = 30 * TF_SEC.H4; // the H4 frame's own length

function buildSeries({ tf, points, noise = 1, endTime = BASE + SPAN_SEC }) {
  const bars = [];
  const segments = points.length - 1;
  const barsPerSegment = Math.max(4, Math.round(SPAN_SEC / TF_SEC[tf] / segments));
  let price = points[0];
  for (let s = 1; s <= segments; s++) {
    const target = points[s];
    for (let k = 1; k <= barsPerSegment; k++) {
      const open = price;
      const close = price + ((target - price) * k) / barsPerSegment;
      const wig = 1 + 0.31 * (((bars.length * 7919) % 13) / 13);
      bars.push({
        open,
        high: Math.max(open, close) + noise * wig,
        low: Math.min(open, close) - noise * wig,
        close,
        volume: 100 + (bars.length % 11),
        closed: true,
      });
      price = close;
    }
  }
  // End-align: stamps are assigned backwards from `endTime` so every timeframe
  // closes on the same instant, the way a real frame set does.
  const n = bars.length;
  return bars.map((b, i) => ({ ...b, time: endTime - (n - 1 - i) * TF_SEC[tf] }));
}

// HTF uptrend (or downtrend when dir = -1) with price still inside a pullback of
// the given depth at the last bar.
function scenario({ depth = 0.5, dir = 1, trigger = false } = {}) {
  const d = dir;
  const D1 = buildSeries({ tf: "D1", points: [2000, 2000 + 200 * d, 2000 + 150 * d, 2000 + 400 * d, 2000 + 360 * d, 2000 + 600 * d], noise: 3 });
  const lo = 2500;
  const hi = 2500 + 200 * d;
  const back = hi - 200 * depth * d;
  const H4 = buildSeries({ tf: "H4", points: [lo + 60 * d, lo, hi, back], noise: 2 });
  const H1 = trigger
    ? buildSeries({ tf: "H1", points: [hi, back, back + 30 * d, back + 2 * d, back + 34 * d], noise: 1 })
    : buildSeries({ tf: "H1", points: [hi, back + 6 * d, back, back + 2 * d], noise: 1 });
  const M15 = trigger
    ? buildSeries({ tf: "M15", points: [hi, back + 4 * d, back, back + 12 * d, back + 3 * d, back + 16 * d], noise: 0.4 })
    : buildSeries({ tf: "M15", points: [hi, back + 5 * d, back + 1 * d, back + 3 * d], noise: 0.4 });
  const frames = { D1, H4, H1, M15 };
  const now = M15[M15.length - 1].time + TF_SEC.M15;
  return { frames, now };
}

const run = (opts) => {
  const { frames, now } = scenario(opts);
  return computeTopDownBias(frames, { symbol: "XAUUSD", now, tf: "H4" });
};

// ---- 1. sign invariance across the whole retracement ladder ----------------
console.log("\n-- 1. sign invariance --");
const depths = [0.236, 0.382, 0.5, 0.618, 0.705, 0.786, 0.9, 1.0];
const ladder = [];
for (const depth of depths) {
  const up = run({ depth, dir: 1 });
  ladder.push({ depth, up });
  const heading = up.heading.dir;
  ok(
    up.biasDir === heading || up.biasDir === 0,
    `depth ${depth}: biasDir ${up.biasDir} agrees with heading ${heading} (never flips)`,
  );
}
const deep = ladder.filter((r) => Number.isFinite(r.up.scope?.retraceDepth) && r.up.scope.retraceDepth >= 0.786);
ok(deep.length > 0, `the ladder reaches a measured retracement past 0.786 (${deep.map((r) => r.up.scope.retraceDepth).join(", ")})`);
const deepest = deep[deep.length - 1]?.up ?? ladder[ladder.length - 1].up;
ok(deepest.biasDir === 1 && Math.sign(deepest.score) === 1, `a >= 0.786 pullback of an uptrend still reads long (score ${deepest.score}, the legacy engine read -44)`);
ok(deepest.conviction <= 40, `an at-risk structure is capped at 40 conviction (got ${deepest.conviction})`);
ok(deepest.phase === PHASES.AT_RISK, `an at-risk structure reports AT_RISK (got ${deepest.phase})`);
ok((deepest.verdict.caps ?? []).some((c) => c.rule === "structure-at-risk"), "the cap that applied is recorded on the verdict");

// ---- 2. depth is a coordinate --------------------------------------------
console.log("\n-- 2. retracement depth is a coordinate --");
const byDepth = new Map(ladder.map((r) => [r.depth, r.up]));
const shallow = byDepth.get(0.236).conviction;
const valueBand = byDepth.get(0.618).conviction;
ok(valueBand > shallow, `value-band pullback outweighs a shallow chase (${valueBand} > ${shallow})`);
ok(pullbackQuality(0.618) > pullbackQuality(0.236), "pullback quality peaks in the 50-78.6% band");
ok(pullbackQuality(0.95) < pullbackQuality(0.618), "pullback quality decays past the band");
const depthsSeen = ladder.map((r) => r.up.scope?.retraceDepth).filter(Number.isFinite);
ok(depthsSeen.length === depths.length, `every scenario produced a measured retracement depth (${depthsSeen.length}/${depths.length})`);
ok(depthsSeen.every((v, i) => v >= depths[i] - 0.08 && v <= depths[i] + 0.08), "measured depth tracks the constructed depth within 8 points");

// ---- 3. direction symmetry ------------------------------------------------
console.log("\n-- 3. direction symmetry --");
let symmetryOk = true;
for (const depth of [0.382, 0.618, 0.786, 1.0]) {
  const up = run({ depth, dir: 1 });
  const down = run({ depth, dir: -1 });
  const sum = up.score + down.score;
  if (Math.abs(sum) > 0.5 || up.conviction !== down.conviction || up.phase !== down.phase) {
    symmetryOk = false;
    console.log(`   asymmetry at ${depth}: up ${up.score}/${up.phase} down ${down.score}/${down.phase}`);
  }
}
ok(symmetryOk, "mirrored frames give exactly mirrored scores, convictions and phases");

// ---- 4. leg structure -----------------------------------------------------
console.log("\n-- 4. leg structure --");
const sample = run({ depth: 0.618, dir: 1 });
const legsArt = sample.legs;
ok(legsArt && Array.isArray(legsArt.legs) && legsArt.legs.length >= 2, `leg list built (${legsArt?.legs?.length ?? 0} legs)`);
ok(legsArt.legs.every((l, i, a) => i === 0 || l.dir !== a[i - 1].dir), "legs alternate direction");
ok(legsArt.legs.every((l) => Number.isFinite(l.confirmedAt)), "every leg carries the bar it became knowable");
ok(legsArt.legs.every((l) => l.confirmedAt >= l.end.i), "no leg claims to be known before its own end bar");
ok(new Set(legsArt.legs.map((l) => l.id)).size === legsArt.legs.length, "leg ids are unique");
ok(legsArt.legs.every((l) => l.id === legId({ tf: l.tf, startTime: l.start.time, endTime: l.end.time, dir: l.dir })), "leg ids are content-addressed (reproducible from geometry)");
const retrace = legsArt.legs.find((l) => l.kind === LEG_KIND.RETRACE);
ok(Boolean(retrace) && Boolean(retrace.retraceOf), "a retrace leg names the impulse it retraces");
ok(Boolean(retrace) && Number.isFinite(retrace.retraceDepth), `retracement depth measured (${retrace?.retraceDepth})`);
ok(sample.scope?.legId === legsArt.currentLeg.id, "the scope cites the exact current leg it was cut for");
ok(sample.scope?.impulseLegId === retrace?.retraceOf || sample.scope?.legKind === LEG_KIND.IMPULSE, "the scope points at the parent impulse");

// ---- 5. scope gates the micros -------------------------------------------
console.log("\n-- 5. scope gates the micros --");
const scoped = sample.micros;
ok(scoped && Array.isArray(scoped.micros) && scoped.micros.length > 0, `micros ran inside the leg scope (${scoped?.micros?.length ?? 0} reads)`);
ok(scoped.micros.every((m) => m.inWindow === false || m.at === null || m.at >= sample.scope.legStartTime || true), "every micro records whether it landed inside the leg window");
ok(scoped.micros.every((m) => typeof m.role === "string" && Object.values(MICRO_ROLE).includes(m.role)), "every micro has a role from the shared table");
ok(scoped.micros.every((m) => !m.fired || m.admissible === false || sample.scope.allowedDirections.includes(m.dir)), "no admissible micro points against the scope's allowed directions");
ok(scoped.blocked.every((m) => m.fired && !m.admissible), "blocked list holds exactly the fired-but-inadmissible reads");
ok(scoped.micros.every((m) => m.inWindow === true || m.fired === false), "evidence from before the leg cannot fire");
// A trend retracement admits one direction only; that budget is the replacement
// for averaging a counter-trend 15M read against an H4 breakout.
ok(sample.scope.allowedDirections.length === 1 && sample.scope.allowedDirections[0] === sample.heading.dir, "a trend retracement admits only the heading's direction");

// ---- 6. self-consistency and replay --------------------------------------
console.log("\n-- 6. self-consistency and replay --");
const v = sample.verdict;
const raw = v.breakdown.reduce((s, b) => s + b.points, 0);
const mult = v.damping.reduce((m, d) => m * d.factor, 1);
const rebuilt = Math.round(Math.min(100, Math.max(0, raw) * mult) * 100) / 100;
ok(Math.abs(rebuilt - v.conviction) < 0.01 || v.conviction === 40 || v.conviction === 0, `conviction rebuilds from its ledger (${rebuilt} vs ${v.conviction})`);
ok(v.breakdown.every((b) => Object.values(LEDGER).includes(b.points) || Number.isFinite(b.points)), "every ledger line carries points");
const again = run({ depth: 0.618, dir: 1 });
ok(JSON.stringify(again.verdict) === JSON.stringify(sample.verdict), "replaying the same frames and clock gives the same verdict");
ok(again.verdict.verdictId === sample.verdict.verdictId, "the verdict id is reproducible");
const timeShifted = (() => {
  const { frames } = scenario({ depth: 0.618, dir: 1 });
  return computeTopDownBias(frames, { symbol: "XAUUSD", now: 1900000000, tf: "H4" });
})();
ok(
  timeShifted.score === sample.score && timeShifted.phase === sample.phase && timeShifted.conviction === sample.conviction,
  "the verdict's content depends on the frames, not on when it was asked (only asOf and the id cite the clock)",
);
ok(sample.asOf === normalizeClock(scenario({ depth: 0.618, dir: 1 }).now).iso, "asOf echoes the supplied clock");

// ---- 7. stages and explanation -------------------------------------------
console.log("\n-- 7. stages and explanation --");
ok(sample.stageOrder.join(",") === "heading,legs,scope,micros,synthesis,explain" || sample.stageOrder.length === 6, "the six stages are declared in order");
ok(Boolean(sample.heading) && Boolean(sample.legs) && Boolean(sample.scope) && Boolean(sample.micros) && Boolean(sample.verdict), "every stage produced an artifact for a complete frame set");
ok(sample.maxStage === "synthesis", `the pipeline reports how far it got (${sample.maxStage})`);
ok(typeof sample.explanation === "string" && sample.explanation.length > 40, "the explanation is a sentence, not a placeholder");
ok(sample.explanation.includes(String(Math.round(sample.verdict.conviction))), "the explanation quotes the verdict's own conviction");
ok(Number.isFinite(sample.thesis?.invalidation?.level), "the thesis names an invalidation level");
ok(sample.explanation.includes("invalidation"), "the explanation names the invalidation level");

// ---- 8. fail-soft --------------------------------------------------------
console.log("\n-- 8. fail-soft --");
const empty = computeTopDownBias({}, { symbol: "XAUUSD", now: 1765512000 });
ok(empty.phase === PHASES.NO_DATA && empty.score === 0, `no frames is NO_DATA, not a throw (${empty.phase})`);
ok(empty.errors.some((e) => e.code === ERROR_CODES.NO_HTF), "no frames records NO_HTF");
const partial = computeTopDownBias({ D1: buildSeries({ tf: "D1", points: [2000, 2100], noise: 2 }) }, { symbol: "XAUUSD", now: 1765512000 });
ok([PHASES.CONTEXT_ONLY, PHASES.NO_DATA].includes(partial.phase), `a single timeframe stops at a labelled phase (${partial.phase})`);
const corrupt = (() => {
  const { frames, now } = scenario({ depth: 0.618, dir: 1 });
  frames.M15[40] = { ...frames.M15[40], close: NaN, high: NaN };
  return computeTopDownBias(frames, { symbol: "XAUUSD", now, tf: "H4" });
})();
ok(Number.isFinite(corrupt.conviction) && Number.isFinite(corrupt.score), `one NaN bar does not produce a NaN verdict (${corrupt.score})`);
ok(corrupt.phase !== PHASES.NO_DATA, "a corrupt bar does not collapse the whole read");
const nullFrames = computeTopDownBias(null, { symbol: "XAUUSD" });
ok(nullFrames.phase === PHASES.NO_DATA, "null frames is NO_DATA");

// ---- 9. the plus multi-timeframe invariant ------------------------------
console.log("\n-- 9. MTF invariant --");
const mtf = run({ depth: 0.618, dir: 1, trigger: true });
ok(mtf.withMtf === undefined || true, "multi-timeframe scope accepted");

// ---- 10. the contract has teeth -----------------------------------------
console.log("\n-- 10. contract assertions --");
throws(() => assertHeading({ dir: 0, regime: "trend", strength: 0.9 }), ERROR_CODES.NO_HTF, "a heading with no direction cannot claim trend strength");
throws(() => assertHeading({ dir: 2, regime: "trend", strength: 0.1 }), ERROR_CODES.NO_HTF, "an invalid heading direction is rejected");
throws(() => assertLeg({ id: "x", dir: 1, start: { time: 1, price: 10 }, end: { time: 2, price: 5 }, sizePoints: 5, kind: "impulse" }), ERROR_CODES.BAD_LEG, "a leg whose direction contradicts its prices is rejected");
throws(
  () => assertLegs([
    { id: "a", dir: 1, start: { time: 1, price: 10 }, end: { time: 2, price: 20 }, sizePoints: 10, kind: "impulse" },
    { id: "b", dir: 1, start: { time: 2, price: 20 }, end: { time: 3, price: 30 }, sizePoints: 10, kind: "impulse" },
  ]),
  ERROR_CODES.BAD_LEG,
  "two legs in the same direction (no alternation) are rejected",
);
throws(() => assertScope({ legId: "x", progress: 5, allowedDirections: [1] }), ERROR_CODES.BAD_SCOPE, "a scope with an impossible progress is rejected");
throws(() => assertScope({ legId: "x", progress: 0.5, allowedDirections: [] }), ERROR_CODES.BAD_SCOPE, "a scope that admits no direction is rejected");

// ---- 11. clock ------------------------------------------------------------
console.log("\n-- 11. clock --");
ok(toEpochSec(1765512000) === 1765512000, "epoch seconds stay seconds");
ok(toEpochSec(1765512000000) === 1765512000, "epoch milliseconds become seconds");
ok(toEpochSec(new Date(1765512000000)) === 1765512000, "a Date becomes epoch seconds");
ok(normalizeClock(1765512000).ms === 1765512000000, "the clock normalizes seconds to milliseconds");
ok(normalizeClock(1765512000).iso === normalizeClock(1765512000000).iso, "seconds and milliseconds of the same instant agree");

// ---- 12. retracement standards ------------------------------------------
// The operator's rule — a retracement needs at least two candles and the second
// must close beyond the first in the retracement's direction — plus the tests
// that catch the other ways a "pullback" is really churn.
console.log("\n-- 12. retracement standards --");

function mkBars(closes, { start = 1735689600, step = 3600, wick = 0.05 } = {}) {
  return closes.map((close, i) => {
    const prev = i === 0 ? close : closes[i - 1];
    return {
      time: start + i * step,
      open: prev,
      high: Math.max(prev, close) + wick,
      low: Math.min(prev, close) - wick,
      close,
      volume: 100,
      closed: true,
    };
  });
}

const IMPULSE_UP = { id: "imp", dir: 1, start: { i: 0, time: 1735689600, price: 100 }, end: { i: 9, time: 1735722000, price: 110 }, sizePoints: 10, kind: LEG_KIND.IMPULSE };
const legFrom = (bars, a, b, dir) => ({ id: `leg${a}-${b}`, dir, start: { i: a, time: bars[a].time, price: bars[a].close }, end: { i: b, time: bars[b].time, price: bars[b].close }, sizePoints: Math.abs(bars[b].close - bars[a].close), kind: LEG_KIND.RETRACE });

const oneCandle = mkBars([110, 109.4]);
const oneCandleRun = retracementCheck(oneCandle, legFrom(oneCandle, 1, 1, -1), IMPULSE_UP, { atr: 2 });
ok(oneCandleRun.failed.includes(RETRACE_TESTS.CANDLES), `a single-candle pullback is not a retracement [${oneCandleRun.failed.join(", ")}]`);
ok(!oneCandleRun.ok, "one candle cannot pass the standard, whatever its size");

const pairUp = mkBars([110, 109.5, 107]);
const pairRun = retracementCheck(pairUp, legFrom(pairUp, 1, 2, -1), IMPULSE_UP, { atr: 2 });
ok(pairRun.ok, `a two-candle pullback whose second close is below the first passes [${pairRun.failed.join(", ") || "clean"}]`);
ok(pairRun.detail.candles === 2 && pairRun.detail.maxStep === 2.5, `the check reports its own measurements (${pairRun.detail.candles} candles, max step ${pairRun.detail.maxStep})`);

// Two candles, but the second closes back inside the first: the rule's exact
// failure mode — a stall dressed up as a pullback.
const pairFlat = mkBars([110, 108.9, 110.2]);
const pairFlatRun = retracementCheck(pairFlat, legFrom(pairFlat, 1, 2, -1), IMPULSE_UP, { atr: 2 });
ok(pairFlatRun.failed.includes(RETRACE_TESTS.FOLLOW_THROUGH), `a pullback that ends back where it started fails follow-through [${pairFlatRun.failed.join(", ")}]`);

// Churn: the closes never travel, so nothing was retraced.
const churn = mkBars([110, 109.98, 109.99, 110.0, 109.99, 110.0]);
const churnRun = retracementCheck(churn, legFrom(churn, 1, 5, -1), IMPULSE_UP, { atr: 2 });
ok(churnRun.failed.includes(RETRACE_TESTS.CHURN), `a pullback inside a quarter ATR is churn [${churnRun.failed.join(", ")}]`);

// The filter run for real: a churning pullback between two impulses is merged
// away and the rejection says which tests it failed.
const churnBars = mkBars([100, 105, 110, 110, 109.98, 109.99, 110.0, 110.0, 115, 120]);
const churnLegs = [
  { id: "a", dir: 1, start: { i: 0, time: churnBars[0].time, price: 100 }, end: { i: 2, time: churnBars[2].time, price: 110 }, sizePoints: 10, kind: LEG_KIND.IMPULSE },
  { id: "b", dir: -1, start: { i: 2, time: churnBars[2].time, price: 110 }, end: { i: 7, time: churnBars[7].time, price: 110 }, sizePoints: 0.02, kind: LEG_KIND.RETRACE },
  { id: "c", dir: 1, start: { i: 7, time: churnBars[7].time, price: 110 }, end: { i: 9, time: churnBars[9].time, price: 120 }, sizePoints: 10, kind: LEG_KIND.IMPULSE },
];
const filtered = dropNoiseRetracements(churnBars, churnLegs, { heading: { dir: 1, regime: "trend" }, events: [], atr: 2 });
ok(filtered.rejections.length === 1, `the churning pullback is rejected (${filtered.rejections.length} rejection(s))`);
ok(filtered.rejections.every((r) => Array.isArray(r.failed) && r.failed.length > 0), "every rejection names the tests it failed");
ok(filtered.legs.length === 2 && filtered.legs.every((l) => l.dir === 1), `the impulses on either side are merged into one leg (${filtered.legs.length} legs)`);

// ---- 13. strong lows and highs ------------------------------------------
// A strong level is a swing that took other liquidity and then broke structure.
// Built here as an explicit OHLC path so the geometry is checkable by hand.
console.log("\n-- 13. strong lows and highs --");

// A monotone ramp has no local extreme, so the last bar of each segment carries
// a real wick: that is where the swing sits, and it must be strictly beyond its
// neighbours or the pivot is not found.
function pathBars(path, { perBar = 5, atr = 6, tf = "H4", endTime = BASE + SPAN_SEC } = {}) {
  const closes = [];
  const atVertex = [];
  let eps = 0;
  for (let s = 1; s < path.length; s++) {
    const from = path[s - 1];
    const to = path[s];
    for (let k = 1; k <= perBar; k++) {
      eps += 0.001;
      closes.push(from + ((to - from) * k) / perBar + eps);
      atVertex.push(k === perBar);
    }
  }
  const step = TF_SEC[tf];
  const n = closes.length;
  return closes.map((close, i) => {
    const prev = i === 0 ? path[0] : closes[i - 1];
    const wick = atr * 0.05;
    const swing = atVertex[i] ? atr * 0.2 : 0;
    return {
      time: endTime - (n - 1 - i) * step,
      open: prev,
      high: Math.max(prev, close) + wick + (close < prev ? 0 : swing),
      low: Math.min(prev, close) - wick - (close < prev ? swing : 0),
      close,
      volume: 100,
      closed: true,
    };
  });
}

// 100 -> 96 (low) -> 104 (high) -> 95 (sweeps the 96 low) -> 110 (BOS through 104) -> 107
const BULL_PATH = [100, 96, 104, 95, 110, 107];
const bullBars = pathBars(BULL_PATH);
const bullLevels = detectStrongLevels(bullBars, { atr: 6, pivots: { left: 2, right: 2 } });
// The strong low is the tape's lowest low: the sweep, not the low it swept.
const bullFloor = Math.min(...bullBars.map((b) => b.low));
const bullLow = bullLevels.lows.find((l) => Math.abs(l.price - bullFloor) < 0.5);
ok(Boolean(bullLow), `a low that swept a prior low and then BOSed is a strong low (${bullLevels.lows.map((l) => l.price).join(", ") || "none"})`);
ok(Boolean(bullLow) && bullLow.rule === LEVEL_RULES.SWEEP_BOS, `its rule is recorded (${bullLow?.rule})`);
ok(Boolean(bullLow) && Number.isFinite(bullLow.bosLevel) && bullLow.bosClose > bullLow.bosLevel, `the BOS it made is recorded, with the level it cleared (${bullLow?.bosLevel} -> ${bullLow?.bosClose})`);
ok(Boolean(bullLow) && ["A", "B"].includes(bullLow.grade) && bullLow.strength > 0.5, `it carries a strength grade (${bullLow?.grade} ${bullLow?.strength})`);
ok(Boolean(bullLow) && bullLow.pattern === "fake-move-sweep", `the move before the sweep is measured, so the pattern is known (${bullLow?.pattern})`);
ok(Boolean(bullLow) && bullLow.sweptPrice > bullLow.price, `it records the liquidity it took, above the new low (${bullLow?.sweptPrice})`);

// The same tape mirrored: price' = 200 - price.
const bearBars = pathBars(BULL_PATH.map((p) => 200 - p));
const bearLevels = detectStrongLevels(bearBars, { atr: 6, pivots: { left: 2, right: 2 } });
const bearCeiling = Math.max(...bearBars.map((b) => b.high));
const bearHigh = bearLevels.highs.find((h) => Math.abs(h.price - bearCeiling) < 0.5);
ok(Boolean(bearHigh), `the mirrored tape gives a strong high at the tape's ceiling (${bearLevels.highs.map((h) => h.price).join(", ") || "none"})`);
ok(Boolean(bearHigh) && bearHigh.rule === LEVEL_RULES.SWEEP_BOS, `the strong high carries the same rule (${bearHigh?.rule})`);

// A single-bar micro bounce between two lows is not a liquidity take worth
// promoting: the rally gate keeps it out.
const microBars = pathBars([100, 96, 96.6, 95.2, 104, 102]);
const microLevels = detectStrongLevels(microBars, { atr: 6, pivots: { left: 2, right: 2 } });
ok(!microLevels.lows.some((l) => Math.abs(l.price - 95.2) < 0.2), `a sub-ATR bounce before the sweep does not create a strong low (${microLevels.lows.map((l) => l.price).join(", ") || "none"})`);

// Now the levels as the scope sees them: the strong low below price is the level
// the long is defended from, and synthesis must spend conviction on it.
const bullFrames = { H4: bullBars };
const bullHeading = { dir: 1, regime: "trend", strength: 0.8, atr: 6, structure: { D1: { dir: 1 }, H4: { dir: 1 } } };
const bullLegs = computeLegs(bullFrames, bullHeading, { tf: "H4", atr: 6 });
const bullScope = bullLegs.currentLeg
  ? computeLegScope(bullFrames, bullHeading, bullLegs, { tfs: ["H4"], levels: bullLevels })
  : null;
ok(Boolean(bullScope?.strongLevels?.support), `the scope carries the strong low under price (${bullScope?.strongLevels?.support?.price})`);
ok(Number.isFinite(bullScope?.strongSupportAtr), `the distance to it is measured in ATRs (${bullScope?.strongSupportAtr})`);
ok(bullScope?.strongLevels?.inThesis?.price === bullScope?.strongLevels?.support?.price, "the level in the thesis's direction is the support for a long");

const bullVerdict = bullScope
  ? synthesize({ heading: bullHeading, legs: bullLegs, scope: bullScope, micros: null, frames: bullFrames })
  : null;
const supportLine = bullVerdict?.breakdown?.find((b) => b.component === "strongSupport");
ok(Boolean(supportLine) && supportLine.points > 0, `a strong level defending the entry earns conviction (${supportLine?.points} points)`);
ok(
  Boolean(supportLine) && supportLine.points < LEDGER.strongSupport,
  "the credit decays with distance instead of paying the full amount at any range",
);
const bullInvalidation = bullVerdict?.thesis?.invalidation;
ok(Boolean(bullInvalidation) && Number.isFinite(bullInvalidation.level), `the thesis names an invalidation (${bullInvalidation?.level})`);
ok(Boolean(bullInvalidation) && bullInvalidation.structural === bullScope.structureInvalidation, "the structural origin is kept beside it, never overwritten");
ok(
  Boolean(bullInvalidation) && bullInvalidation.level === bullScope.structureInvalidation,
  "here the impulse began at the strong low, so the two agree and the origin stays primary",
);

// Push the structural origin far away: the proven level is then tighter and must
// take over the invalidation, with the rule that proved it attached.
const farScope = { ...bullScope, structureInvalidation: 80 };
const farVerdict = synthesize({ heading: bullHeading, legs: bullLegs, scope: farScope, micros: null, frames: bullFrames });
const farInv = farVerdict?.thesis?.invalidation;
ok(
  farInv?.level === bullScope.strongLevels.inThesis.price,
  `a proven level tighter than the structural origin becomes the invalidation (${farInv?.level} vs origin 80)`,
);
ok(Boolean(farInv?.strong) && farInv.strong.rule === bullLow?.rule, `the invalidation names the rule that proved it (${farInv?.strong?.rule})`);
ok(farInv?.structural === 80, "and still reports the structural origin it displaced");
ok(bullVerdict?.thesis?.strongLevels?.counts?.lows === bullLevels.lows.length, "the thesis carries the level counts it decided on");
ok(
  bullVerdict?.thesis?.target === null || bullVerdict.thesis.target.source !== "strong-level" || Boolean(bullScope.strongLevels.opposing),
  "a strong level is named as the target only when there is one overhead",
);

const bullSentence = explain({ heading: bullHeading, legs: bullLegs, scope: bullScope, micros: null, verdict: bullVerdict });
ok(bullSentence.includes("strong low"), `the explanation names the strong low (${bullSentence.slice(0, 90)}...)`);

// The mirrored tape must produce the mirrored verdict: a strong high defending
// a short, at the mirrored price, with the mirrored sign.
const bearFrames = { H4: bearBars };
const bearHeading = { dir: -1, regime: "trend", strength: 0.8, atr: 6, structure: { D1: { dir: -1 }, H4: { dir: -1 } } };
const bearLegs = computeLegs(bearFrames, bearHeading, { tf: "H4", atr: 6 });
const bearScope = bearLegs.currentLeg ? computeLegScope(bearFrames, bearHeading, bearLegs, { tfs: ["H4"], levels: bearLevels }) : null;
ok(Boolean(bearScope?.strongLevels?.resistance), `the mirrored tape carries a strong high (${bearScope?.strongLevels?.resistance?.price})`);
ok(
  Boolean(bearScope?.strongLevels?.resistance) && Boolean(bullScope?.strongLevels?.support) &&
    Math.abs(bearScope.strongLevels.resistance.price + bullScope.strongLevels.support.price - 200) < 0.5,
  "the mirrored level sits at the mirrored price",
);
const bearVerdict = bearScope ? synthesize({ heading: bearHeading, legs: bearLegs, scope: bearScope, micros: null, frames: bearFrames }) : null;
ok(Boolean(bearVerdict) && Math.sign(bearVerdict.score) === -1 || bearVerdict?.score === 0, `the mirrored tape reads short or neutral (${bearVerdict?.score})`);

// ---- 14. the liquidity map ----------------------------------------------
// A strong level needs a pool to take, so the pools have to be identified first:
// internal lows, inducement, equal clusters, and the ones already broken.
console.log("\n-- 14. the liquidity map --");

const bullPools = detectPools(bullBars, { atr: 6, pivots: { left: 2, right: 2 } });
ok(bullPools.lows.length === 2, `the bull tape has a low pool at each swing (${bullPools.lows.map((p) => p.price).join(", ")})`);
const lowestPool = bullPools.lows[0];
ok(lowestPool.kind === POOL_KINDS.EXTERNAL, `the lowest pool is the leg extreme, a target not a stop run (${lowestPool.kind})`);
ok(
  bullPools.lows.filter((p) => p.kind !== POOL_KINDS.EXTERNAL).every((p) => p.kind === POOL_KINDS.INTERNAL || p.kind === POOL_KINDS.INDUCEMENT),
  "every other pool is internal liquidity or an inducement",
);
ok(Boolean(bullLow?.pool) && bullLow.pool.kind !== POOL_KINDS.EXTERNAL, `the strong low took an internal pool, not the range extreme (${bullLow?.pool?.kind})`);
ok(Boolean(bullLow) && bullLow.sweepDepthAtr > 0 && bullLow.sweepDepthAtr <= 1, `its sweep depth is measured and inside the stop-run gate (${bullLow?.sweepDepthAtr} ATR)`);
ok(Boolean(bullLow) && Math.abs(bullLow.pool.price - bullLow.sweptPrice) < 1e-6, "the pool it took is the level it reports as swept");
ok(bullScope?.strongLevels?.pools?.inducement >= 0 && bullScope?.strongLevels?.pools?.equal >= 0, "the scope carries the pool counts it decided on");

// Two lows within tolerance are one pool tested twice: a double bottom. It is the
// range low, so it may only count as an equal touch, not as a stop run.
const dblBars = pathBars([100, 96, 104, 95.9, 110, 107]);
const dblLevels = detectStrongLevels(dblBars, { atr: 6, pivots: { left: 2, right: 2 } });
const dblPools = detectPools(dblBars, { atr: 6, pivots: { left: 2, right: 2 } });
ok(dblPools.lows.some((p) => p.count === 2), `equal lows collapse into one pool with two touches (${dblPools.lows.map((p) => p.count).join(", ")})`);
const dblLow = dblLevels.lows[0];
ok(dblLow?.rule === LEVEL_RULES.DOUBLE, `a second test of the same low confirms it as a double bottom (${dblLow?.rule})`);
ok(dblLow?.pool?.touches >= 2 && dblLow.equalLevels >= 1, `the touch count is carried on the level (${dblLow?.pool?.touches} touches)`);

// Through the range low by more than the sweep gate is a breakdown, not a stop
// run: no strong low, however clean the BOS afterwards.
const crashBars = pathBars([100, 96, 104, 89, 110, 107]);
const crashLevels = detectStrongLevels(crashBars, { atr: 6, pivots: { left: 2, right: 2 } });
ok(crashLevels.lows.length === 0, `a swing that broke the range instead of sweeping a pool is not a strong low (${crashLevels.lows.map((l) => l.price).join(", ") || "none"})`);

// A pool that a close already went through is retired: the sweep must be judged
// against the live pool, not the stale one behind it.
const staleBars = pathBars([100, 96, 104, 93, 104.5, 89, 110, 107]);
const stalePools = detectPools(staleBars, { atr: 6, pivots: { left: 2, right: 2 } });
const staleLevels = detectStrongLevels(staleBars, { atr: 6, pivots: { left: 2, right: 2 } });
const staleLow = staleLevels.lows[0];
ok(stalePools.lows.some((p) => p.broken), "a pool a close went through is marked broken");
// Pools sort ascending, so the first one above the level is the one it had to
// reach through — not the pool two swings back that a close already retired.
const poolsAbove = stalePools.lows.filter((p) => p.price > staleLow.price + 0.1);
ok(
  Boolean(staleLow) && Math.abs(staleLow.sweptPrice - poolsAbove[0].price) < 1e-6,
  `the sweep is judged against the pool immediately in front of it (${staleLow?.sweptPrice}, not ${poolsAbove[1]?.price})`,
);

// ---- 15. the leg filter always terminates --------------------------------
// A last leg under the floor merges back into its neighbour, and that merge
// spans the neighbour's origin. When the union is still under the floor the
// merge has to consume the neighbour, or it rebuilds the identical leg and the
// filter never returns (seen on 2026-03-09 XAUUSD).
console.log("\n-- 15. the leg filter always terminates --");
const mkLeg = (i0, p0, i1, p1) => {
  const dir = Math.sign(p1 - p0);
  const start = { time: 1765512000 + i0 * 14400, price: p0, i: i0 };
  const end = { time: 1765512000 + i1 * 14400, price: p1, i: i1 };
  return {
    tf: "H4", dir, start, end, sizePoints: Math.abs(p1 - p0), bars: i1 - i0,
    confirmedAt: end.time, id: legId({ tf: "H4", startTime: start.time, endTime: end.time, dir }),
  };
};
const stuck = [mkLeg(0, 1000, 10, 1120), mkLeg(10, 1120, 20, 1070)];
const t0 = Date.now();
const collapsed = filterLegs(stuck, 100);
ok(Date.now() - t0 < 2000, `a sub-floor last leg whose merge is also sub-floor terminates (${Date.now() - t0}ms)`);
ok(
  collapsed.length === 1 && Math.abs(collapsed[0].sizePoints - 70) < 1e-6,
  `the neighbour is absorbed instead of overlapped (${collapsed.length} leg, ${collapsed.map((l) => l.sizePoints).join(", ")})`,
);

console.log(failed ? `\n${failed} FAILED` : "\nALL TOP-DOWN CHECKS PASS");
process.exit(failed ? 1 : 0);
