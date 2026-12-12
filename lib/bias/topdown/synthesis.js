// Stage 5 — Synthesis.
//
// Turns four artifacts into one verdict, under rules rather than weights:
//
//   HTF      current leg              stance
//   trend    trend-side impulse       continuation only, entry on an LTF trigger
//   trend    retracement < 0.786      always with-trend; may go neutral, never flip
//   trend    retracement >= 0.786     structure-at-risk -> neutral allowed
//   range    any                      fade the extremes, no continuation
//   either   close through the leg    INVALIDATED: stand aside, re-derive heading
//
// Two invariants the legacy engine could not hold, and which its tests now
// measure:
//
//   1. SIGN — the verdict's direction is the heading's direction, or zero. A
//      retracement can lower conviction; it cannot reverse the sign. That is why
//      78.6% depth produced -44 against a clean uptrend.
//   2. ATTRIBUTION — `breakdown` lists every point, and `conviction` equals their
//      sum after the recorded damping steps. If the two diverge the verdict is
//      not reconstructible, so it is not emitted.

import {
  PHASES,
  LEG_KIND,
  MICRO_ROLE,
  REGIMES,
  verdictId,
  round,
  TopDownContractError,
  ERROR_CODES,
} from "./contract.js";

// One table, no inline literals. Each entry is the maximum points that component
// can contribute; the evidence's own strength scales within it.
export const LEDGER = Object.freeze({
  heading: 45, // how much the HTF decision deserves to be trusted
  legTrendSide: 12, // price is in a leg with the heading
  legPullback: 8, // a healthy pullback into value
  legDeep: -10, // a pullback deep enough to threaten the leg
  trigger: 18, // an admissible trigger fired in the heading's direction
  confirmation: 10, // structure/displacement agreeing inside the leg
  targetAhead: 5, // a definable target exists ahead of price
  strongSupport: 6, // a strong level in the thesis's direction defends it
  opposingLevel: -6, // price is running into a strong level against the thesis
  againstFlow: -4, // participation or a blocked micro arguing the other way
});

// Multiplicative damping, applied in this order, each step recorded.
export const DAMPING = Object.freeze({
  transition: 0.7, // D1 and H4 disagree
  standAside: 0.6, // scope says stand aside
  deepRetrace: 0.75, // structure at risk
  noTrigger: 0.9, // continuation thesis with no trigger yet
});

// Absolute ceilings on conviction, by structural condition. These are not
// evidence weights: they bound what a verdict may claim regardless of how much
// evidence agrees with it.
export const CAPS = Object.freeze({
  atRisk: 40, // retracement past 0.786: the leg is threatened, not confirmed
});

// How good a pullback is to buy, by retracement depth. A shallow pullback means
// price is still extended (chasing); the 50-78.6% band is value in a trend; past
// it the structure is at risk and the ledger switches to the `legDeep` penalty.
// Piecewise linear between the knots — a table, not an inline literal.
export const PULLBACK_QUALITY = Object.freeze([
  [0.0, 0.3],
  [0.236, 0.55],
  [0.382, 0.8],
  [0.5, 0.95],
  [0.618, 1.0],
  [0.705, 0.9],
  [0.786, 0.7],
]);

export function pullbackQuality(depth) {
  if (!Number.isFinite(depth)) return 0.5;
  const knots = PULLBACK_QUALITY;
  if (depth <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [d1, q1] = knots[i];
    const [d0, q0] = knots[i - 1];
    if (depth <= d1) {
      const t = (depth - d0) / (d1 - d0);
      return round(q0 + (q1 - q0) * t, 4);
    }
  }
  return knots[knots.length - 1][1];
}

const DEEP_RETRACE = 0.786;

// How close a strong level has to be before it is evidence rather than scenery.
// A strong level further than this from price cannot be defended from or reached
// inside one leg, so it carries no points either way.
export const LEVEL_REACH = Object.freeze({
  defendAtr: 3, // a strong level in the thesis's direction this close defends the entry
  blockAtr: 0.6, // a strong level against the thesis this close blocks it
});

// Linear in distance: full credit at the level, none at the reach. Both are
// pure functions of the scope's measured ATR distances, so the verdict stays
// reconstructible from `breakdown`.
export function defendScale(atrDistance, reach = LEVEL_REACH.defendAtr) {
  if (!Number.isFinite(atrDistance) || !Number.isFinite(reach) || reach <= 0) return 0;
  return round(Math.max(0, 1 - atrDistance / reach), 4);
}

export function blockScale(atrDistance, reach = LEVEL_REACH.blockAtr) {
  if (!Number.isFinite(atrDistance) || !Number.isFinite(reach) || reach <= 0) return 0;
  return round(Math.min(1, Math.max(0, 1 - atrDistance / reach)), 4);
}

