// Stage 4 — Micros, leg-scoped.
//
// Every micro evaluator already existed. What was missing is that none of them
// knew which leg it was looking at, so all of them were weighed as free-standing
// evidence and a counter-trend 15M read could cancel an H4 breakout.
//
// Here each micro runs on the *scoped window* from Stage 3 and returns a role
// taken from the scope's role table, never from the call site. Two hard rules:
//
//   1. Evidence older than the current leg is `outside` and cannot fire. A sweep
//      from six hours ago is not a trigger for the leg price is in now.
//   2. A micro whose direction is not admissible in this scope cannot contribute
//      points, whatever its own conviction. In a trend retracement the admissible
//      direction is the heading's, so a bearish 15M read is context, not a veto.
//
// Output is a list of uniform records, so synthesis never has to special-case a
// micro's shape:
//   { micro, tf, role, dir, fired, strength, at, inWindow, evidence, reason }

import { analyzeStructure } from "../structure.js";
import { sweepWickCandle, grindThenDisplacement } from "../reversals.js";
import { analyze4HFVGs } from "../htfFvg.js";
import { liquidityMap } from "../liquidity.js";
import { volRead } from "../volume.js";
import { sanitizeBars } from "../adaptive.js";
import { avgRange } from "../../patterns/core.js";
import { MICRO_ROLE, round, TopDownContractError, ERROR_CODES } from "./contract.js";

const NEUTRAL = 0;

function record({ micro, tf, role, dir, fired, strength, at, inWindow, evidence, reason }) {
  return {
    micro,
    tf,
    role: role ?? MICRO_ROLE.CONTEXT,
    dir: [1, -1, 0].includes(dir) ? dir : NEUTRAL,
    fired: Boolean(fired),
    strength: round(Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0)), 4),
    at: at ?? null,
    inWindow,
    admissible: false, // filled in by the scope filter below
    evidence: evidence ?? null,
    reason: reason ?? null,
  };
}

