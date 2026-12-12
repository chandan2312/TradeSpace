// Liquidity pools.
//
// A strong low is not "the last pivot" — it is a low that took *other* liquidity
// and then broke structure. So the liquidity has to be identified before the
// sweep can be judged, and there are three kinds of it that matter:
//
//   internal    a standing low inside the current range: minor structure, a
//               consolidation floor, the low a partial fill leaves behind. It is
//               not the range extreme, so price can take it and keep going.
//   inducement  an internal low printed inside the current leg, after that leg
//               began. This is the one that traps: whoever bought the leg's first
//               pullback has their stop just under it, and that stop is the pool.
//   external    the leg's own extreme. It is a *target*, not liquidity to be
//               taken — sweeping it means the range itself broke, which is a
//               different event, handled by the structure rules rather than here.
//
// Two lows within `tolAtr` of each other are one pool with two touches (equal
// lows, a double bottom); three or more is a cluster. That is a quality of the
// pool, not of where it sits, so it is recorded as `count` and left out of `kind`.
//
// A pool a later close has already gone through is `broken`: it stopped being
// liquidity the moment price accepted beyond it, and a sweep after that is not a
// sweep.

import { avgRange } from "../../patterns/core.js";
import { sanitizeBars } from "../adaptive.js";
import { buildPivotSequence, swingParams } from "./swings.js";
import { round } from "./contract.js";

export const POOL_KINDS = Object.freeze({
  INTERNAL: "internal",
  INDUCEMENT: "inducement",
  EXTERNAL: "external",
});

const DEFAULTS = Object.freeze({
  tolAtr: 0.15, // two lows within this are the same pool
  lookback: 120, // a pool older than this is no longer live liquidity
  maxSpanBars: 60, // touches further apart than this are separate pools
  brokenTolAtr: 0.02, // a close this far beyond the pool takes it
});

/**
 * Build the liquidity map for a bar series.
 *
 * @param {object[]} barsInput  OHLC bars, ascending
 * @param {object} opts         { atr, tf, pivots: {left,right}, ...DEFAULTS }
 * @returns {{stage: string, lows: object[], highs: object[], atr: number, tol: number, params: object, reason: string|null}}
 */
export function detectPools(barsInput, opts = {}) {
  const bars = sanitizeBars(barsInput) || [];
  const n = bars.length;
  const cfg = { ...DEFAULTS, ...opts };
  const atr = Number.isFinite(cfg.atr) && cfg.atr > 0 ? cfg.atr : avgRange(bars);
  if (n < 5 || !Number.isFinite(atr) || atr <= 0) {
    return { stage: "pools", lows: [], highs: [], atr: round(atr, 6), tol: 0, params: cfg, reason: `need >= 5 bars and an ATR (got ${n})` };
  }

  const pivots = cfg.pivots ?? swingParams(bars, atr, cfg.tf ?? "H4");
  const seq = buildPivotSequence(bars, pivots.left, pivots.right);
  const tol = round(cfg.tolAtr * atr, 6);

  const lows = cluster(seq, bars, "L", tol, cfg, atr);
  const highs = cluster(seq, bars, "H", tol, cfg, atr);

  // The leg extreme is the target; the rest are classified against it, because a
  // low printed after the extreme formed sits inside the leg that left it — and
  // that is what makes it inducement rather than plain internal liquidity.
  labelKinds(lows);
  labelKinds(highs);

  const params = { tolAtr: cfg.tolAtr, lookback: cfg.lookback, maxSpanBars: cfg.maxSpanBars, pivots: { left: pivots.left, right: pivots.right } };
  return { stage: "pools", lows, highs, atr: round(atr, 6), tol, params, reason: null };
}

