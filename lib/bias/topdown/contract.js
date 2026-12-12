// Top-down bias pipeline — the contract every stage obeys.
//
// The legacy engine answers "how much evidence points up?" by summing 49
// fixed-weight drives across four timeframes that never reference each other.
// This pipeline answers a different question, in a fixed order: which way is the
// HTF heading, which leg is price in, and only then what the micro timeframes
// say *inside that leg*. Later stages may read earlier artifacts and never
// mutate them; each artifact is immutable and carries the version of the data
// it was decided on.
//
// Stage order is the executable contract: NO stage may run before its inputs
// exist, and a stage that cannot produce its artifact returns `null` with an
// error code instead of inventing a value.

export const STAGE_ORDER = Object.freeze(["heading", "legs", "scope", "micros", "synthesis", "explain"]);

// Verdict phase as an ordered state machine. `phase` only ever moves forward
// within one evaluation, and the last phase reached is the verdict's state:
//   NO_DATA           — nothing usable to say
//   CONTEXT_ONLY      — the HTF heading exists, no leg structure yet
//   INSUFFICIENT_LEGS — heading and legs exist but too few to locate price
//   TREND             — price is in a trend-side leg, no micro trigger yet
//   RETRACEMENT       — price is in a counter-trend leg inside the HTF trend
//   AT_RISK           — the retracement is deep enough to threaten the heading
//   TRIGGERED         — a leg-scoped micro trigger fired in the heading's direction
//   INVALIDATED       — price closed through the leg's invalidation level
export const PHASES = Object.freeze({
  NO_DATA: "NO_DATA",
  CONTEXT_ONLY: "CONTEXT_ONLY",
  INSUFFICIENT_LEGS: "INSUFFICIENT_LEGS",
  TREND: "TREND",
  RETRACEMENT: "RETRACEMENT",
  AT_RISK: "AT_RISK",
  TRIGGERED: "TRIGGERED",
  INVALIDATED: "INVALIDATED",
});

export const PHASE_ORDER = Object.freeze([
  PHASES.NO_DATA,
  PHASES.CONTEXT_ONLY,
  PHASES.INSUFFICIENT_LEGS,
  PHASES.TREND,
  PHASES.RETRACEMENT,
  PHASES.AT_RISK,
  PHASES.TRIGGERED,
  PHASES.INVALIDATED,
]);

// Which stage artifact a phase implies: the highest stage that produced a value.
export const PHASE_STAGE = Object.freeze({
  NO_DATA: null,
  CONTEXT_ONLY: "heading",
  INSUFFICIENT_LEGS: "legs",
  TREND: "scope",
  RETRACEMENT: "scope",
  AT_RISK: "scope",
  TRIGGERED: "micros",
  INVALIDATED: "micros",
});

export const REGIMES = Object.freeze({ TREND: "trend", RANGE: "range", TRANSITION: "transition" });
export const LEG_KIND = Object.freeze({ IMPULSE: "impulse", RETRACE: "retrace" });
export const LEG_STATUS = Object.freeze({ CLOSED: "closed", OPEN: "open" });

// What a micro timeframe is allowed to do to a verdict. Roles are looked up from
// a legKind x micro table (micros.js), never decided at the call site.
export const MICRO_ROLE = Object.freeze({
  TRIGGER: "trigger",
  CONFIRMATION: "confirmation",
  INVALIDATION: "invalidation",
  TARGET: "target",
  CONTEXT: "context",
});

export const ERROR_CODES = Object.freeze({
  NO_FRAMES: "NO_FRAMES",
  NO_HTF: "NO_HTF",
  NO_ATR: "NO_ATR",
  INSUFFICIENT_LEGS: "INSUFFICIENT_LEGS",
  BAD_LEG: "BAD_LEG",
  BAD_SCOPE: "BAD_SCOPE",
  BAD_BARS: "BAD_BARS",
  STAGE_ORDER: "STAGE_ORDER",
});

export class TopDownContractError extends Error {
  constructor(code, message, detail = null) {
    super(`${code}: ${message}`);
    this.name = "TopDownContractError";
    this.code = code;
    this.detail = detail;
  }
}

// ---------------------------------------------------------------------------
// Clock — one normalizer for the whole pipeline.
//
// The legacy entry points disagree about the unit: `computeSymbolBias` treats
// `extras.now` as milliseconds, `auditBars` feeds it to `new Date(...)` (so
// epoch *seconds* become 1970 and every bar reads as "in the future"), and the
// contract test passes seconds. Resolve it once, here, and let every stage take
// the resolved pair.
// ---------------------------------------------------------------------------
// The canonical seconds converter lives in lib/time.js (the project's mandated
// time module); the pipeline re-exports it under its own name so its call sites
// read as clock resolution rather than timezone arithmetic.
import { toUtcSec } from "../../time.js";

export function toEpochSec(now) {
  const sec = toUtcSec(now);
  return Number.isFinite(sec) ? sec : null;
}