function phaseFor({ heading, legsArt, scope, micros, invalidated, triggered }) {
  if (!heading) return PHASES.NO_DATA;
  if (!legsArt || legsArt.error === ERROR_CODES.INSUFFICIENT_LEGS || !legsArt.currentLeg) return PHASES.CONTEXT_ONLY;
  if (!scope) return PHASES.INSUFFICIENT_LEGS;
  if (invalidated) return PHASES.INVALIDATED;
  // A structure warning outranks a trigger: a trigger inside a retracement deep
  // enough to threaten the leg does not make that leg safe.
  if (scope.stance === "structure-at-risk") return PHASES.AT_RISK;
  if (triggered) return PHASES.TRIGGERED;
  if (heading.regime === REGIMES.RANGE || heading.regime === REGIMES.TRANSITION) return PHASES.TREND;
  return scope.legKind === LEG_KIND.RETRACE ? PHASES.RETRACEMENT : PHASES.TREND;
}

/**
 * Has price closed through the level that would kill the heading thesis?
 * Uses the last closed bar of the parent timeframe against the parent impulse's
 * origin — a wick through it is not a break.
 */
export function detectInvalidation(frames, heading, scope, legsArt) {
  if (!scope || !legsArt) return { invalidated: false, level: null, close: null };
  const bars = (frames?.[legsArt.tf] || []).filter((b) => b && b.closed !== false && b.isClosed !== false);
  const last = bars[bars.length - 1];
  if (!last) return { invalidated: false, level: null, close: null };
  const level = scope.structureInvalidation;
  if (!Number.isFinite(level)) return { invalidated: false, level: null, close: last.close };
  // Only a close beyond the origin counts, and only when the origin sits opposite
  // the heading: for a long thesis, a close below the impulse origin.
  const broken = heading && heading.dir > 0 ? last.close < level : heading && heading.dir < 0 ? last.close > level : false;
  return { invalidated: Boolean(broken), level, close: last.close };
}

/**
 * @param {object} input { heading, legs, scope, micros, frames, symbol, asOf, barsVersion }
 */
