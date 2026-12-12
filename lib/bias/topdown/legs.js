// Stage 2 — Legs.
//
// The artifact the legacy engine never had. A leg is one directional move
// between two confirmed swing points. Price is always inside exactly one of
// them, and the whole point of building this list is that "where is price and
// what is it doing" becomes a lookup instead of a re-derivation.
//
// Three properties this stage guarantees:
//
//   1. CAUSALITY — only confirmed pivots are used. `findPivots` needs `right`
//      bars after a candidate, so a leg's end can never be a bar the decision
//      could not have seen. Every leg carries `confirmedAt` (the bar index at
//      which its end pivot became knowable) so a replay can assert it.
//   2. ALTERNATION — consecutive legs always change direction. A same-direction
//      pair is noise, not structure, and it is collapsed before it can become a
//      retracement origin.
//   3. IDENTITY — each leg's id is a hash of its own geometry (tf, start time,
//      end time, direction), so a lower timeframe artifact can cite the exact
//      leg it was scoped to and cannot inherit evidence from a different one.
//
// `kind` (impulse vs retrace) is relative to the heading: a leg with the HTF
// direction is an impulse, the leg that walks back into it is a retrace. That
// single fact is what the legacy engine replaced with a per-timeframe swing
// guess, and it is what makes retracement depth a real coordinate here.

import { findPivots } from "../../patterns/core.js";
import { analyzeStructure } from "../structure.js";
import { adaptiveLegs, sanitizeBars, volRegime } from "../adaptive.js";
import { avgRange } from "../../patterns/core.js";
import {
  LEG_KIND,
  LEG_STATUS,
  assertLegs,
  legId,
  round,
  TopDownContractError,
  ERROR_CODES,
} from "./contract.js";

const MIN_LEGS = 2; // below this price cannot be located in the structure

/**
 * Merge high pivots and low pivots into one time-ordered, side-alternating
 * sequence. Two extremes of the same side in a row collapse to the more extreme
 * one: an inside high or a shallower low never forms a leg boundary.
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
      // Same side twice: keep the more extreme, but keep the earlier time when it
      // does not extend, so the leg boundary stays at the first confirmation.
      const moreExtreme = p.side === "H" ? p.price > last.price : p.price < last.price;
      if (moreExtreme) out[out.length - 1] = p;
      continue;
    }
    // Same bar cannot be both a high and a low boundary.
    if (p.i === last.i) continue;
    out.push(p);
  }
  // The sequence must open on a high or close on a low in a fixed order; if it
  // opens on a low that is fine — direction is carried by the pairs, not by which
  // side comes first.
  return out;
}

function legFromPivots(a, b, tf, rw) {
  const dir = b.price > a.price ? 1 : -1;
  return {
    id: legId({ tf, startTime: a.time, endTime: b.time, dir }),
    tf,
    dir,
    start: { time: a.time, price: a.price, i: a.i },
    end: { time: b.time, price: b.price, i: b.i },
    sizePoints: Math.abs(b.price - a.price),
    // When the leg's end pivot became knowable: end index + right window. A
    // replay can refuse any evidence that predates this.
    confirmedAt: b.i + rw,
    bars: Math.max(1, b.i - a.i),
  };
}

/**
 * Remove leg `i` by merging it into a neighbour: the surviving leg spans from
 * the previous leg's origin (or this leg's origin) to the next leg's end. A
 * merge that reverses direction collapses the pair instead of emitting a
 * zero-size boundary.
 *
 * Returns false when there is nothing left to merge into.
 */
