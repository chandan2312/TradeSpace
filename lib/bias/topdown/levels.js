// Strong highs and strong lows.
//
// A swing point is only *strong* if taking the liquidity around it was followed
// by a break of structure in the opposite direction. That single test covers the
// cases a discretionary trader names separately, and it is why a level is worth
// more than a pivot:
//
//   1. SWEEP + BOS — the retracement sweeps the liquidity resting at the trend
//      leg's own swing (a consolidation low, an equal-lows cluster) and then
//      closes through the high that formed before it. The swept low is strong:
//      the market took the stops and *accepted* the other way.
//   2. FAKE MOVE, THEN SWEEP + BOS — the retracement prints a first reversal
//      move, price returns to sweep the origin of that move, makes a new
//      extreme, then breaks structure. The new extreme is strong and the earlier
//      one is not. A tiny bounce is not a "first move": it must clear
//      `minRallyAtr` and last at least `minRallyBars` bars, or this rule would
//      promote every one-bar wiggle.
//   3. DOUBLE BOTTOM — the second low arrives within `tolAtr` of the first and
//      breaks structure. Equal lows are liquidity, so the tolerance counts as
//      taking it; the two lows must be separated by at least `minRallyBars` so a
//      flat patch is not a double bottom.
//   4. EQUAL-LOWS CLUSTER — three or more lows inside `tolAtr` swept together,
//      then BOS. Strongest of the four: several pools went at once.
//
// A level is discarded once a later close goes beyond it, because from then on
// it is not the level price is respecting — the new extreme is.
//
// Everything is measured in ATR so one rule set works on gold, indices and FX.

import { avgRange } from "../../patterns/core.js";
import { sanitizeBars } from "../adaptive.js";
import { buildPivotSequence, extremeBetween, swingParams } from "./swings.js";
import { detectPools, poolsBeyond, POOL_KINDS } from "./pools.js";
import { round } from "./contract.js";

export const LEVEL_RULES = Object.freeze({
  SWEEP_BOS: "sweep-bos",
  DOUBLE: "double-touch",
  EQUAL_CLUSTER: "equal-cluster-sweep",
});

// How the liquidity was taken. Orthogonal to the rule above: a double-touch can
// also be a fake-move origin, and a plain sweep can confirm after any BOS.
export const LEVEL_PATTERNS = Object.freeze({
  SWEEP: "sweep-bos",
  FAKE_MOVE: "fake-move-sweep",
});

const DEFAULTS = Object.freeze({
  tolAtr: 0.15, // "equal" highs/lows are within 15% of an ATR
  minRallyAtr: 0.4, // a bounce/retrace that counts as a real move
  minRallyBars: 2, // ...and it must last at least two candles
  bosWindow: 30, // bars after the swing in which structure must break
  lookback: 120, // how far back a prior swing may sit
  displacementAtr: 0.5, // a BOS bar moving this far is a displacing break
  minSwingAtr: 0.3, // the swing must be this far from the extreme it breaks
  sweepAtr: 1, // a sweep reaches this far past the pool; further is a breakdown
});

function findCloseBeyond(bars, fromIdx, toIdx, side, level) {
  for (let i = Math.max(0, fromIdx); i <= Math.min(bars.length - 1, toIdx); i++) {
    const c = bars[i].close;
    if (side === "above" ? c > level : c < level) {
      return { i, time: bars[i].time, close: c };
    }
  }
  return null;
}

// The last pivot of the opposite side before `i`: where the move into this swing
// began, and so the earliest bar at which a pool can have been live.
function oppositeBefore(seq, i) {
  let last = null;
  for (const p of seq) {
    if (p.i >= i) break;
    last = p;
  }
  return last;
}

