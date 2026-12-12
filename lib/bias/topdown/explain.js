// Stage 6 — Explain.
//
// The sentence a desk would say. If the pipeline cannot say it in one line, the
// verdict is not understood well enough to be shown to a trader:
//
//   "1D up, H4 impulse stalled at 2400, current H4 leg is a 61.8% retracement
//    into demand, 15M CHoCH up inside the leg -> long trigger, invalidation 2387."
//
// Nothing here computes: it only renders what the earlier stages already proved.
// Any number it prints must exist in their artifacts, so the explanation can
// never disagree with the verdict it describes.

import { PHASES, LEG_KIND, round } from "./contract.js";
import { LEVEL_REACH } from "./synthesis.js";

const DIR_WORD = { 1: "up", "-1": "down", 0: "flat" };

function direction(dir) {
  return DIR_WORD[String(dir)] ?? "flat";
}

function fmt(v, dp = 2) {
  return Number.isFinite(v) ? String(round(v, dp)) : "n/a";
}

// The pool a strong level took, in the few words a desk would use. Equal pools
// are named by their touch count because that is the liquidity story.
function poolNote(level) {
  const pool = level?.pool;
  if (!pool?.kind) return "";
  if (pool.touches >= 2) return `, took ${pool.touches} equal ${pool.kind === "inducement" ? "inducement" : "levels"}`;
  return `, took ${pool.kind}`;
}

export function explain({ heading, legs, scope, micros, verdict }) {
  if (!heading) return "No HTF data: no D1 or H4 bars to locate price.";
  if (!verdict) return `${direction(heading.dir)} ${heading.regime} heading, no verdict produced.`;

  const parts = [];

  // 1. The heading.
  const d1 = heading.structure?.D1;
  const h4 = heading.structure?.H4;
  const htfBits = [];
  if (d1) htfBits.push(`D1 ${direction(d1.dir)} (${d1.seq ?? "no sequence"})`);
  if (h4) htfBits.push(`H4 ${h4.dir === 0 ? "no structure break" : `${direction(h4.dir)}${h4.event ? ` after ${h4.event}` : ""}`}`);
  parts.push(htfBits.length ? htfBits.join(", ") : `${heading.regime} tape`);

  // 2. The leg price is in.
  if (scope) {
    const leg = legs?.currentLeg;
    const kindWord = scope.legKind === LEG_KIND.IMPULSE ? "impulse" : "retracement";
    const depth = Number.isFinite(scope.retraceDepth) ? `${round(scope.retraceDepth * 100, 1)}% ` : "";
    const span = leg ? `${fmt(Math.min(leg.start.price, leg.end.price))}-${fmt(Math.max(leg.start.price, leg.end.price))}` : "";
    // An open leg ends at the current bar, so "100% through it" would be a
    // tautology. Say where price is instead: at the leg's extreme.
    const where = leg?.status === "open"
      ? `price is at the ${scope.legDir > 0 ? "high" : "low"} extreme of an open ${scope.legTf} ${kindWord}`
      : `price is ${round(scope.progress * 100, 0)}% through a ${scope.legTf} ${kindWord}`;
    parts.push(`${where}${depth ? ` (${depth}of the prior impulse)` : ""}${span ? ` ${span}` : ""}`);
    if (scope.stance) parts.push(`stance ${scope.stance}`);
  } else if (legs?.error) {
    parts.push(`no usable leg structure (${legs.reason ?? legs.error})`);
  }

  // 3. What the micros said inside the leg.
  const fired = (micros?.micros ?? []).filter((m) => m.fired);
  if (fired.length) {
    const admissible = fired.filter((m) => m.admissible);
    const blocked = fired.filter((m) => !m.admissible);
    if (admissible.length) {
      parts.push(`inside the leg: ${admissible.map((m) => `${m.tf} ${m.micro} ${direction(m.dir)}`).join(", ")}`);
    }
    if (blocked.length) {
      parts.push(`${blocked.length} read(s) outside the admissible direction (${blocked.map((m) => `${m.tf} ${m.micro}`).join(", ")})`);
    }
  } else if (scope) {
    parts.push("no micro trigger inside the leg yet");
  }

  // 4. The verdict and its levels.
  const dirWord = verdict.biasDir === 0 ? "neutral" : verdict.biasDir > 0 ? "long" : "short";
  const trig = verdict.thesis?.trigger ? ` on ${verdict.thesis.trigger.tf} ${verdict.thesis.trigger.micro}` : "";
  parts.push(`${dirWord} bias, ${fmt(verdict.conviction, 0)}/100 conviction${trig}, phase ${verdict.phase}`);

  const inv = verdict.thesis?.invalidation;
  if (inv && Number.isFinite(inv.level)) parts.push(`invalidation ${fmt(inv.level)}`);
  const tgt = verdict.thesis?.target;
  if (tgt && Number.isFinite(tgt.price)) parts.push(`target ${fmt(tgt.price)}`);

  // 5. The proven levels. A strong low/high is a swing that took liquidity and
  // then broke structure, so it is named with the rule that proved it — the one
  // number a trader can check on the chart.
  const strong = verdict.thesis?.strongLevels ?? scope?.strongLevels ?? null;
  if (strong?.inThesis && Number.isFinite(strong.inThesis.price)) {
    const side = verdict.biasDir > 0 ? "low" : "high";
    parts.push(`strong ${side} ${fmt(strong.inThesis.price)} (${strong.inThesis.rule}${poolNote(strong.inThesis)}${strong.inThesis.grade ? `, grade ${strong.inThesis.grade}` : ""}) backs the thesis`);
  }
  if (strong?.opposing && Number.isFinite(strong.opposing.price) && Number.isFinite(scope?.opposingRoomAtr) && scope.opposingRoomAtr <= LEVEL_REACH.blockAtr) {
    parts.push(`strong ${verdict.biasDir > 0 ? "high" : "low"} ${fmt(strong.opposing.price)} (${strong.opposing.rule}${poolNote(strong.opposing)}) is ${round(scope.opposingRoomAtr, 2)} ATR overhead`);
  }
  // Rejected pullbacks are why a leg count changed: say how many were filtered.
  const rejected = legs?.rejections?.length ?? 0;
  if (rejected > 0) parts.push(`${rejected} noise pullback(s) filtered out of the leg sequence`);
  if (verdict.phase === PHASES.AT_RISK) parts.push("structure at risk: conviction capped");
  if (verdict.phase === PHASES.INVALIDATED) parts.push("thesis invalidated: stand aside until the heading is re-derived");

  return `${parts.join("; ")}.`;
}

export function explainShort({ verdict }) {
  if (!verdict) return "n/a";
  const word = verdict.biasDir === 0 ? "NEUTRAL" : verdict.biasDir > 0 ? "LONG" : "SHORT";
  return `${word} ${round(verdict.conviction, 0)} ${verdict.phase}`;
}