// --- structure: the leg-level read of the drilled timeframe -----------------
function evalStructure(bars, atr, { tf, scope }) {
  if (bars.length < 12) return record({ micro: "structure", tf, role: scope.roleTable.structure, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const s = analyzeStructure(bars, atr, { tf });
  const ev = s.lastEvent ?? null;
  const inWindow = ev ? ev.time >= (scope.legStartTime ?? -Infinity) : false;
  // A break of structure in direction d supports d; a change of character (MSS)
  // is the first evidence of the *new* direction, which is what ends a pullback.
  const dir = ev?.dir ?? 0;
  return record({
    micro: "structure",
    tf,
    role: scope.roleTable.structure,
    dir,
    fired: Boolean(ev) && inWindow,
    strength: ev ? Math.min(1, 0.45 + 0.35 * Math.min(1, Math.abs(s.strength ?? 0)) + (ev.type === "BOS" ? 0.15 : 0.05)) : 0,
    at: ev?.time ?? null,
    inWindow,
    evidence: ev ? { type: ev.type, dir: ev.dir, seq: s.seq, displaced: Boolean(ev.displaced), quality: round(s.quality, 4) } : null,
    reason: ev ? `${tf} ${ev.type} ${ev.dir > 0 ? "up" : "down"}${inWindow ? "" : " (before this leg)"}` : `${tf} no structure event`,
  });
}

// --- sweep: the trigger micro ----------------------------------------------
function evalSweep(bars, atr, { tf, scope }) {
  if (bars.length < 10) return record({ micro: "sweep", tf, role: scope.roleTable.sweep, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const sw = sweepWickCandle(bars, atr, 24);
  if (!sw) return record({ micro: "sweep", tf, role: scope.roleTable.sweep, dir: 0, fired: false, strength: 0, inWindow: false, reason: `${tf} no sweep in last 24 bars` });
  const inWindow = sw.knownAt >= (scope.legStartTime ?? -Infinity);
  return record({
    micro: "sweep",
    tf,
    role: scope.roleTable.sweep,
    dir: sw.dir,
    fired: inWindow,
    strength: sw.grade === "A" ? 0.85 : 0.6,
    at: sw.knownAt,
    inWindow,
    evidence: { kind: sw.kind, grade: sw.grade, extreme: round(sw.extreme, 6), age: sw.age, reclaimed: Boolean(sw.reclaimed) },
    reason: `${tf} ${sw.kind} ${sw.dir > 0 ? "bullish" : "bearish"} grade ${sw.grade}${inWindow ? "" : " (before this leg)"}`,
  });
}

// --- displacement: grind then expansion ------------------------------------
function evalDisplacement(bars, atr, { tf, scope }) {
  if (bars.length < 12) return record({ micro: "displacement", tf, role: scope.roleTable.displacement, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const d = grindThenDisplacement(bars, atr);
  if (!d) return record({ micro: "displacement", tf, role: scope.roleTable.displacement, dir: 0, fired: false, strength: 0, inWindow: false, reason: `${tf} no displacement` });
  const inWindow = d.knownAt >= (scope.legStartTime ?? -Infinity);
  return record({
    micro: "displacement",
    tf,
    role: scope.roleTable.displacement,
    dir: d.dir,
    fired: inWindow,
    strength: Math.min(1, 0.5 + 0.5 * (Number.isFinite(d.quality) ? d.quality : 0.5)),
    at: d.knownAt,
    inWindow,
    evidence: { kind: d.kind, ratio: d.ratio, quality: d.quality },
    reason: `${tf} ${d.kind} ${d.dir > 0 ? "up" : "down"} (x${d.ratio})${inWindow ? "" : " (before this leg)"}`,
  });
}

// --- fvg: the leg's internal imbalance, usually a target --------------------
function evalFvg(bars, atr, { tf, scope, price }) {
  if (bars.length < 25) return record({ micro: "fvg", tf, role: scope.roleTable.fvg, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const f = analyze4HFVGs(bars, atr, Math.min(160, bars.length));
  const gaps = [...(f.activeGaps || []), ...(f.unmitigated || [])];
  if (!gaps.length) return record({ micro: "fvg", tf, role: scope.roleTable.fvg, dir: 0, fired: false, strength: 0, inWindow: false, reason: `${tf} no unmitigated gap in scope` });
  // Closest gap on each side of price; a target must be ahead of price, not behind.
  let best = null;
  for (const g of gaps) {
    const mid = Number.isFinite(g.mid) ? g.mid : (g.top + g.bottom) / 2;
    const dist = Math.abs(mid - price);
    if (!best || dist < best.dist) best = { g, mid, dist };
  }
  const dir = best.mid > price ? 1 : -1;
  const inWindow = (best.g.time ?? best.g.startTime ?? 0) >= (scope.legStartTime ?? -Infinity);
  return record({
    micro: "fvg",
    tf,
    role: scope.roleTable.fvg,
    dir,
    fired: inWindow,
    strength: 0.5,
    at: best.g.time ?? best.g.startTime ?? null,
    inWindow,
    evidence: { top: round(best.g.top, 6), bottom: round(best.g.bottom, 6), mid: round(best.mid ?? best.mid, 6), dist: round(best.dist, 6), dir: best.g.dir ?? null },
    reason: `${tf} gap ${best.mid > price ? "above" : "below"} at ${round(best.mid, 4)} (${round(best.dist, 4)} away)`,
  });
}

// --- liquidity: what the leg is drawing toward -----------------------------
function evalLiquidity(bars, atr, { tf, scope, price }) {
  if (bars.length < 20) return record({ micro: "liquidity", tf, role: scope.roleTable.liquidity, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const lm = liquidityMap(bars, atr, {});
  const above = lm.draws?.above?.[0] ?? null;
  const below = lm.draws?.below?.[0] ?? null;
  // The draw is the level the leg is heading for: take the one in the leg's
  // direction, and only fall back to the nearer one when the leg's side is empty.
  const wanted = scope.legDir > 0 ? above : below;
  const lv = wanted ?? above ?? below;
  if (!lv) return record({ micro: "liquidity", tf, role: scope.roleTable.liquidity, dir: 0, fired: false, strength: 0, inWindow: false, reason: `${tf} no resting draw` });
  const dir = lv.price > price ? 1 : -1;
  return record({
    micro: "liquidity",
    tf,
    role: scope.roleTable.liquidity,
    dir,
    fired: true,
    strength: 0.55,
    at: lv.time ?? null,
    inWindow: true,
    evidence: { price: round(lv.price, 6), kind: lv.kind ?? lv.type ?? null, dist: round(Math.abs(lv.price - price), 6), side: dir > 0 ? "above" : "below" },
    reason: `${tf} ${lv.kind ?? "level"} draw ${dir > 0 ? "above" : "below"} at ${round(lv.price, 4)}`,
  });
}

// --- volume: participation context, never a trigger ------------------------
function evalVolume(bars, atr, { tf, scope }) {
  if (bars.length < 30) return record({ micro: "volume", tf, role: MICRO_ROLE.CONTEXT, dir: 0, fired: false, strength: 0, inWindow: false, reason: `only ${bars.length} bars` });
  const v = volRead(bars, bars.length - 1, atr);
  const ratio = Number.isFinite(v.ratio) ? v.ratio : null;
  return record({
    micro: "volume",
    tf,
    role: MICRO_ROLE.CONTEXT,
    dir: 0,
    fired: Boolean(v.climax || v.absorption),
    strength: ratio === null ? 0 : Math.min(1, ratio / 2),
    at: null,
    inWindow: true,
    evidence: { ratio, sessionRatio: v.sessionRatio, delta: v.delta, absorption: v.absorption, climax: v.climax, thin: v.thin },
    reason: `${tf} participation x${ratio ?? "n/a"}${v.climax ? " (climax)" : ""}${v.thin ? " (thin)" : ""}`,
  });
}

/**
 * Run every micro inside the leg scope.
 *
 * @returns {{ micros: object[], helpers: object }} — `helpers` carries the
 *          leg-scoped reads synthesis needs but that are not votes (fib band,
 *          target distance, participation).
 */
export function runMicros(frames, heading, scope, legsArt, opts = {}) {
  if (!scope) throw new TopDownContractError(ERROR_CODES.BAD_SCOPE, "micros need a scope");
  const scoped = { ...scope, legStartTime: legsArt?.currentLeg?.start?.time ?? -Infinity };
  const micros = [];

  for (const [tf, win] of Object.entries(scope.windows || {})) {
    const bars = sanitizeBars(win.context) || [];
    if (!bars.length) continue;
    const atr = Number.isFinite(win.legAtr) && win.legAtr > 0 ? win.legAtr : avgRange(bars);
    const ctx = { tf, scope: scoped, price: scope.price };
    micros.push(evalStructure(bars, atr, ctx));
    micros.push(evalSweep(bars, atr, ctx));
    micros.push(evalDisplacement(bars, atr, ctx));
    micros.push(evalFvg(bars, atr, ctx));
    micros.push(evalLiquidity(bars, atr, ctx));
    micros.push(evalVolume(bars, atr, ctx));
  }

  // The admissibility gate: a micro may only contribute in a direction the scope
  // allows. Everything else stays in the record as context, explicitly labelled.
  const allowed = new Set(scope.allowedDirections || []);
  for (const m of micros) {
    if (!m.fired) { m.admissible = false; continue; }
    if (m.role === MICRO_ROLE.CONTEXT) { m.admissible = false; continue; }
    m.admissible = m.dir === 0 ? false : allowed.has(m.dir);
  }

  const byMicro = {};
  for (const m of micros) {
    (byMicro[m.micro] ||= []).push(m);
  }

  return {
    stage: "micros",
    legId: scope.legId,
    micros,
    byMicro,
    fired: micros.filter((m) => m.fired),
    admissible: micros.filter((m) => m.admissible),
    blocked: micros.filter((m) => m.fired && !m.admissible),
    helpers: {
      // Nearest target in the heading's direction, as a price and a distance in ATR.
      nearestTarget: nearestTarget(micros, scope),
      participation: micros.find((m) => m.micro === "volume")?.evidence ?? null,
    },
  };
}

function nearestTarget(micros, scope) {
  const dir = scope.headingDir || scope.legDir;
  let best = null;
  for (const m of micros) {
    if (m.role !== MICRO_ROLE.TARGET || !m.fired || m.dir !== dir || !m.evidence) continue;
    const price = m.evidence.price ?? m.evidence.mid;
    if (!Number.isFinite(price)) continue;
    const dist = Math.abs(price - scope.price);
    if (!best || dist < best.dist) best = { price: round(price, 6), dist: round(dist, 6), source: m.micro, tf: m.tf };
  }
  return best;
}
