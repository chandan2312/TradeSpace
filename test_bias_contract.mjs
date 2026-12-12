// Bias engine v2.1 — B0/B1 contract gates (findings F2, F8, F9).
// Proves three things the dossier asked for:
//   1. identical inputs produce identical bytes, with an explicit `now`;
//   2. `score` is always explainable as scoreRaw + contextAdj (x dampMult);
//   3. a missing conviction fails closed with a distinct veto code.
import fs from "node:fs";
import { CONVICTION, ENGINE_VERSION } from "./lib/bias/constants.js";
import { computeSymbolBias, aggregate } from "./lib/bias/engine.js";
import { convictionGateVetoes, resolveBrainConviction } from "./lib/bias/conviction.js";

let failed = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failed++;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---- synthetic frames (same deterministic shape the v5 test uses) ---------
const wig = (i, amp) => amp * Math.sin(i * 1.7) * 0.5;
function mkBars(t0, tfSec, closes, rangeMul = 1) {
  const bars = [];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    const o = i ? closes[i - 1] : c;
    const hi = Math.max(o, c) + rangeMul * (0.4 + 0.12 * Math.abs(Math.sin(i * 2.31)));
    const lo = Math.min(o, c) - rangeMul * (0.4 + 0.12 * Math.abs(Math.sin(i * 3.17)));
    bars.push({ time: t0 + i * tfSec, open: o, high: hi, low: lo, close: c, v: 100 + 40 * Math.abs(Math.sin(i * 1.3)) });
  }
  return bars;
}
const HOUR = 3600;
const DAY = 86400;
const day0 = 20000 * DAY;
const NOW = day0 + DAY + 18 * HOUR;

function frameSetDir(up) {
  const build = (n, amp) => {
    const c = [];
    for (let i = 0; i < n; i++) {
      const base = up ? 96 + (i / (n - 1)) * 6 : 102 - (i / (n - 1)) * 6;
      c.push(base + wig(i, amp));
    }
    return c;
  };
  return {
    M15: mkBars(day0 + DAY, 900, build(80, 0.3)),
    H1: mkBars(day0 + DAY - 20 * HOUR, HOUR, build(60, 0.4)),
    H4: mkBars(day0 + DAY - 60 * HOUR, 4 * HOUR, build(40, 0.5)),
    D1: mkBars(day0 - 20 * DAY, DAY, build(30, 0.6)),
  };
}

function frameSet() {
  return frameSetDir(true);
}

// ---- 1. reproducibility ---------------------------------------------------
const a = computeSymbolBias("EURUSD", frameSet(), { now: NOW });
const b = computeSymbolBias("EURUSD", frameSet(), { now: NOW });
ok(JSON.stringify(a) === JSON.stringify(b), "identical inputs + identical now produce identical bytes");
ok(a.asOf === NOW && a.at === NOW, "asOf and at both equal the passed clock (no wall-clock read)");
ok(a.engineVersion === ENGINE_VERSION, `verdict carries engineVersion (${ENGINE_VERSION})`);

const drift = computeSymbolBias("EURUSD", frameSet(), { now: NOW + 60000 });
ok(drift.asOf === NOW + 60000 && drift.at === NOW + 60000, "advancing now advances asOf/at");

const implicit = computeSymbolBias("EURUSD", frameSet());
ok(Number.isFinite(implicit.asOf) && implicit.asOf === implicit.at, "omitted now falls back to a single clock value");

// ---- 2. resolution block names its inputs --------------------------------
const framesA = frameSet();
const resolved = computeSymbolBias("EURUSD", framesA, { now: NOW });
ok(resolved.resolution?.asOf === NOW, "resolution.asOf matches the verdict clock");
ok(resolved.resolution?.engineVersion === ENGINE_VERSION, "resolution.engineVersion present");
ok(
  Object.entries(resolved.resolution?.frameCloseTimes || {}).every(([tf, t]) => t === framesA[tf][framesA[tf].length - 1].time),
  "resolution.frameCloseTimes records the last bar of every frame",
);
const lensIds = Object.keys(resolved.lenses || {});
const weightIds = Object.keys(resolved.resolution?.lensWeights || {});
ok(lensIds.length > 0 && lensIds.every((id) => weightIds.includes(id)), "resolution.lensWeights covers every voting lens");
ok(weightIds.every((id) => resolved.resolution.lensWeights[id] === null || Number.isFinite(resolved.resolution.lensWeights[id])), "every recorded lens weight is a number (null = lens had no evidence)");