// Which pool this swing took, and what it had to prove to count as a take.
//
// A pivot that is merely the next low in a trend has taken nothing. The pool has
// to have been tested at least once before, still be live, sit in front of the
// swing, and be no further than `sweepAtr` away — past that price did not run
// stops, it broke down.
function sweptPool(poolMap, p, side, { atr, tol, cfg, legStart = null }) {
  const isLow = side === "L";
  const candidates = poolsBeyond(poolMap, p.price - tol, side, { includeExternal: true, includeBroken: true });
  for (const pool of candidates) {
    const priors = (pool.touches ?? []).filter((t) => t.i < p.i);
    if (!priors.length) continue;
    if (p.i - priors[priors.length - 1].i > cfg.lookback) continue;
    // A pool a close went through before this leg began is spent — but a pool the
    // price of this same move closed through on the way down is exactly what the
    // sweep consumed, so the leg start, not the sweep bar, is the cut-off.
    if (pool.brokenAt && legStart != null && pool.brokenAt.i <= legStart.i) continue;
    // The reference is the pool's own extreme before this swing, not the level it
    // has just been dragged to.
    const priorPrice = isLow
      ? Math.min(...priors.map((t) => t.price))
      : Math.max(...priors.map((t) => t.price));
    const beyond = isLow ? priorPrice - p.price : p.price - priorPrice;
    if (beyond < -tol) continue; // never reached it
    if (beyond > cfg.sweepAtr * atr) continue; // through it, not a stop run
    // The range extreme is a target, not a stop run: a swing that goes materially
    // past it broke the range, which is structure, not liquidity. Touching it
    // (equal lows at the extreme) still counts — that is a double bottom.
    if (pool.kind === POOL_KINDS.EXTERNAL && beyond > tol) continue;
    const lastTouch = priors.reduce((best, t) => (t.i > best.i ? t : best), priors[0]);
    return { pool, beyond, priorPrice, priorTime: lastTouch.time, priorI: lastTouch.i, priors };
  }
  return null;
}

/**
 * Detect every strong high and strong low in a bar series.
 *
 * @param {object[]} barsInput  OHLC bars, ascending
 * @param {object} opts         { atr, tf, pivots: {left,right}, poolMap, ...DEFAULTS }
 */
