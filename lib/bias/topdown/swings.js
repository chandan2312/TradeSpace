// Swing primitives shared by the leg model and the strong-level detector.
//
// Both stages need the same thing: a causal, alternating sequence of confirmed
// swing points. Keeping one builder means the leg boundaries and the strong
// highs/lows can never be measured from different pivots, which is exactly the
// class of disagreement that made the legacy engine untrustworthy.
//
// Causality comes from `findPivots`: a pivot needs `right` bars after it, so a
// swing is only ever reported once the decision could have seen it confirmed.

import { findPivots } from "../../patterns/core.js";
import { adaptiveLegs, volRegime } from "../adaptive.js";

export function swingParams(bars, atr, tf) {
  const regime = volRegime(bars, atr);
  const { left, right } = adaptiveLegs(regime, tf);
  return { left, right, regime };
}

/**
 * Merge high pivots and low pivots into one time-ordered, side-alternating
 * sequence. Two extremes of the same side in a row collapse to the more extreme
 * one: an inside high or a shallower low never forms a boundary.
 */
export function buildPivotSequence(bars, lw, rw) {
  const { highs, lows } = findPivots(bars, lw, rw);
  const raw = [
    ...highs.map((p) => ({ side: "H", i: p.i, time: bars[p.i].time, price: p.price })),
    ...lows.map((p) => ({ side: "L", i: p.i, time: bars[p.i].time, price: p.price })),
  ].sort((a, b) => a.i - b.i);

  const out = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (!last) { out.push(p); continue; }
    if (last.side === p.side) {
      // Same side twice: keep the more extreme, at the earlier confirmation time.
      const moreExtreme = p.side === "H" ? p.price > last.price : p.price < last.price;
      if (moreExtreme) out[out.length - 1] = p;
      continue;
    }
    if (p.i === last.i) continue; // one bar cannot bound both sides
    out.push(p);
  }
  return out;
}

export function extremeBetween(bars, fromIdx, toIdx, side) {
  let best = null;
  const lo = Math.max(0, fromIdx);
  const hi = Math.min(bars.length - 1, toIdx);
  for (let i = lo; i <= hi; i++) {
    const v = side === "H" ? bars[i].high : bars[i].low;
    if (!best || (side === "H" ? v > best.price : v < best.price)) best = { price: v, i, time: bars[i].time };
  }
  return best;
}
