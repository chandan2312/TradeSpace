// Bias engine v2.2 — module upgrade contracts (queue U-01, U-02, U-07, U-12, U-16).
// Proves:
//   1. the closed-market window is Europe/Athens-derived and DST-correct, with no
//      UTC hour arithmetic left in the data layer (AGENTS.md 1.7);
//   2. timestamp semantics resolve once per frame but a per-bar override still wins;
//   3. the bar fingerprint is stable for identical bars and moves when a bar moves;
//   4. the lens vote and its agreement read ONE weight table, so the verdict's
//      confidence can never disagree with its own arithmetic;
//   5. weightedMean is the 0..1 graded evidence mean and conviction is its alias.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isBrokerWeekend, framesVersion, normalizeClosedBars, auditBars } from "./lib/bias/data.js";
import { lensVote, LENSES } from "./lib/bias/lenses.js";
import { detectOrderBlocks } from "./lib/bias/zones.js";
import { weightedMean, conviction } from "./lib/bias/adaptive.js";

let failed = 0;
function ok(cond, msg) {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
}

// ---- 1. broker week: Saturday/Sunday in Athens is closed, all year ----------
const at = (iso) => Date.parse(iso);
ok(isBrokerWeekend(at("2026-12-12T12:00:00Z")) === true, "winter Saturday is closed");
ok(isBrokerWeekend(at("2026-07-18T12:00:00Z")) === true, "summer Saturday is closed");
ok(isBrokerWeekend(at("2026-12-13T12:00:00Z")) === true, "winter Sunday is closed");
ok(isBrokerWeekend(at("2026-07-19T12:00:00Z")) === true, "summer Sunday is closed");
// Friday 23:30 Athens: 21:30Z in EET (winter), 20:30Z in EEST (summer) — still open.
ok(isBrokerWeekend(at("2026-12-11T21:30:00Z")) === false, "winter Friday 23:30 Athens is open");
ok(isBrokerWeekend(at("2026-07-10T20:30:00Z")) === false, "summer Friday 23:30 Athens is open");
// Monday 00:30 Athens: 22:30Z winter, 21:30Z summer — reopened.
ok(isBrokerWeekend(at("2026-12-13T22:30:00Z")) === false, "winter Monday 00:30 Athens is open");
ok(isBrokerWeekend(at("2026-07-13T21:30:00Z")) === false, "summer Monday 00:30 Athens is open");