export function detectStrongLevels(barsInput, opts = {}) {
  const bars = sanitizeBars(barsInput) || [];
  const n = bars.length;
  const cfg = { ...DEFAULTS, ...opts };
  const atr = Number.isFinite(cfg.atr) && cfg.atr > 0 ? cfg.atr : avgRange(bars);
  if (n < 20 || !Number.isFinite(atr) || atr <= 0) {
    return { stage: "levels", lows: [], highs: [], atr: round(atr, 6), params: cfg, reason: `need >= 20 bars and an ATR (got ${n})` };
  }

  const pivots = cfg.pivots ?? swingParams(bars, atr, cfg.tf ?? "H4");
  const seq = buildPivotSequence(bars, pivots.left, pivots.right);
  const tol = cfg.tolAtr * atr;
  const minRally = cfg.minRallyAtr * atr;

  // The liquidity has to be identified before the sweep can be judged: a swing is
  // strong only if it took a pool that was in front of it.
  const poolMap = cfg.poolMap ?? detectPools(bars, {
    atr,
    tf: cfg.tf,
    pivots,
    tolAtr: cfg.tolAtr,
    lookback: cfg.lookback,
  });

  const lows = [];
  const highs = [];

  for (let idx = 0; idx < seq.length; idx++) {
    const p = seq[idx];
    const isLow = p.side === "L";
    const sideKey = isLow ? "L" : "H";

    // What this swing had to reach through: the nearest live pool in front of it,
    // further than `sweepAtr` away is a breakdown rather than a stop run.
    const taken = sweptPool(poolMap, p, sideKey, { atr, tol, cfg, legStart: oppositeBefore(seq, p.i) });
    if (!taken) continue;
    const { pool, beyond, priorPrice, priorTime, priorI, priors } = taken;

    // 1. The swing that has to be broken: the opposite extreme between the last
    //    time the pool was tested and the sweep itself.
    const between = extremeBetween(bars, priorI, p.i, isLow ? "H" : "L");
    if (!between) continue;

    // A swing whose own counter-extreme is a fraction of an ATR has no structure
    // to break: closing through a 0.2-ATR high is noise, not a BOS, and promoting
    // it would turn every consolidation into a "strong" level.
    if (Math.abs(between.price - p.price) < cfg.minSwingAtr * atr) continue;

    // A bounce/retrace that is too small is noise, not a "first move": without
    // this gate rule 2 would promote every wiggle to a structural level.
    const rallySize = Math.abs(between.price - priorPrice);
    const rallyBars = Math.abs(between.i - priorI);
    const realMove = rallySize >= minRally && rallyBars >= cfg.minRallyBars;

    // 3. Break of structure after the swing, and never given back afterwards.
    const bos = findCloseBeyond(bars, p.i + 1, Math.min(n - 1, p.i + cfg.bosWindow), isLow ? "above" : "below", between.price);
    if (!bos) continue;
    const broken = findCloseBeyond(bars, bos.i + 1, n - 1, isLow ? "below" : "above", p.price);
    if (broken) continue; // a later close went beyond it: this is not the level any more

    // 4. Which rule confirmed it: how many tests of this pool sit at the level the
    //    swing has just accepted beyond.
    const levelTouches = priors.filter((t) => Math.abs(t.price - p.price) <= tol).length + 1;
    let rule;
    if (levelTouches >= 3) rule = LEVEL_RULES.EQUAL_CLUSTER;
    else if (levelTouches === 2 && beyond <= tol) rule = LEVEL_RULES.DOUBLE;
    else rule = LEVEL_RULES.SWEEP_BOS;
    // A real move before the sweep means this level is the origin of a fake
    // reversal rather than a plain stop run.
    const pattern = realMove ? LEVEL_PATTERNS.FAKE_MOVE : LEVEL_PATTERNS.SWEEP;

    // 5. Strength: a tight sweep is a real stop run; equal levels mean more pools
    //    went at once; inducement is the pool that trapped, so it counts extra; a
    //    displacing BOS means acceptance, not a wick.
    const bosBar = bars[bos.i];
    const displaced = Math.abs(bosBar.close - bosBar.open) >= cfg.displacementAtr * atr;
    let strength = 0.5;
    if (levelTouches >= 2) strength += 0.16;
    if (levelTouches >= 3) strength += 0.06;
    if (pool.kind === POOL_KINDS.INDUCEMENT) strength += 0.06;
    if (realMove) strength += 0.1;
    if (displaced) strength += 0.12;
    if (beyond > 0 && beyond <= tol) strength += 0.06; // tight sweep
    strength = Math.min(1, strength);

    const level = {
      side: isLow ? "low" : "high",
      dir: isLow ? 1 : -1, // which way the level argues
      price: round(p.price, 6),
      time: p.time,
      i: p.i,
      rule,
      pattern,
      // The liquidity that was taken, and the structure level the BOS cleared.
      sweptPrice: round(priorPrice, 6),
      sweptTime: priorTime,
      nei: beyond > 0 ? round(beyond, 6) : 0,
      sweepDepthAtr: round(Math.abs(beyond) / atr, 4),
      // The pool itself: an internal low or inducement, how many times it was
      // tested, and whether it was equal liquidity.
      pool: {
        kind: pool.kind,
        price: round(pool.price, 6),
        touches: pool.count,
        spanBars: pool.spanBars,
        lastTouchedAt: pool.lastTime,
      },
      bosLevel: round(between.price, 6),
      bosTime: bos.time,
      bosClose: round(bos.close, 6),
      displaced,
      rallySizePoints: round(rallySize, 6),
      strength: round(strength, 4),
      grade: strength >= 0.8 ? "A" : "B",
      // The bar at which this level first became knowable.
      confirmedAt: bos.i + (pivots.right ?? 2),
      equalLevels: levelTouches - 1,
    };
    (isLow ? lows : highs).push(level);
  }

  lows.sort((a, b) => a.price - b.price);
  highs.sort((a, b) => b.price - a.price);

  return {
    stage: "levels",
    lows,
    highs,
    atr: round(atr, 6),
    // The liquidity map the levels were judged against, so a level can always be
    // traced back to the pool it took.
    pools: {
      lows: (poolMap.lows ?? []).length,
      highs: (poolMap.highs ?? []).length,
      inducement: [...(poolMap.lows ?? []), ...(poolMap.highs ?? [])].filter((p) => p.kind === POOL_KINDS.INDUCEMENT).length,
      equal: [...(poolMap.lows ?? []), ...(poolMap.highs ?? [])].filter((p) => p.count >= 2).length,
    },
    poolMap,
    params: { tolAtr: cfg.tolAtr, minRallyAtr: cfg.minRallyAtr, minRallyBars: cfg.minRallyBars, bosWindow: cfg.bosWindow, minSwingAtr: cfg.minSwingAtr, sweepAtr: cfg.sweepAtr, pivots: { left: pivots.left, right: pivots.right } },
    reason: null,
  };
}

/** Highest strong low at or below price — the level a long would respect. */
export function strongLowBelow(levels, price) {
  if (!levels || !Number.isFinite(price)) return null;
  let best = null;
  for (const l of levels.lows ?? []) {
    if (l.price <= price && (!best || l.price > best.price)) best = l;
  }
  return best;
}

/** Lowest strong high at or above price — the level a long has to clear. */
export function strongHighAbove(levels, price) {
  if (!levels || !Number.isFinite(price)) return null;
  let best = null;
  for (const h of levels.highs ?? []) {
    if (h.price >= price && (!best || h.price < best.price)) best = h;
  }
  return best;
}

/** Nearest strong level in a given direction, for either thesis. */
export function strongLevelFor(levels, price, dir) {
  return dir > 0 ? strongLowBelow(levels, price) : strongHighAbove(levels, price);
}