export function mergeAt(out, i) {
  const prev = out[i - 1] ?? null;
  const next = out[i + 1] ?? null;
  if (!next && !prev) return false;
  const anchor = prev ? prev.start : out[i].start;
  const target = next ? next.end : out[i].end;
  const merged = { ...out[i], start: anchor, end: target };
  const dir = Math.sign(merged.end.price - merged.start.price);
  if (!dir || merged.end.i <= merged.start.i) {
    out.splice(i, next ? 2 : 1);
    return true;
  }
  merged.dir = dir;
  merged.sizePoints = Math.abs(merged.end.price - merged.start.price);
  merged.bars = Math.max(1, merged.end.i - merged.start.i);
  merged.confirmedAt = Math.max(out[i].confirmedAt, next ? next.confirmedAt : out[i].confirmedAt);
  merged.id = legId({ tf: merged.tf, startTime: merged.start.time, endTime: merged.end.time, dir });
  // With no next leg the merge spans the previous leg's origin, so it absorbs
  // that leg too. Replacing only `i` left the two overlapping and, when the
  // union was still under the floor, rebuilt the identical leg forever.
  if (next) out.splice(i, 2, merged);
  else out.splice(i - 1, 2, merged);
  return true;
}

/**
 * Drop legs smaller than the noise floor by merging them into their neighbours.
 * `minSize` is expressed in points; callers pass max(0.8 * ATR, 0.15 * range).
 */
export function filterLegs(legs, minSize) {
  if (!Number.isFinite(minSize) || minSize <= 0) return legs.slice();
  const out = legs.slice();
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      if (out[i].sizePoints >= minSize) continue;
      if (mergeAt(out, i)) {
        changed = true;
        break;
      }
    }
  }
  // Re-runs can still leave a same-direction pair where a merge crossed a pivot.
  for (let i = out.length - 1; i > 0; i--) {
    if (out[i].dir === out[i - 1].dir) out.splice(i, 1);
  }
  return out;
}

// A move is only a retracement if it behaved like one. Each test answers a
// different way a "pullback" turns out to be churn:
export const RETRACE_TESTS = Object.freeze({
  CANDLES: "candle-count", // fewer than two candles is a tick, not a move
  PAIR: "candle-pair", // no candle closes beyond the one before it
  DISPLACEMENT: "displacement", // the move drifted instead of travelling
  FOLLOW_THROUGH: "follow-through", // it stalled instead of completing
  PENETRATION: "penetration", // it never reached the previous leg's value
  CHURN: "churn", // everything sat inside a quarter of an ATR
});

/**
 * The minimum standards a leg must meet to be treated as a retracement.
 *
 * The first two are the operator's rule: a retracement needs at least two
 * candles, and the second must close beyond the first in the retracement's own
 * direction — otherwise a single doji against the trend is being called a
 * pullback. The rest are the same idea applied to displacement, completion,
 * depth and churn: a retracement has to *do* something.
 *
 * @returns {{ok: boolean, failed: string[], detail: object}}
 */