// ---- 3. score decomposition survives aggregate ---------------------------
const books = [
  ["EURUSD", true], ["GBPUSD", false], ["USDJPY", true],
  ["AUDUSD", false], ["XAUUSD", true], ["EURGBP", false],
];
const results = books.map(([sym, up]) => computeSymbolBias(sym, frameSetDir(up), { now: NOW }));
ok(results.every((r) => r.score === r.scoreRaw && r.contextAdj === 0), "fresh verdict: score === scoreRaw and contextAdj === 0");
const raws = results.map((r) => r.scoreRaw);
const damp = results.map((r) => (typeof r.dampMult === "number" ? r.dampMult : 1));
aggregate(results);
ok(results.some((r) => r.contextAdj !== 0), "the book exercise actually applies a context adjustment");
results.forEach((r, i) => {
  const rebuilt = clamp(Math.round((raws[i] + r.contextAdj) * damp[i]), -100, 100);
  ok(Math.abs(r.score - rebuilt) <= 1, `${r.symbol}: score ${r.score} rebuilds from scoreRaw ${raws[i]} + contextAdj ${r.contextAdj} x ${damp[i]} => ${rebuilt}`);
});

// ---- 4. fail-closed conviction gate -------------------------------------
const missing = resolveBrainConviction({});
ok(missing.conviction === CONVICTION.fallback && missing.hasConviction === false, "absent conviction resolves to the fail-closed fallback");
for (const bad of [null, undefined, "", NaN, Infinity, -Infinity]) {
  const r = resolveBrainConviction({ conviction: bad });
  ok(r.hasConviction === false && r.conviction === CONVICTION.fallback, `conviction ${String(bad)} is treated as missing, not as a pass`);
}
ok(resolveBrainConviction({ conviction: 0 }).hasConviction === true, "zero is a real value (and still below every gate)");
ok(resolveBrainConviction({ conviction: "72" }).conviction === 72, "numeric string from a replay resolves to a number");

const vetoMissing = convictionGateVetoes({ hasConviction: false, conviction: 0, minConviction: CONVICTION.gateDefault, label: "m3" });
ok(vetoMissing.length === 1 && vetoMissing[0].code === "BIAS_UNAVAILABLE", "missing conviction yields the distinct BIAS_UNAVAILABLE veto");
const vetoLow = convictionGateVetoes({ hasConviction: true, conviction: 0, minConviction: CONVICTION.gateDefault, label: "m3" });
ok(vetoLow.length === 1 && vetoLow[0].code === "CONVICTION", "a real but weak conviction yields the CONVICTION veto");
ok(convictionGateVetoes({ hasConviction: true, conviction: 85, minConviction: CONVICTION.gateDefault, label: "m3" }).length === 0, "a conviction at or above the gate yields no veto");

// ---- 5. one source of truth for the numbers ------------------------------
const sources = [
  "lib/bias/brain.js",
  "lib/bias/engine.js",
  "lib/bias/lenses.js",
  "lib/bias/conviction.js",
  "lib/autonomous/scanner.js",
  "lib/autonomous/store.js",
];
const forbidden = [
  [/Math\.max\(35/, "hard-coded conviction floor 35"],
  [/Math\.min\(95/, "hard-coded conviction ceiling 95"],
  [/conviction[^\n;]*\|\|\s*70/, "conviction || 70 fallback"],
  [/\?\?\s*60[^\n]*conviction/i, "conviction ? 60 fallback"],
];
for (const file of sources) {
  const src = fs.readFileSync(file, "utf8");
  for (const [re, what] of forbidden) {
    ok(!re.test(src), `${file}: no ${what}`);
  }
}

console.log(failed ? `\n${failed} assertion(s) failed` : "\nALL BIAS CONTRACT TESTS PASSED");
process.exit(failed ? 1 : 0);