// Protocol guard: the data layer must not classify time with UTC hour arithmetic.
const dataSrc = readFileSync("./lib/bias/data.js", "utf8").replace(/\/\/[^\n]*/g, "");
ok(!/getUTCHours\(/.test(dataSrc), "data layer has no getUTCHours() session classification");
ok(!/getUTCDay\(/.test(dataSrc), "data layer has no getUTCDay() session classification");

// ---- 2. one semantics per frame, per-bar override still honoured -----------
const baseSec = 1_700_000_000; // 2023-11-14T22:13:20Z
const rows = [
  { t: baseSec, o: 1, h: 2, l: 0.5, c: 1.5, v: 10, timestampSemantics: "UTC_INSTANT" },
  { t: baseSec + 900, o: 1.5, h: 2.5, l: 1, c: 2, v: 11 },
];
const utcOnly = normalizeClosedBars(rows, "M15", { now: (baseSec + 3600) * 1000, timestampSemantics: "UTC_INSTANT" });
ok(utcOnly.length === 2, "two closed bars normalised");
ok(utcOnly.every((b) => b.timestampSemantics === "UTC_INSTANT"), "every normalised bar stamps UTC_INSTANT");
ok(utcOnly[0].time === baseSec, "UTC_INSTANT frame keeps the raw instant");

// Frame default is BROKER_NAIVE, but bar 0 overrides to UTC_INSTANT: the override must survive.
// Output is time-sorted, so match by instant rather than by position.
const mixed = normalizeClosedBars(rows, "M15", { now: (baseSec + 10 * 3600) * 1000, timestampSemantics: "BROKER_NAIVE" });
ok(mixed.some((b) => b.time === baseSec), "per-bar UTC_INSTANT override beats the frame default");
ok(!mixed.some((b) => b.time === baseSec + 900), "bar without an override still uses the frame semantics");

// ---- 3. bar fingerprint ----------------------------------------------------
const framesA = { M15: utcOnly, H1: utcOnly };
const framesB = { M15: utcOnly.map((b) => ({ ...b })), H1: utcOnly.map((b) => ({ ...b })) };
ok(framesVersion(framesA) === framesVersion(framesB), "identical bars produce the same barsVersion");
ok(framesVersion(framesA) === framesVersion({ ...framesA, snapshot: { asOf: 1 } }), "snapshot key does not perturb barsVersion");
const moved = framesB.M15.map((b, i) => (i === 1 ? { ...b, close: b.close + 0.25 } : b));
ok(framesVersion({ ...framesB, M15: moved }) !== framesVersion(framesA), "a moved close changes barsVersion");
ok(/^b[0-9a-f]{8}$/.test(framesVersion(framesA)), "barsVersion is a short stable token");
ok(framesVersion({ M15: [] }) === framesVersion({ M15: [] }), "empty frames are handled without throwing");

// ---- 4. lens vote and agreement share one weight table --------------------
const drives = [];
for (const { id } of LENSES) drives.push({ lens: id, dir: 1, w: 6, label: `${id}+` });
drives.push({ lens: "structure", dir: -1, w: 4, label: "structure−" });
drives.push({ lens: "volume", dir: -1, w: 3, label: "volume−" });
const fitness = Object.fromEntries(LENSES.map(({ id }) => [id, 0.8]));

const v1 = lensVote(drives, fitness);
const v2 = lensVote(drives.map((d) => ({ ...d })), fitness);
ok(JSON.stringify(v1) === JSON.stringify(v2), "lensVote is deterministic for identical drives");

const lensIds = Object.keys(v1.lenses);
ok(lensIds.every((id) => v1.weights[id]), "every voting lens has a weight-table row");
ok(lensIds.every((id) => [1, 0.35, 1.35].includes(v1.weights[id].tilt)), "tilt is always one of 1 / 0.35 / 1.35");

let num = 0;
let den = 0;
for (const id of lensIds) {
  num += v1.lenses[id].score * v1.weights[id].wt;
  den += v1.weights[id].effWeight;
}
const expectedFinal = Math.min(100, Math.max(-100, num / den));
ok(Math.abs(expectedFinal - v1.final) < 1e-9, "final equals the table's own numerator over denominator");

function agreementFromTable(out) {
  let agree = 0;
  let mass = 0;
  for (const id of Object.keys(out.lenses)) {
    const t = out.weights[id];
    if (!t) continue;
    mass += t.wt * t.effMag;
    if (Math.abs(out.lenses[id].score) >= 10 && Math.sign(out.lenses[id].score) === Math.sign(out.final)) {
      agree += t.wt * Math.abs(out.lenses[id].score);
    }
  }
  return mass ? Math.round((agree / mass) * 100) : 100;
}
ok(agreementFromTable(v1) === v1.agreement, "agreement recomputed from the same table matches the reported agreement");
const shareSum = Object.values(v1.scoreShare).reduce((s, x) => s + x, 0);
ok(Math.abs(shareSum - v1.final) < 0.5, "per-lens score shares add up to the verdict (rounding tolerance)");
ok(Object.keys(v1.scoreShare).length === lensIds.length, "every lens reports its share of the verdict");
ok(v1.clamped === false, "a normal verdict is not clamp-limited");
ok(
  lensIds.every((id) => Math.abs(v1.lenses[id].weight - v1.weights[id].wt) < 5e-4),
  "each lens exposes the wt the vote used (rounded to 3dp)",
);

// Zero-score reversal lens under an active setup: both passes must apply the 1.35x elevation.
const deadlocked = [
  { lens: "structure", dir: 1, w: 8, label: "s+" },
  { lens: "fvg", dir: 1, w: 8, label: "f+" },
  { lens: "reversal", dir: 1, w: 5, label: "r+" },
  { lens: "reversal", dir: -1, w: 5, label: "r−" },
];
const deadFit = Object.fromEntries(LENSES.map(({ id }) => [id, 0.8]));
const v3 = lensVote(deadlocked, deadFit, { setupActive: true, setupDir: 1 });
ok(v3.lenses.reversal.score === 0, "the synthetic reversal lens is internally deadlocked at 0");
ok(v3.weights.reversal.tilt === 1.35, "deadlocked reversal keeps the 1.35x reversal authority");
ok(
  Math.abs(v3.weights.reversal.wt - v3.weights.reversal.wt) < 1e-9 &&
    v3.weights.reversal.wt > v3.lenses.reversal.base * v3.lenses.reversal.fitness * v3.weights.reversal.massMult,
  "the tilt is inside wt, not applied after it",
);
ok(agreementFromTable(v3) === v3.agreement, "agreement still derives from the single table when a lens is deadlocked");

// ---- 5. zones expose their distance to price in ATRs (U-14) ---------------
const mkBar = (i, open, high, low, close) => ({ time: 1700000000 + i * 3600, open, high, low, close, volume: 1000, closed: true });
const obFixture = [
  mkBar(0, 99, 100, 98.5, 99.5),
  mkBar(1, 100, 101, 99.5, 100.5),
  mkBar(2, 100.5, 102, 100, 101.5),
  mkBar(3, 101.5, 104.0, 101, 103.5),
  mkBar(4, 103.5, 103.8, 101.5, 102.0),
  mkBar(5, 102.0, 102.5, 100.0, 100.5),
  mkBar(6, 100.5, 101.0, 98.0, 98.5),
  mkBar(7, 98.5, 98.8, 97.0, 97.2),
  mkBar(8, 97.2, 99.5, 97.1, 99.2),
  mkBar(9, 99.2, 102.0, 99.0, 101.8),
  mkBar(10, 101.8, 104.8, 102.0, 104.6),
  mkBar(11, 104.6, 105.5, 104.2, 105.2),
];
const avgAtr = 1.0;
const zones = detectOrderBlocks(obFixture, avgAtr, 30);
const pxLast = obFixture[obFixture.length - 1].close;
ok(zones.length > 0, "the fixture produces at least one order block");
ok(
  zones.every((z) => Number.isFinite(z.distAtr) && z.distAtr >= 0),
  "every zone carries a finite distAtr in ATR units",
);
ok(
  zones.every((z) => Math.abs(z.distAtr - Math.round((Math.abs(pxLast - (z.dir === 1 ? z.top : z.bottom)) / avgAtr) * 1000) / 1000) < 1e-9),
  "distAtr is |price - near edge| in ATRs, to 3dp",
);

// ---- 6. closed-bar contract at the boundary (U-03) ------------------------
const goodFrames = { M15: utcOnly.map((b) => ({ ...b, closed: true })) };
ok(auditBars(goodFrames, { now: (baseSec + 3600) * 1000 }).length === 0, "clean frames raise no bar violations");
const openFrame = { M15: goodFrames.M15.map((b, i) => (i === 1 ? { ...b, closed: false } : b)) };
ok(auditBars(openFrame, { now: (baseSec + 3600) * 1000 }).some((v) => /not a closed bar/.test(v)), "an open bar is reported");
const dupFrame = { M15: [goodFrames.M15[0], { ...goodFrames.M15[1], time: goodFrames.M15[0].time }] };
ok(auditBars(dupFrame, { now: (baseSec + 3600) * 1000 }).some((v) => /strictly ascending/.test(v)), "a duplicated timestamp is reported");
const futureFrame = { M15: goodFrames.M15 };
ok(auditBars(futureFrame, { now: (baseSec - 60) * 1000 }).some((v) => /not closed at asOf/.test(v)), "a bar beyond asOf is reported");
let threw = false;
try {
  auditBars(openFrame, { now: (baseSec + 3600) * 1000, strict: true });
} catch {
  threw = true;
}
ok(threw, "STRICT_BARS mode throws instead of analysing an open bar");
ok(auditBars({}, {}).length === 0, "an empty bundle is not a violation");
ok(!framesVersion(goodFrames).includes("undefined"), "barsVersion is a clean token");

// ---- 7. weighted mean ------------------------------------------------------
ok(weightedMean([[0.5, 1]]) === 0.5, "single observation passes through");
ok(weightedMean([[null, 1], [0.8, 2]]) === 0.8, "missing evidence is skipped, not counted as neutral");
ok(weightedMean([]) === 0, "no evidence returns 0 so a caller can tell it from 0.5");
ok(weightedMean([[0.9, 3], [0.1, 1]]) === 0.7, "weights bias the mean");
ok(weightedMean([[2, 1]]) === 1, "out-of-range evidence is clamped to 1");
ok(conviction === weightedMean, "conviction is the same function as weightedMean");

console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
process.exit(failed ? 1 : 0);
