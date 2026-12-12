// Top-down bias pipeline — the facade.
//
// One entry point, six stages, in order, each artifact immutable:
//
//   heading  D1 + H4        which way is the tape heading
//   legs     parent tf      which leg is price in (current + previous)
//   scope    1H/15M windows what the micros are allowed to look at
//   micros   inside the leg what they found, with a role
//   synthesis              the verdict, from rules, with a full ledger
//   explain                the sentence a desk would say
//
// A stage that cannot produce an artifact returns null and records an error;
// the pipeline then stops at the last stage that did produce one. It never
// invents a value to keep going, and it never throws at the caller: `ok: false`
// plus `errors[]` is the contract, because one bad symbol must not take down a
// scan.

import { framesVersion } from "../data.js";
import { normalizeClock, PHASES, STAGE_ORDER, round, ERROR_CODES } from "./contract.js";
import { computeHeading } from "./heading.js";
import { computeLegs } from "./legs.js";
import { computeLegScope } from "./legScope.js";
import { runMicros } from "./micros.js";
import { synthesize } from "./synthesis.js";
import { explain, explainShort } from "./explain.js";

export * from "./contract.js";
export { computeHeading } from "./heading.js";
export { computeLegs, buildPivotSequence, filterLegs, classifyLegs, retracementCheck, dropNoiseRetracements, mergeAt, RETRACE_TESTS } from "./legs.js";
export { detectStrongLevels, strongLowBelow, strongHighAbove, strongLevelFor, LEVEL_RULES, LEVEL_PATTERNS } from "./levels.js";
export { detectPools, nearestPool, poolsBeyond, poolsTakenBetween, POOL_KINDS } from "./pools.js";
export { swingParams, extremeBetween } from "./swings.js";
export { computeLegScope, retracementBand, roleTableFor, nextFibLevel, DRILL_TFS, FIB_LEVELS } from "./legScope.js";
export { runMicros } from "./micros.js";
export { synthesize, detectInvalidation, LEDGER, DAMPING, CAPS, pullbackQuality, PULLBACK_QUALITY } from "./synthesis.js";
export { explain, explainShort } from "./explain.js";

/**
 * Run the whole pipeline for one symbol.
 *
 * @param {object} frames  bars keyed by timeframe ("D1","H4","H1","M15",...)
 * @param {object} opts    { symbol, tf = "H4", now, tfs }
 */
export function computeTopDownBias(frames, opts = {}) {
  const clock = normalizeClock(opts.now);
  const symbol = opts.symbol ?? null;
  const tf = opts.tf || "H4";
  const errors = [];
  const stages = {};

  const fail = (stage, err) => {
    errors.push({
      stage,
      code: err?.code ?? ERROR_CODES.STAGE_ORDER,
      message: err?.message ?? String(err),
    });
    return null;
  };

  // --- Stage 1: heading ----------------------------------------------------
  let heading = null;
  try {
    heading = computeHeading(frames, { symbol });
    if (!heading) fail("heading", { code: ERROR_CODES.NO_HTF, message: "no D1 or H4 bars" });
  } catch (err) {
    heading = fail("heading", err);
  }
  stages.heading = heading;
  if (!heading) {
    return finish({ symbol, tf, clock, frames, stages, verdict: null, micros: null, scope: null, legs: null, errors });
  }

  // --- Stage 2: legs -------------------------------------------------------
  let legs = null;
  try {
    legs = computeLegs(frames, heading, { tf, atr: heading.atr, rangeSize: heading.dealingRange?.size ?? null });
    if (legs.error) {
      // Not an exception: too few legs is a legitimate state, reported as one.
      errors.push({ stage: "legs", code: legs.error, message: legs.reason ?? "insufficient legs" });
    }
  } catch (err) {
    legs = fail("legs", err);
  }
  stages.legs = legs;
  if (!legs || !legs.currentLeg) {
    return finish({ symbol, tf, clock, frames, stages, verdict: null, micros: null, scope: null, legs, errors });
  }

  // --- Stage 3: drill ------------------------------------------------------
  let scope = null;
  try {
    scope = computeLegScope(frames, heading, legs, { tfs: opts.tfs });
  } catch (err) {
    scope = fail("scope", err);
  }
  stages.scope = scope;

  // --- Stage 4: micros -----------------------------------------------------
  let micros = null;
  if (scope) {
    try {
      micros = runMicros(frames, heading, scope, legs, opts);
    } catch (err) {
      micros = fail("micros", err);
    }
  }
  stages.micros = micros;

  // --- Stage 5: synthesis --------------------------------------------------
  let verdict = null;
  try {
    verdict = synthesize({
      heading,
      legs,
      scope,
      micros,
      frames,
      symbol,
      asOf: clock.iso,
      barsVersion: safeFramesVersion(frames),
    });
  } catch (err) {
    verdict = fail("synthesis", err);
  }
  stages.synthesis = verdict;

  return finish({ symbol, tf, clock, frames, stages, verdict, micros, scope, legs, errors });
}

function safeFramesVersion(frames) {
  // The facade must never throw on bad input: a scanner passing one malformed
  // symbol should get NO_DATA, not an exception that kills the scan.
  try {
    return framesVersion(frames);
  } catch {
    return null;
  }
}

function finish({ symbol, tf, clock, frames, stages, verdict, micros, scope, legs, errors }) {
  const ok = Boolean(verdict && verdict.conviction > 0) && errors.every((e) => e.code === ERROR_CODES.INSUFFICIENT_LEGS);
  const phase = verdict?.phase ?? (stages.heading ? PHASES.CONTEXT_ONLY : PHASES.NO_DATA);
  const barsVersion = safeFramesVersion(frames);
  return {
    ok,
    symbol,
    tf,
    asOf: clock.iso,
    asOfSec: clock.sec,
    phase,
    stages,
    heading: stages.heading,
    legs: stages.legs,
    scope: stages.scope,
    micros: stages.micros,
    verdict,
    // Denormalized for the scanner and UI, which should not walk six artifacts.
    score: verdict?.score ?? 0,
    biasDir: verdict?.biasDir ?? 0,
    conviction: verdict?.conviction ?? 0,
    confidence: verdict?.confidence ?? 0,
    thesis: verdict?.thesis ?? null,
    breakdown: verdict?.breakdown ?? [],
    vetoes: verdict?.vetoes ?? [],
    explanation: explain({ heading: stages.heading, legs: stages.legs, scope: stages.scope, micros: stages.micros, verdict }),
    summary: explainShort({ verdict }),
    errors,
    // Replay guard: which bars this decision was made on.
    barsVersion,
    pipelineVersion: 1,
    stageOrder: STAGE_ORDER,
    maxStage: lastStage(stages),
  };
}

function lastStage(stages) {
  let last = null;
  for (const s of STAGE_ORDER) {
    if (stages[s]) last = s;
  }
  return last;
}