export function retracementCheck(bars, leg, prev, opts = {}) {
  const atr = Number.isFinite(opts.atr) && opts.atr > 0 ? opts.atr : 0;
  const displacementAtr = opts.displacementAtr ?? 0.15;
  const minPenetration = opts.minPenetration ?? 0.236;
  const churnAtr = opts.churnAtr ?? 0.25;
  const dir = leg.dir;
  const failed = [];
  const from = Math.max(0, leg.start.i ?? 0);
  const to = Math.min(bars.length - 1, leg.end.i ?? bars.length - 1);
  const candles = bars.slice(from, to + 1);

  if (candles.length < 2) failed.push(RETRACE_TESTS.CANDLES);

  // The operator's rule, stated exactly: some consecutive pair where the second
  // candle closes beyond the first in the retracement's direction.
  let pair = false;
  for (let k = 1; k < candles.length; k++) {
    const stepped = dir > 0 ? candles[k].close > candles[k - 1].close : candles[k].close < candles[k - 1].close;
    if (stepped) { pair = true; break; }
  }
  if (!pair && candles.length >= 2) failed.push(RETRACE_TESTS.PAIR);

  let maxStep = 0;
  for (let k = 1; k < candles.length; k++) {
    maxStep = Math.max(maxStep, (candles[k].close - candles[k - 1].close) * dir);
  }
  if (atr > 0 && !(maxStep >= displacementAtr * atr)) failed.push(RETRACE_TESTS.DISPLACEMENT);

  if (candles.length >= 2) {
    const travelled = (candles[candles.length - 1].close - candles[0].open) * dir;
    if (!(travelled > 0)) failed.push(RETRACE_TESTS.FOLLOW_THROUGH);
  }

  // A retracement has to reach into the previous leg's value, or it is a stall
  // in front of the origin rather than a pullback.
  let penetration = null;
  if (prev) {
    const span = Math.abs(prev.end.price - prev.start.price);
    if (span > 0) {
      penetration = Math.abs(leg.end.price - prev.end.price) / span;
      if (penetration < minPenetration) failed.push(RETRACE_TESTS.PENETRATION);
    }
  }

  if (atr > 0 && candles.length >= 2) {
    let hi = -Infinity;
    let lo = Infinity;
    for (const c of candles) { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); }
    if (hi - lo < churnAtr * atr) failed.push(RETRACE_TESTS.CHURN);
  }

  return {
    ok: failed.length === 0,
    failed,
    detail: {
      candles: candles.length,
      maxStep: round(maxStep, 6),
      penetration: penetration === null ? null : round(penetration, 4),
      atrUsed: round(atr, 6),
    },
  };
}

/**
 * Remove retracement legs that fail the standards above, merging each one into
 * its neighbours so the impulse it interrupted stays intact.
 *
 * Every rejection is recorded with the tests it failed, so the artifact can say
 * *why* a pullback was not counted instead of silently deleting it.
 */
export function dropNoiseRetracements(bars, legs, { heading = null, events = [], atr = 0, opts = {} } = {}) {
  const working = legs.slice();
  const rejections = [];
  for (let guard = 0; guard < 40; guard++) {
    const classified = classifyLegs(working, { heading, events });
    let bad = -1;
    let why = null;
    for (let i = 0; i < classified.length; i++) {
      const leg = classified[i];
      if (leg.kind !== LEG_KIND.RETRACE) continue;
      const check = retracementCheck(bars, leg, classified[i - 1] ?? null, { atr, ...opts });
      if (!check.ok) { bad = i; why = check; break; }
    }
    if (bad < 0) return { legs: classified, rejections };
    rejections.push({
      legId: classified[bad].id,
      dir: classified[bad].dir,
      failed: why.failed,
      depth: classified[bad].retraceDepth,
      sizePoints: round(classified[bad].sizePoints, 2),
      detail: why.detail,
    });
    if (!mergeAt(working, bad)) break;
  }
  return { legs: classifyLegs(working, { heading, events }), rejections, exhausted: true };
}

function eventsIn(events, fromTime, toTime) {
  return (events || []).filter((e) => e.time > fromTime && e.time <= toTime);
}

/**
 * Classify impulse vs retrace, attach the retracement coordinate.
 *
 * When the heading has a direction, the classification is structural: same
 * direction as the heading = impulse, against it = retrace. Without a heading
 * direction (a range), a leg is an impulse only if it expands the dealing range
 * it starts inside; otherwise it is internal movement.
 */
