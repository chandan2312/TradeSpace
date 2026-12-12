// Stage 3 — Drill.
//
// "Switch to 1H/15M inside the current leg" only means something if the lower
// timeframes get a *window* instead of the last 240 bars. This stage takes the
// current and previous H4 legs and cuts the analysis windows for them, along
// with the coordinates the micros need: how far through the leg price is, which
// Fibonacci band it is in, what would invalidate it and what it is running at.
//
// The legacy engine handed every timeframe the full tail of its own bars and
// then averaged the four reads. That is why a 15M counter-trend signal could
// cancel an H4 breakout: both were weighed as free-standing evidence, neither
// knew which leg it belonged to.
//
// Everything here is derived, immutable and cites the leg id it was scoped to.

import { sanitizeBars } from "../adaptive.js";
import { avgRange } from "../../patterns/core.js";
import { detectStrongLevels, strongHighAbove, strongLowBelow } from "./levels.js";
import {
  LEG_KIND,
  MICRO_ROLE,
  assertScope,
  round,
  TopDownContractError,
  ERROR_CODES,
} from "./contract.js";

export const DRILL_TFS = Object.freeze(["H1", "M15"]);
export const FIB_LEVELS = Object.freeze([0.236, 0.382, 0.5, 0.618, 0.786]);

function windowBetween(bars, fromTime, toTime) {
  const out = [];
  for (const b of bars) {
    if (b.time >= fromTime && b.time <= toTime) out.push(b);
  }
  return out;
}

function fibLevelsFor(leg) {
  // Retracement levels measured back from the leg's end, in the leg's direction:
  // 0.382 of an up leg sits 38.2% down from its high.
  const span = leg.end.price - leg.start.price;
  const levels = {};
  for (const f of FIB_LEVELS) levels[f] = round(leg.end.price - span * f, 6);
  return levels;
}

export function retracementBand(leg, headingDir) {
  if (!leg) return null;
  const dir = headingDir || leg.dir;
  const span = Math.abs(leg.end.price - leg.start.price);
  if (!span) return null;
  const upper = Math.max(leg.start.price, leg.end.price);
  const lower = Math.min(leg.start.price, leg.end.price);
  // Where a with-trend entry is well priced: the 50%-78.6% band of the impulse
  // being retraced. For a short it mirrors at the top of that impulse.
  return dir > 0
    ? { from: round(upper - span * 0.786, 6), to: round(upper - span * 0.5, 6) }
    : { from: round(lower + span * 0.5, 6), to: round(lower + span * 0.786, 6) };
}

/**
 * @param {object} frames   bars by timeframe (needs the lower timeframes)
 * @param {object} heading  Stage 1 artifact
 * @param {object} legsArt  Stage 2 artifact for the parent timeframe
 * @param {object} opts     { tfs = DRILL_TFS, maxBars }
 */
// A strong level, with the liquidity pool it took. The pool is what makes the
// level checkable: "a low that took two equal lows marked inducement" is a claim
// a trader can put on a chart, "a strong low" on its own is not.
function pickLevel(level) {
  return {
    price: level.price,
    rule: level.rule,
    pattern: level.pattern,
    grade: level.grade,
    time: level.time,
    strength: level.strength,
    pool: level.pool
      ? { kind: level.pool.kind, price: level.pool.price, touches: level.pool.touches, spanBars: level.pool.spanBars }
      : null,
    sweepDepthAtr: level.sweepDepthAtr ?? null,
    equalLevels: level.equalLevels ?? 0,
  };
}