export function synthesize({ heading, legs, scope, micros, frames = null, symbol = null, asOf = null, barsVersion = null }) {
  if (!heading) {
    return {
      stage: "synthesis",
      ok: false,
      phase: PHASES.NO_DATA,
      biasDir: 0,
      conviction: 0,
      score: 0,
      confidence: 0,
      thesis: null,
      vetoes: [{ code: ERROR_CODES.NO_HTF, detail: "no D1/H4 heading" }],
      breakdown: [],
      damping: [],
      verdictId: null,
    };
  }

  const invalidation = detectInvalidation(frames, heading, scope, legs);
  const admissible = micros?.admissible ?? [];
  const dir = heading.dir;
  const triggers = admissible.filter((m) => m.role === MICRO_ROLE.TRIGGER && m.dir === dir);
  const confirmations = admissible.filter((m) => m.role === MICRO_ROLE.CONFIRMATION && m.dir === dir);
  const targets = micros?.helpers?.nearestTarget ?? null;
  const blockedAgainst = (micros?.blocked ?? []).filter((m) => m.dir !== 0 && m.dir !== dir);
  const triggered = triggers.length > 0 && !invalidation.invalidated;

  const phase = phaseFor({ heading, legsArt: legs, scope, micros, invalidated: invalidation.invalidated, triggered });

  const breakdown = [];
  const pushPoints = (component, points, reason) => {
    if (!Number.isFinite(points) || points === 0) return;
    breakdown.push({ component, points: round(points, 2), reason });
  };

  // Heading is the backbone of the verdict, scaled by its own honesty.
  pushPoints("heading", LEDGER.heading * (heading.strength ?? 0), `HTF ${heading.regime} ${dir > 0 ? "up" : dir < 0 ? "down" : "flat"} strength ${round(heading.strength, 2)}`);

  if (scope) {
    if (scope.legKind === LEG_KIND.IMPULSE) {
      pushPoints("legTrendSide", LEDGER.legTrendSide, `price is in a ${scope.legDir > 0 ? "bullish" : "bearish"} impulse leg, with the heading`);
    } else if (Number.isFinite(scope.retraceDepth) && scope.retraceDepth >= DEEP_RETRACE) {
      pushPoints("legDeep", LEDGER.legDeep, `retracement ${round(scope.retraceDepth * 100, 1)}% of the impulse — structure at risk`);
    } else {
      const q = pullbackQuality(scope.retraceDepth);
      pushPoints("legPullback", LEDGER.legPullback * q, `pullback ${Number.isFinite(scope.retraceDepth) ? round(scope.retraceDepth * 100, 1) + "%" : "in progress"} into ${scope.discountZone ? "value" : "the leg"} (quality ${q})`);
    }
  }

  for (const m of triggers) {
    pushPoints("trigger", LEDGER.trigger * m.strength, `${m.tf} ${m.micro}: ${m.reason}`);
  }
  // Confirmations only count once; a stack of the same read is not extra conviction.
  const bestConfirmation = confirmations.sort((a, b) => b.strength - a.strength)[0] ?? null;
  if (bestConfirmation) {
    pushPoints("confirmation", LEDGER.confirmation * bestConfirmation.strength, `${bestConfirmation.tf} ${bestConfirmation.micro}: ${bestConfirmation.reason}`);
  }
  if (targets) {
    pushPoints("targetAhead", LEDGER.targetAhead, `target ${targets.price} via ${targets.source}@${targets.tf}`);
  }
  if (blockedAgainst.length) {
    pushPoints("againstFlow", LEDGER.againstFlow * Math.min(1, blockedAgainst.length / 3), `${blockedAgainst.length} counter-read(s) blocked by scope: ${blockedAgainst.map((m) => `${m.tf} ${m.micro}`).join(", ")}`);
  }

  // Strong levels — the swings that took liquidity and then broke structure. A
  // proven level under a long is a floor the trade can be defended from; a proven
  // level overhead is a wall the trade has to clear. Both scale by measured ATR
  // distance, so neither can fire on a level that is not in reach.
  const strong = scope?.strongLevels ?? null;
  const price = scope?.price ?? null;
  const defendPoints = strong?.inThesis ? defendScale(scope.strongSupportAtr) : 0;
  if (defendPoints > 0) {
    pushPoints(
      "strongSupport",
      LEDGER.strongSupport * defendPoints,
      `strong ${dir > 0 ? "low" : "high"} ${strong.inThesis.price} (${strong.inThesis.rule}${strong.inThesis.pool ? `, took ${strong.inThesis.pool.touches >= 2 ? `${strong.inThesis.pool.touches} equal` : strong.inThesis.pool.kind}` : ""}, grade ${strong.inThesis.grade}) defends the ${dir > 0 ? "long" : "short"}, ${round(scope.strongSupportAtr, 2)} ATR away`,
    );
  }
  const blockPoints = strong?.opposing ? blockScale(scope.opposingRoomAtr) : 0;
  if (blockPoints > 0) {
    pushPoints(
      "opposingLevel",
      LEDGER.opposingLevel * blockPoints,
      `strong ${dir > 0 ? "high" : "low"} ${strong.opposing.price} (${strong.opposing.rule}, grade ${strong.opposing.grade}) blocks the ${dir > 0 ? "long" : "short"}, ${round(scope.opposingRoomAtr, 2)} ATR away`,
    );
  }

  // Damping steps, in a fixed order, each one recorded with its reason.
  const damping = [];
  let mult = 1;
  const applyDamp = (key, reason) => {
    const f = DAMPING[key];
    if (!Number.isFinite(f)) return;
    mult *= f;
    damping.push({ step: key, factor: f, reason, mult: round(mult, 4) });
  };
  if (heading.regime === REGIMES.TRANSITION) applyDamp("transition", "D1 and H4 disagree");
  if (scope?.stance === "stand-aside") applyDamp("standAside", "transition tape: no continuation");
  if (scope?.stance === "structure-at-risk") applyDamp("deepRetrace", "retracement beyond 0.786");
  if (scope && !triggers.length) applyDamp("noTrigger", "no leg-scoped trigger yet");

  const raw = breakdown.reduce((s, b) => s + b.points, 0);
  let conviction = round(Math.max(0, raw) * mult, 2);

  // Hard caps keep the phase honest: an at-risk structure cannot emit trend-level
  // conviction, and an invalidated thesis emits none. The cap follows the
  // *stance*, not the phase name — a trigger firing inside a >78.6% pullback used
  // to slip past it and claim full conviction.
  const caps = [];
  let capLimit = 100;
  const applyCap = (rule, limit, reason) => {
    if (!Number.isFinite(limit) || limit >= capLimit) return;
    caps.push({ rule, limit, before: conviction, reason });
    capLimit = limit;
  };
  if (scope?.stance === "structure-at-risk") applyCap("structure-at-risk", CAPS.atRisk, "retracement beyond 0.786");
  if (phase === PHASES.INVALIDATED || phase === PHASES.NO_DATA) applyCap(phase, 0, "thesis not live");
  conviction = round(Math.min(capLimit, conviction), 2);
  if (dir === 0) conviction = 0;

  // A verdict is only emitted when its own ledger rebuilds it. If the numbers
  // cannot be reconciled the honest answer is no verdict.
  const rebuilt = round(Math.min(capLimit, Math.max(0, raw) * mult), 2);
  const consistent = Math.abs(rebuilt - conviction) < 0.01;
  if (!consistent) {
    throw new TopDownContractError(
      ERROR_CODES.STAGE_ORDER,
      `conviction ${conviction} is not reconstructible from its breakdown (rebuilt ${rebuilt})`,
    );
  }

  const biasDir = conviction === 0 ? 0 : dir;
  const vetoes = [];
  if (invalidation.invalidated) vetoes.push({ code: "INVALIDATED", detail: `close ${invalidation.close} through ${invalidation.level}` });
  if (heading.regime === REGIMES.TRANSITION) vetoes.push({ code: "REGIME_TRANSITION", detail: "D1 and H4 disagree" });
  if (scope?.stance === "stand-aside") vetoes.push({ code: "STAND_ASIDE", detail: "no continuation admissible" });
  if (scope && !triggers.length) vetoes.push({ code: "NO_TRIGGER", detail: "thesis without a leg-scoped trigger" });

  // The trade's invalidation is the proven level when one sits between the
  // structural origin and price: a strong low that was swept and then BOSed is a
  // real floor, and a close under it ends the trade even though the heading's own
  // origin is still intact. The structural origin is kept beside it.
  const structuralLevel = scope?.structureInvalidation ?? null;
  const provenLevel = strong?.inThesis?.price ?? null;
  const provenIsTighter =
    Number.isFinite(provenLevel) &&
    (!Number.isFinite(structuralLevel) || (Number.isFinite(price) && Math.abs(price - provenLevel) < Math.abs(price - structuralLevel)));
  const tradeInvalidation = provenIsTighter ? provenLevel : structuralLevel;

  // The target is the level the trade has to clear: a strong level against the
  // thesis outranks a measured move, because that is where the liquidity is.
  // One shape either way — `price` is what an order and an explanation can both
  // use, the rest is provenance.
  const target = strong?.opposing
    ? { price: strong.opposing.price, source: "strong-level", tf: scope.legTf, secondary: targets?.price ?? null }
    : targets
      ? { price: targets.price, source: targets.source, tf: targets.tf, secondary: null }
      : scope?.target && Number.isFinite(scope.target.primary)
        ? { price: scope.target.primary, source: "impulse", tf: scope.legTf, secondary: scope.target.secondary ?? null }
        : null;

  const thesis = {
    heading: { dir, regime: heading.regime, strength: heading.strength },
    leg: scope
      ? {
        id: scope.legId,
        tf: scope.legTf,
        kind: scope.legKind,
        dir: scope.legDir,
        progress: scope.progress,
        retraceDepth: scope.retraceDepth,
        stance: scope.stance,
      }
      : null,
    trigger: triggers[0] ? { tf: triggers[0].tf, micro: triggers[0].micro, dir: triggers[0].dir, at: triggers[0].at, detail: triggers[0].reason } : null,
    invalidation: {
      level: tradeInvalidation,
      legLevel: scope?.legInvalidation ?? null,
      structural: structuralLevel,
      strong: provenIsTighter ? { price: provenLevel, rule: strong.inThesis.rule, grade: strong.inThesis.grade } : null,
    },
    target,
    discountZone: scope?.discountZone ?? null,
    nextFib: scope?.nextFib ?? null,
    strongLevels: strong
      ? {
        support: strong.support,
        resistance: strong.resistance,
        inThesis: strong.inThesis,
        opposing: strong.opposing,
        counts: strong.counts,
      }
      : null,
  };

  return {
    stage: "synthesis",
    ok: conviction > 0,
    phase,
    biasDir,
    conviction,
    // Signed score, the number the scanner and UI already understand.
    score: dir === 0 ? 0 : Math.round(biasDir * conviction),
    confidence: round(Math.min(1, conviction / 100), 4),
    thesis,
    vetoes,
    breakdown,
    damping,
    caps,
    raw: round(raw, 2),
    invalidation,
    verdictId: verdictId({ symbol, asOf, barsVersion, dir: biasDir, currentLegId: scope?.legId ?? null }),
    evidenceCounts: {
      micros: micros?.micros?.length ?? 0,
      fired: micros?.fired?.length ?? 0,
      admissible: admissible.length,
      blocked: micros?.blocked?.length ?? 0,
    },
  };
}