export function classifyLegs(legs, { heading, events }) {
  return legs.map((leg, index) => {
    const prev = index > 0 ? legs[index - 1] : null;
    const ev = eventsIn(events, leg.start.time, leg.end.time);
    const lastEv = ev.length ? ev[ev.length - 1] : null;

    let kind;
    if (heading && heading.dir !== 0) {
      kind = leg.dir === heading.dir ? LEG_KIND.IMPULSE : LEG_KIND.RETRACE;
    } else {
      const expands = prev ? leg.sizePoints > prev.sizePoints : true;
      kind = expands ? LEG_KIND.IMPULSE : LEG_KIND.RETRACE;
    }

    // A retrace leg is measured against the impulse it walks back into: origin at
    // that impulse's extreme, depth as a fraction of its size. This is the number
    // the legacy engine never had, which is why 78.6% could read as a reversal.
    let retraceOf = null;
    let retraceDepth = null;
    if (kind === LEG_KIND.RETRACE && prev && prev.kind === LEG_KIND.IMPULSE) {
      retraceOf = prev.id;
      const span = Math.abs(prev.end.price - prev.start.price);
      if (span > 0) retraceDepth = round(Math.abs(prev.end.price - leg.end.price) / span, 4);
    } else if (kind === LEG_KIND.RETRACE && prev) {
      retraceOf = prev.id;
      const span = Math.abs(prev.end.price - prev.start.price);
      if (span > 0) retraceDepth = round(Math.abs(prev.end.price - leg.end.price) / span, 4);
    }

    return {
      ...leg,
      index,
      kind,
      status: LEG_STATUS.CLOSED,
      parentId: null,
      retraceOf,
      retraceDepth,
      // Price that would cancel this leg: its origin.
      invalidationLevel: leg.start.price,
      // What structure event completed it, if any.
      endEvent: lastEv ? { type: lastEv.type, dir: lastEv.dir, displaced: Boolean(lastEv.displaced), time: lastEv.time } : null,
      brokeStructure: Boolean(lastEv),
      madeNewExtreme: prev ? (leg.dir > 0 ? leg.end.price > prev.end.price : leg.end.price < prev.end.price) : true,
    };
  });
}

/**
 * Build the leg artifact for one timeframe.
 *
 * @param {object} frames   bars by timeframe
 * @param {object} heading  Stage 1 artifact
 * @param {object} opts     { tf = "H4", atr, rangeSize }
 */
