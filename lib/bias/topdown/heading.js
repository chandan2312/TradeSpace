// Stage 1 — Heading.
//
// One question, decided once: which way is the higher-timeframe tape heading,
// and how much does that decision deserve to be trusted? Everything downstream
// is scoped by this artifact, so it must never be re-derived at a call site.
//
// The legacy engine answered it three disagreeing ways:
//   engine.js      macroTrend = structures.D1?.dir || structures.H4?.dir || 0
//   ranges.js      low.time < high.time ? 1 : -1
//   retracement.js a per-timeframe swing-apex guess
// Two of those are guesses at the same fact and none of them says what happens
// when D1 and H4 disagree. Here D1 leads by construction, H4 either confirms or
// puts the tape in `transition` with reduced strength, and a disagreement can
// never be reported as a trend.

import { avgRange } from "../../patterns/core.js";
import { analyzeStructure } from "../structure.js";
import { sanitizeBars } from "../adaptive.js";
import { REGIMES, assertHeading, round, TopDownContractError, ERROR_CODES } from "./contract.js";

const D1_WINDOW = 40; // daily bars behind the dealing range (~8 weeks)
const H4_WINDOW = 60; // 4h bars behind the range and the ATR (~2 weeks)

function rangeOf(bars) {
  let hi = -Infinity;
  let lo = Infinity;
  let hiTime = null;
  let loTime = null;
  for (const b of bars) {
    if (b.high > hi) { hi = b.high; hiTime = b.time; }
    if (b.low < lo) { lo = b.low; loTime = b.time; }
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= lo) return null;
  return { high: hi, low: lo, highTime: hiTime, lowTime: loTime, mid: (hi + lo) / 2, size: hi - lo };
}

export function classifyPrice({ price, range }) {
  if (!range || !Number.isFinite(price)) return { zone: "unknown", position: null, equity: null };
  const position = (price - range.low) / range.size;
  const zone = position >= 0.75 ? "premium" : position <= 0.25 ? "discount" : "equilibrium";
  // Equity is how far above/below the dealing-range mid price sits: the sign
  // decides above/below fair value, the size (0..1) decides how far.
  return { zone, position: round(position, 4), equity: round((position - 0.5) * 2, 4) };
}

/**
 * Build the HTF heading artifact.
 *
 * @param {object} frames  bars keyed by timeframe ("D1", "H4", ...)
 * @param {object} opts    { symbol }
 * @returns heading artifact, or null when neither D1 nor H4 is present
 */
export function computeHeading(frames, opts = {}) {
  const { symbol = null } = opts;
  const d1 = sanitizeBars(frames?.D1) || [];
  const h4 = sanitizeBars(frames?.H4) || [];
  if (!d1.length && !h4.length) return null;

  const d1Avg = d1.length ? avgRange(d1) : null;
  const h4Avg = h4.length ? avgRange(h4) : null;
  const sD1 = d1.length ? analyzeStructure(d1, d1Avg, { tf: "D1" }) : null;
  const sH4 = h4.length ? analyzeStructure(h4, h4Avg, { tf: "H4" }) : null;

  const d1Dir = sD1?.dir ?? 0;
  const h4Dir = sH4?.dir ?? 0;
  const agree = d1Dir !== 0 && d1Dir === h4Dir;
  const disagree = d1Dir !== 0 && h4Dir !== 0 && d1Dir !== h4Dir;

  // D1 leads. H4 only supplies a direction when D1 has none (young tape), and a
  // disagreement is a transition, never a trend in the D1 direction.
  const dir = d1Dir !== 0 ? d1Dir : h4Dir;
  const regime = disagree
    ? REGIMES.TRANSITION
    : dir === 0
      ? REGIMES.RANGE
      : REGIMES.TREND;

  // Strength: how much the two timeframes actually support the decision.
  const sD1s = Math.min(1, Math.abs(sD1?.strength ?? 0));
  const sH4s = Math.min(1, Math.abs(sH4?.strength ?? 0));
  const qD1 = Math.min(1, Math.abs(sD1?.quality ?? 0));
  const qH4 = Math.min(1, Math.abs(sH4?.quality ?? 0));
  let strength;
  if (regime === REGIMES.TREND) {
    strength = agree ? 0.5 + 0.5 * (0.5 * sD1s + 0.3 * sH4s + 0.2 * (0.5 * qD1 + 0.5 * qH4))
      : 0.45 + 0.35 * (d1Dir !== 0 ? sD1s : sH4s);
  } else if (regime === REGIMES.TRANSITION) {
    strength = 0.2 + 0.2 * Math.min(sD1s, sH4s);
  } else {
    strength = 0.15 * Math.max(sD1s, sH4s);
  }
  strength = Math.min(1, Math.max(0, strength));

  // Dealing range: the daily window is the frame; H4 refines the current edge.
  const d1Range = rangeOf(d1.slice(-D1_WINDOW));
  const h4Range = rangeOf(h4.slice(-H4_WINDOW));
  const range = d1Range && h4Range
    ? { high: Math.max(d1Range.high, h4Range.high), low: Math.min(d1Range.low, h4Range.low), highTime: d1Range.highTime, lowTime: d1Range.lowTime }
    : d1Range || h4Range;
  if (range) {
    range.mid = (range.high + range.low) / 2;
    range.size = range.high - range.low;
  }

  const price = h4.length ? h4[h4.length - 1].close : d1[d1.length - 1].close;
  const location = classifyPrice({ price, range });
  const atr = h4Avg && Number.isFinite(h4Avg) && h4Avg > 0 ? h4Avg : d1Avg;

  const heading = {
    stage: "heading",
    symbol,
    dir,
    regime,
    strength: round(strength, 4),
    price,
    atr: Number.isFinite(atr) ? atr : null,
    dealingRange: range
      ? { high: range.high, low: range.low, mid: range.mid, size: range.size, highTime: range.highTime, lowTime: range.lowTime }
      : null,
    equilibrium: range ? range.mid : null,
    location,
    structure: {
      D1: sD1 ? { dir: d1Dir, seq: sD1.seq, strength: sD1.strength, event: sD1.lastEvent?.type ?? null, eventDir: sD1.lastEvent?.dir ?? 0, bars: d1.length } : null,
      H4: sH4 ? { dir: h4Dir, seq: sH4.seq, strength: sH4.strength, event: sH4.lastEvent?.type ?? null, eventDir: sH4.lastEvent?.dir ?? 0, bars: h4.length } : null,
    },
    // Why this heading and not another: the exact inputs the decision used, so a
    // replay can diff them instead of guessing which branch ran.
    basis: {
      d1Dir,
      h4Dir,
      agree,
      disagree,
      leadTf: d1Dir !== 0 ? "D1" : h4Dir !== 0 ? "H4" : null,
      pivotWindows: { D1: sD1?.legs ?? null, H4: sH4?.legs ?? null },
    },
  };

  assertHeading(heading);
  return heading;
}

/**
 * Re-run the heading after an invalidation. Same function, kept as a named entry
 * so the synthesis stage states its intent instead of calling computeHeading
 * twice by accident.
 */
export function recomputeHeading(frames, opts = {}) {
  return computeHeading(frames, opts);
}

export function headingError(frames) {
  if (!sanitizeBars(frames?.D1)?.length && !sanitizeBars(frames?.H4)?.length) {
    return new TopDownContractError(ERROR_CODES.NO_HTF, "no D1 or H4 bars to build a heading from");
  }
  return null;
}