// Pivots of one side, grouped by price. `price` is the extreme of the group —
// that is the level stops rest under or over — and `touches` keeps every test.
function cluster(seq, bars, side, tol, cfg, atr) {
  const pools = [];
  for (const p of seq) {
    if (p.side !== side) continue;
    let hit = null;
    for (const pool of pools) {
      if (Math.abs(pool.price - p.price) > tol) continue;
      if (p.i - pool.lastI > cfg.maxSpanBars) continue;
      hit = pool;
      break;
    }
    if (!hit) {
      hit = { side, price: p.price, firstI: p.i, lastI: p.i, firstTime: p.time, lastTime: p.time, touches: [] };
      pools.push(hit);
    }
    hit.touches.push({ i: p.i, time: p.time, price: round(p.price, 6) });
    hit.lastI = p.i;
    hit.lastTime = p.time;
    hit.price = side === "L" ? Math.min(hit.price, p.price) : Math.max(hit.price, p.price);
  }

  const brokenTol = cfg.brokenTolAtr * atr;
  for (const pool of pools) {
    pool.count = pool.touches.length;
    pool.spanBars = pool.lastI - pool.firstI;
    let brokenAt = null;
    for (let i = pool.lastI + 1; i < bars.length; i++) {
      const close = bars[i].close;
      const through = side === "L" ? close < pool.price - brokenTol : close > pool.price + brokenTol;
      if (through) {
        brokenAt = { i, time: bars[i].time, close: round(close, 6) };
        break;
      }
    }
    pool.broken = Boolean(brokenAt);
    pool.brokenAt = brokenAt;
    pool.price = round(pool.price, 6);
    pool.kind = null;
  }
  pools.sort((a, b) => (side === "L" ? a.price - b.price : b.price - a.price));
  return pools;
}

function labelKinds(pools) {
  if (!pools.length) return;
  // Sorted by extremity, so pools[0] is the leg's own extreme.
  const extreme = pools[0];
  extreme.kind = POOL_KINDS.EXTERNAL;
  for (const pool of pools) {
    if (pool === extreme) continue;
    pool.kind = pool.firstI > extreme.lastI ? POOL_KINDS.INDUCEMENT : POOL_KINDS.INTERNAL;
  }
}

/**
 * Nearest live pool of a side in front of `price`: the liquidity a move from
 * `price` would take. For lows that is the lowest pool above price, for highs the
 * highest pool below it. The leg extreme is excluded by default because it is a
 * target, not a stop run, and so are pools already taken.
 */
export function nearestPool(pools, price, side, { includeExternal = false, includeBroken = false, maxAge = null, barIndex = null } = {}) {
  if (!pools || !Number.isFinite(price)) return null;
  const list = side === "L" ? pools.lows ?? [] : pools.highs ?? [];
  let best = null;
  for (const pool of list) {
    if (!includeExternal && pool.kind === POOL_KINDS.EXTERNAL) continue;
    if (!includeBroken && pool.broken) continue;
    if (maxAge != null && barIndex != null && barIndex - pool.lastI > maxAge) continue;
    const beyond = side === "L" ? pool.price - price : price - pool.price;
    if (beyond < -1e-9) continue; // behind price, not in front of it
    if (!best || beyond < best.beyond) best = { ...pool, beyond: round(beyond, 6) };
  }
  return best;
}

/** Every live pool of a side in front of `price`, nearest first. */
export function poolsBeyond(pools, price, side, { includeExternal = false, includeBroken = false } = {}) {
  const list = side === "L" ? pools?.lows ?? [] : pools?.highs ?? [];
  return list
    .filter((p) => (includeExternal ? true : p.kind !== POOL_KINDS.EXTERNAL))
    .filter((p) => (includeBroken ? true : !p.broken))
    .filter((p) => (side === "L" ? p.price >= price - 1e-9 : p.price <= price + 1e-9))
    .map((p) => ({ ...p, beyond: round(side === "L" ? p.price - price : price - p.price, 6) }))
    .sort((a, b) => a.beyond - b.beyond);
}

/** Pools taken between two bar indices — what a move over that range consumed. */
export function poolsTakenBetween(pools, side, fromIdx, toIdx) {
  const list = side === "L" ? pools?.lows ?? [] : pools?.highs ?? [];
  return list.filter((p) => {
    const at = p.brokenAt?.i;
    return at != null && at > fromIdx && at <= toIdx;
  });
}