export function normalizeClock(now) {
  const ms = now instanceof Date
    ? now.getTime()
    : Number.isFinite(now)
      ? (now > 1e11 ? now : now * 1000)
      : Date.now();
  const sec = Math.floor(ms / 1000);
  return { ms, sec, iso: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------------------
// Content-addressed ids.
//
// A lower-timeframe artifact must be able to name the exact parent leg it was
// scoped to. Deriving the id from the leg's own geometry (not a counter) means
// the same leg keeps the same id across runs and replays, and a changed
// geometry can never inherit an old id's evidence.
// ---------------------------------------------------------------------------
export function stableHash(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function legId({ tf, startTime, endTime, dir }) {
  return `L${dir > 0 ? "+" : "-"}:${tf}:${stableHash(`${tf}|${startTime}|${endTime}|${dir}`)}`;
}

export function verdictId({ symbol, asOf, barsVersion, dir, currentLegId }) {
  return `V:${stableHash(`${symbol}|${asOf}|${barsVersion}|${dir}|${currentLegId ?? "none"}`)}`;
}

// ---------------------------------------------------------------------------
// Assertions — cheap, always on. A stage that emits a malformed artifact throws
// here rather than letting a downstream stage average a NaN into a verdict.
// ---------------------------------------------------------------------------
const finite = (v) => typeof v === "number" && Number.isFinite(v);

export function assertHeading(h) {
  if (!h || typeof h !== "object") {
    throw new TopDownContractError(ERROR_CODES.NO_HTF, "heading artifact missing");
  }
  if (![1, 0, -1].includes(h.dir)) {
    throw new TopDownContractError(ERROR_CODES.NO_HTF, `heading.dir must be 1|0|-1, got ${h.dir}`);
  }
  if (!Object.values(REGIMES).includes(h.regime)) {
    throw new TopDownContractError(ERROR_CODES.NO_HTF, `heading.regime invalid: ${h.regime}`);
  }
  if (!finite(h.strength) || h.strength < 0 || h.strength > 1) {
    throw new TopDownContractError(ERROR_CODES.NO_HTF, `heading.strength out of [0,1]: ${h.strength}`);
  }
  // A heading with no direction may not claim trend strength: that combination
  // is what let the legacy engine emit a confident verdict from a mixed tape.
  if (h.dir === 0 && h.strength > 0.5) {
    throw new TopDownContractError(ERROR_CODES.NO_HTF, "heading has no direction but claims strength > 0.5");
  }
  return h;
}

export function assertLeg(leg) {
  if (!leg || typeof leg !== "object") {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, "leg missing");
  }
  if (!leg.id || typeof leg.id !== "string") {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, "leg has no id");
  }
  if (![1, -1].includes(leg.dir)) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg.dir must be 1|-1: ${leg.id}`);
  }
  if (!finite(leg.start?.time) || !finite(leg.end?.time)) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg endpoints not finite: ${leg.id}`);
  }
  if (leg.end.time < leg.start.time) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg ends before it starts: ${leg.id}`);
  }
  if (!finite(leg.start.price) || !finite(leg.end.price)) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg prices not finite: ${leg.id}`);
  }
  // dir must agree with the geometry, or every downstream fib level inverts.
  const geom = Math.sign(leg.end.price - leg.start.price);
  if (geom !== leg.dir) {
    throw new TopDownContractError(
      ERROR_CODES.BAD_LEG,
      `leg.dir ${leg.dir} contradicts its prices (${leg.start.price} -> ${leg.end.price}): ${leg.id}`,
    );
  }
  if (!finite(leg.sizePoints) || leg.sizePoints <= 0) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg.sizePoints must be > 0: ${leg.id}`);
  }
  if (!Object.values(LEG_KIND).includes(leg.kind)) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, `leg.kind invalid: ${leg.kind}`);
  }
  return leg;
}

export function assertLegs(legs) {
  if (!Array.isArray(legs)) {
    throw new TopDownContractError(ERROR_CODES.BAD_LEG, "legs must be an array");
  }
  legs.forEach(assertLeg);
  for (let i = 1; i < legs.length; i++) {
    // Alternation is structural: two consecutive legs in the same direction means
    // the pivot sequence was not collapsed, and every retracement depth after it
    // is measured from the wrong origin.
    if (legs[i].dir === legs[i - 1].dir) {
      throw new TopDownContractError(
        ERROR_CODES.BAD_LEG,
        `legs ${legs[i - 1].id} and ${legs[i].id} share direction ${legs[i].dir} (no alternation)`,
      );
    }
  }
  return legs;
}

export function assertScope(scope) {
  if (!scope || typeof scope !== "object") {
    throw new TopDownContractError(ERROR_CODES.BAD_SCOPE, "scope missing");
  }
  if (!scope.legId || typeof scope.legId !== "string") {
    throw new TopDownContractError(ERROR_CODES.BAD_SCOPE, "scope has no legId");
  }
  if (!finite(scope.progress) || scope.progress < 0 || scope.progress > 1.5) {
    throw new TopDownContractError(ERROR_CODES.BAD_SCOPE, `scope.progress out of range: ${scope.progress}`);
  }
  if (!Array.isArray(scope.allowedDirections) || !scope.allowedDirections.length) {
    throw new TopDownContractError(ERROR_CODES.BAD_SCOPE, "scope allows no direction");
  }
  return scope;
}

export function round(v, dp = 2) {
  if (!finite(v)) return null;
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

export function clampTo(v, lo, hi) {
  return Math.min(hi, Math.max(lo, finite(v) ? v : lo));
}