export function computeLegScope(frames, heading, legsArt, opts = {}) {
  const tfs = opts.tfs || DRILL_TFS;
  const current = legsArt?.currentLeg ?? null;
  const previous = legsArt?.previousLeg ?? null;
  if (!current) {
    throw new TopDownContractError(ERROR_CODES.INSUFFICIENT_LEGS, "scope needs a current leg");
  }

  // The parent impulse: for a retrace leg it is the leg named by retraceOf;
  // otherwise the current leg is itself the impulse being managed.
  const impulse = current.kind === LEG_KIND.RETRACE
    ? legsArt.legs.find((l) => l.id === current.retraceOf) ?? previous
    : current;

  const lastBar = (sanitizeBars(frames?.[legsArt.tf]) || []).slice(-1)[0] ?? null;
  const price = lastBar ? lastBar.close : current.end.price;

  // Where price sits inside the current leg: 0 at its origin, 1 at its end,
  // > 1 when price has run past it (extension), < 0 when it gave the origin back.
  const span = current.end.price - current.start.price;
  const progress = span === 0 ? 0 : (price - current.start.price) / span;

  const atr = Number.isFinite(heading?.atr) && heading.atr > 0 ? heading.atr : avgRange(sanitizeBars(frames?.[legsArt.tf]) || []);

  const windows = {};
  for (const tf of tfs) {
    const bars = sanitizeBars(frames?.[tf]) || [];
    if (!bars.length) {
      windows[tf] = { leg: [], context: [], bars: 0, coverage: 0 };
      continue;
    }
    // The leg window: price action of this leg only.
    const legBars = windowBetween(bars, current.start.time, lastBar ? lastBar.time : current.end.time);
    // The context window: this leg plus the one before it, so a micro can see
    // the swing it is sitting on. Never longer than that — that is the whole
    // point of scoping.
    const fromTime = previous ? previous.start.time : current.start.time;
    let context = windowBetween(bars, fromTime, lastBar ? lastBar.time : current.end.time);
    const maxBars = opts.maxBars ?? 400;
    if (context.length > maxBars) context = context.slice(-maxBars);
    windows[tf] = {
      leg: legBars,
      context,
      bars: legBars.length,
      coverage: round(context.length / Math.max(1, bars.length), 4),
      legAtr: legBars.length >= 10 ? round(avgRange(legBars), 6) : null,
    };
  }

  // Direction budget. The rules that replace averaging live here as data:
  //  - trend + impulse leg:       continuation only, long (or short) only
  //  - trend + retrace <= 0.786:  always with-trend; may go neutral, never flip
  //  - trend + retrace >  0.786:  structure at risk; neutral allowed
  //  - range / transition:        both directions admissible, no continuation
  const deep = Number.isFinite(current.retraceDepth) && current.retraceDepth >= 0.786;
  const allowedDirections = [];
  let stance;
  if (heading?.regime === "trend" && heading.dir !== 0) {
    allowedDirections.push(heading.dir);
    if (deep) {
      allowedDirections.push(0);
      stance = "structure-at-risk";
    } else {
      stance = current.kind === LEG_KIND.RETRACE ? "buy-the-dip" : "continuation";
    }
  } else {
    allowedDirections.push(1, -1, 0);
    stance = heading?.regime === "transition" ? "stand-aside" : "range-fade";
  }

  // Strong highs/lows on the parent timeframe: the levels price actually
  // respects. Computed here (not in the verdict) so every consumer — invalidation,
  // target, entry quality — reads the same levels.
  const levelSeries = sanitizeBars(frames?.[legsArt.tf]) || [];
  const levels = opts.levels ?? detectStrongLevels(levelSeries, { atr, tf: legsArt.tf, poolMap: opts.poolMap });
  const support = strongLowBelow(levels, price);
  const resistance = strongHighAbove(levels, price);
  const nearestStrong = heading?.dir > 0 ? support : heading?.dir < 0 ? resistance : null;
  const opposingStrong = heading?.dir > 0 ? resistance : heading?.dir < 0 ? support : null;

  const scope = {
    stage: "scope",
    legId: current.id,
    previousLegId: previous?.id ?? null,
    impulseLegId: impulse?.id ?? null,
    legTf: legsArt.tf,
    legKind: current.kind,
    legDir: current.dir,
    headingDir: heading?.dir ?? 0,
    regime: heading?.regime ?? null,
    stance,
    allowedDirections,
    price,
    progress: round(progress, 4),
    extension: round(Math.max(0, progress - 1), 4),
    atr: round(atr, 6),
    // Fibonacci of the leg being retraced, in price.
    legFib: fibLevelsFor(current),
    impulseFib: impulse ? fibLevelsFor(impulse) : null,
    retraceDepth: Number.isFinite(current.retraceDepth) ? current.retraceDepth : null,
    nextFib: nextFibLevel(current.retraceDepth ?? 0),
    discountZone: retracementBand(impulse, heading?.dir ?? 0),
    // Two different invalidations, kept apart on purpose:
    //   legInvalidation       — this leg's origin; giving it back ends the leg
    //   structureInvalidation — the parent impulse's origin; through it the
    //                           heading thesis is dead and Stage 1 must re-run
    legInvalidation: current.start.price,
    structureInvalidation: impulse ? impulse.start.price : current.start.price,
    // The strong level in the thesis's direction, and the one blocking it. These
    // are the levels whose liquidity was taken and whose structure broke — they
    // outrank a raw swing price as an invalidation or a target.
    strongLevels: {
      support: support ? pickLevel(support) : null,
      resistance: resistance ? pickLevel(resistance) : null,
      inThesis: nearestStrong ? pickLevel(nearestStrong) : null,
      opposing: opposingStrong ? pickLevel(opposingStrong) : null,
      counts: { lows: levels.lows?.length ?? 0, highs: levels.highs?.length ?? 0 },
      // The liquidity map the levels were judged against: how many internal pools
      // were identified, how many were inducement, how many were equal clusters.
      pools: levels.pools ?? null,
    },
    // How much room there is to the level blocking the thesis, in ATRs.
    opposingRoomAtr: opposingStrong && Number.isFinite(atr) && atr > 0
      ? round(Math.abs(opposingStrong.price - price) / atr, 4)
      : null,
    // A strong level in the thesis's direction, close enough to defend the entry.
    strongSupportAtr: nearestStrong && Number.isFinite(atr) && atr > 0
      ? round(Math.abs(price - nearestStrong.price) / atr, 4)
      : null,
    target: impulse
      ? {
        primary: impulse.end.price,
        secondary: round(impulse.end.price + current.dir * Math.abs(impulse.end.price - impulse.start.price) * 0.272, 6),
      }
      : null,
    windows,
    // Which roles the micros may take in this leg kind. Consumed by micros.js;
    // declared here because the role depends on the scope, not on the micro.
    roleTable: roleTableFor(current.kind),
  };

  assertScope(scope);
  return scope;
}

export function nextFibLevel(depth) {
  for (const f of FIB_LEVELS) if (f > depth + 1e-9) return f;
  return null;
}

export function roleTableFor(legKind) {
  if (legKind === LEG_KIND.IMPULSE) {
    return {
      structure: MICRO_ROLE.CONFIRMATION,
      sweep: MICRO_ROLE.TRIGGER,
      displacement: MICRO_ROLE.CONFIRMATION,
      fvg: MICRO_ROLE.TARGET,
      liquidity: MICRO_ROLE.TARGET,
      volume: MICRO_ROLE.CONTEXT,
    };
  }
  // Inside a retracement the same micros invert their job: a sweep of the
  // retracement's own extreme is what ends the pullback and starts the
  // continuation, and the impulse extreme is the target.
  return {
    structure: MICRO_ROLE.TRIGGER,
    sweep: MICRO_ROLE.TRIGGER,
    displacement: MICRO_ROLE.TRIGGER,
    fvg: MICRO_ROLE.TARGET,
    liquidity: MICRO_ROLE.INVALIDATION,
    volume: MICRO_ROLE.CONTEXT,
  };
}