export function computeLegs(frames, heading, opts = {}) {
  const tf = opts.tf || "H4";
  const bars = sanitizeBars(frames?.[tf]) || [];
  if (bars.length < 12) {
    return {
      stage: "legs",
      tf,
      legs: [],
      currentLeg: null,
      previousLeg: null,
      error: ERROR_CODES.INSUFFICIENT_LEGS,
      reason: `${tf} has ${bars.length} bars (need >= 12)`,
    };
  }

  const atr = Number.isFinite(opts.atr) && opts.atr > 0 ? opts.atr : avgRange(bars);
  const regime = volRegime(bars, atr);
  const { left, right } = adaptiveLegs(regime, tf);

  const pivots = buildPivotSequence(bars, left, right);
  if (!pivots.length) {
    return {
      stage: "legs",
      tf,
      legs: [],
      currentLeg: null,
      previousLeg: null,
      error: ERROR_CODES.INSUFFICIENT_LEGS,
      reason: `${tf}: no confirmed pivots`,
    };
  }

  const rawLegs = [];
  for (let i = 1; i < pivots.length; i++) {
    const leg = legFromPivots(pivots[i - 1], pivots[i], tf, right);
    if (leg.sizePoints > 0) rawLegs.push(leg);
  }

  // Noise floor: a leg must be worth trading. 0.8 ATR keeps genuine swings and
  // drops the churn that used to become a "retracement" in the legacy engine.
  const rangeSize = Number.isFinite(opts.rangeSize) ? opts.rangeSize : null;
  const minSize = Math.max(0.8 * atr, rangeSize ? 0.15 * rangeSize : 0);
  let legs = filterLegs(rawLegs, minSize);

  const structure = analyzeStructure(bars, atr, { tf });

  // Retracement standards, applied before the open leg is built: a pullback that
  // never behaved like one must not become the leg the micros are scoped to.
  const cleaned = dropNoiseRetracements(bars, legs, {
    heading,
    events: structure.events,
    atr,
    opts: { displacementAtr: opts.displacementAtr, minPenetration: opts.minPenetration },
  });
  legs = cleaned.legs;
  const rejections = cleaned.rejections;

  // Open leg: from the last confirmed pivot to the latest close. Without it,
  // "where is price now" would point at a pivot that closed days ago.
  const lastBar = bars[bars.length - 1];
  const lastPivot = pivots[pivots.length - 1];
  const lastIdx = bars.length - 1;
  const from = legs.length ? legs[legs.length - 1].end : { time: lastPivot.time, price: lastPivot.price, i: lastPivot.i };
  let openLeg = null;
  if (lastIdx > (from.i ?? -1)) {
    let dir = Math.sign(lastBar.close - from.price);
    let start = { time: from.time, price: from.price, i: from.i ?? -1 };
    let fromClosed = null;
    if (legs.length && legs[legs.length - 1].dir === dir) {
      // Price extended the last leg rather than starting a new one: carry the
      // open leg's origin back to that leg's start so its size stays honest.
      fromClosed = legs[legs.length - 1];
      start = { ...fromClosed.start };
      dir = Math.sign(lastBar.close - start.price);
    }
    const span = Math.abs(lastBar.close - start.price);
    if (dir !== 0 && span > 0) {
      openLeg = {
        id: legId({ tf, startTime: start.time, endTime: lastBar.time, dir }),
        tf,
        dir,
        start,
        end: { time: lastBar.time, price: lastBar.close, i: lastIdx },
        sizePoints: span,
        confirmedAt: lastIdx,
        bars: Math.max(1, lastIdx - start.i),
        status: LEG_STATUS.OPEN,
      };
      if (fromClosed) legs = legs.slice(0, -1);
      // An in-progress leg smaller than a quarter ATR is price resting on the
      // pivot, not a leg. Scoping micros to it would scope them to nothing, so
      // the last closed leg stays current and `progress` in the next stage does
      // the work of saying where inside it price sits.
      if (span >= 0.25 * atr) legs = [...legs, openLeg];
      else openLeg = null;
    }
  }

  // Classify in one pass so the open leg sees the same predecessor the closed
  // legs do: its retracement depth is the number the verdict turns on.
  legs = classifyLegs(legs, { heading, events: structure.events });
  const openIndex = legs.length - 1;
  if (openLeg) legs[openIndex] = { ...legs[openIndex], status: LEG_STATUS.OPEN };

  if (legs.length < MIN_LEGS) {
    return {
      stage: "legs",
      tf,
      legs,
      currentLeg: legs[legs.length - 1] ?? null,
      previousLeg: legs[legs.length - 2] ?? null,
      error: ERROR_CODES.INSUFFICIENT_LEGS,
      reason: `${tf}: ${legs.length} leg(s) after filtering`,
    };
  }

  assertLegs(legs);

  const currentLeg = legs[legs.length - 1];
  const previousLeg = legs[legs.length - 2] ?? null;
  const legRange = legs.reduce((acc, l) => ({
    high: Math.max(acc?.high ?? -Infinity, l.start.price, l.end.price),
    low: Math.min(acc?.low ?? Infinity, l.start.price, l.end.price),
  }), null);

  return {
    stage: "legs",
    tf,
    legs,
    currentLeg,
    previousLeg,
    error: null,
    sequence: legs.map((l) => ({
      id: l.id,
      index: l.index,
      dir: l.dir,
      kind: l.kind,
      sizePoints: round(l.sizePoints, 2),
      retraceDepth: l.retraceDepth,
      endEvent: l.endEvent?.type ?? null,
      status: l.status,
    })),
    extreme: legRange ? { high: legRange.high, low: legRange.low } : null,
    params: { left, right, atr: round(atr, 4), minSize: round(minSize, 4), pivots: pivots.length, regime: regime?.state ?? null },
    // Every retracement the filters threw out, with the tests it failed.
    rejections: rejections ?? [],
    // The bar the last leg could first be known: replay guard.
    knownAt: currentLeg.confirmedAt,
  };
}

export { MIN_LEGS };
