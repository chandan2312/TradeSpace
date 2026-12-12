// Bias engine v2.2 — micro contract suite.
//
// Every micro in the bias engine is meant to be a pure function of closed bars:
// same bars in, same evidence out, no mutation of the caller's candles, no NaN
// leaking into a weight, and no reference to a bar that does not exist yet. Those
// four properties are what make the ensemble reproducible, and none were enforced
// anywhere: one division by an ATR of zero could poison a score, and a detector
// could quietly rewrite the array it was handed.
//
// Every exported detector is run here over one deterministic synthetic market,
// then over degenerate inputs (no bars, one bar, poisoned bars) where the engine
// rule is "fail soft, never throw".
import { readdirSync } from "node:fs";
import * as structure from "./lib/bias/structure.js";
import * as ranges from "./lib/bias/ranges.js";
import * as retracement from "./lib/bias/retracement.js";
import * as reversals from "./lib/bias/reversals.js";
import * as liquidity from "./lib/bias/liquidity.js";
import * as volume from "./lib/bias/volume.js";
import * as buildup from "./lib/bias/buildup.js";
import * as htfFvg from "./lib/bias/htfFvg.js";
import * as htfLiquidity from "./lib/bias/htfLiquidity.js";
import * as institutional from "./lib/bias/institutional.js";
import * as playbook from "./lib/bias/playbook.js";
import * as zones from "./lib/bias/zones.js";
import * as adaptive from "./lib/bias/adaptive.js";
import * as lenses from "./lib/bias/lenses.js";
import * as conviction from "./lib/bias/conviction.js";
import * as brain from "./lib/bias/brain.js";
import * as context from "./lib/bias/context.js";
import * as data from "./lib/bias/data.js";
import * as engine from "./lib/bias/engine.js";
import * as group from "./lib/bias/group.js";
import * as news from "./lib/bias/news.js";
import * as notify from "./lib/bias/notify.js";
import * as primitive from "./lib/bias/primitive.js";

let failed = 0;
let checks = 0;
function ok(cond, msg) {
  checks++;
  if (!cond) {
    failed++;
    console.log(`FAIL  ${msg}`);
  }
}

// Deterministic market: impulse, then balance, then decline, with wicks and gaps.
function market(n = 240, seed = 0x5eed1234) {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [];
  let px = 2000;
  for (let i = 0; i < n; i++) {
    const regime = i < n / 3 ? 0.32 : i < (2 * n) / 3 ? 0 : -0.22;
    const drift = regime + (rnd() - 0.5) * 1.6;
    const open = px;
    const close = open + drift;
    const wick = 0.25 + rnd() * 1.1;
    out.push({
      time: 1690000000 + i * 3600,
      open: +open.toFixed(3),
      high: +(Math.max(open, close) + wick * rnd()).toFixed(3),
      low: +(Math.min(open, close) - wick * rnd()).toFixed(3),
      close: +close.toFixed(3),
      volume: Math.round(500 + rnd() * 1500),
      closed: true,
    });
    px = close;
  }
  return out;
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const ATR = 1.7;

function walk(value, path, visitNumber, seen = new Set()) {
  if (value == null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") return visitNumber(value, path);
  if (typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((v, i) => walk(v, `${path}[${i}]`, visitNumber, seen));
    return;
  }
  for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`, visitNumber, seen);
}

const INDEX_KEYS = /^(idx|index|i|barIdx|barIndex|createdIdx|brokeAt|tappedIdx|at)$/;
const SCORE_KEYS = /(^|\.)(score|quality|conviction|confidence)$/;

function firstViolation(root, pathFn) {
  let found = null;
  walk(root, "out", (v, p) => {
    if (found === null && pathFn(v, p)) found = `${p}=${v}`;
  });
  return found;
}

function contract(name, fn, argFn, bars) {
  const frozen = clone(bars);
  let a;
  let b;
  try {
    a = fn(...argFn(clone(bars)));
    b = fn(...argFn(clone(bars)));
  } catch (err) {
    ok(false, `${name}: threw on a healthy series — ${err?.message}`);
    return;
  }

  ok(JSON.stringify(bars) === JSON.stringify(frozen), `${name}: does not mutate its input bars`);
  ok(JSON.stringify(a) === JSON.stringify(b), `${name}: deterministic on identical bars`);

  const notFinite = firstViolation(a, (v) => !Number.isFinite(v));
  ok(notFinite === null, `${name}: no NaN/Infinity in output${notFinite ? ` (${notFinite})` : ""}`);

  const wide = firstViolation(a, (v, p) => SCORE_KEYS.test(p) && (v < -100 || v > 100));
  ok(wide === null, `${name}: verdict fields stay within -100..100${wide ? ` (${wide})` : ""}`);

  const forward = firstViolation(a, (v, p) => {
    if (!INDEX_KEYS.test(p.split(".").pop() || "")) return false;
    return Number.isInteger(v) && (v < -1 || v > bars.length);
  });
  ok(forward === null, `${name}: references no bar outside the input${forward ? ` (${forward} of ${bars.length})` : ""}`);

  for (const [label, series] of [
    ["empty", []],
    ["one bar", bars.slice(0, 1)],
    ["poisoned", bars.slice(0, 60).map((x, i) => (i % 7 === 3 ? { ...x, close: NaN, high: NaN } : x))],
  ]) {
    try {
      const r = fn(...argFn(series));
      ok(r !== undefined, `${name}: returns a value on ${label} input`);
      const bad = firstViolation(r, (v) => !Number.isFinite(v));
      ok(bad === null, `${name}: no NaN on ${label} input${bad ? ` (${bad})` : ""}`);
    } catch (err) {
      ok(false, `${name}: threw on ${label} input — ${err?.message}`);
    }
  }
}

const bars = market();
const frames = { M15: market(200, 7), H1: market(160, 11), H4: market(120, 13), D1: market(60, 17) };
const dr = { H4: ranges.computeDealingRange(frames.H4, "H4", ATR) };

const singles = [
  ["structure.analyzeStructure", structure.analyzeStructure, (b) => [b, ATR, { tf: "H4" }]],
  ["structure.isDisplaced", structure.isDisplaced, (b) => [b, Math.max(5, b.length - 2), 1, ATR]],
  ["ranges.computeDealingRange", ranges.computeDealingRange, (b) => [b, "H4", ATR]],
  ["retracement.analyzeRetracementQuality", retracement.analyzeRetracementQuality, (b) => [b, 1, {}]],
  ["reversals.sweepWickCandle", reversals.sweepWickCandle, (b) => [b, ATR, 24]],
  ["reversals.vReversal", reversals.vReversal, (b) => [b, ATR, 10]],
  ["reversals.grindThenDisplacement", reversals.grindThenDisplacement, (b) => [b, ATR]],
  ["reversals.strongLevels", reversals.strongLevels, (b) => [b, ATR, 60]],
  ["liquidity.liquidityMap", liquidity.liquidityMap, (b) => [b, ATR, {}]],
  ["liquidity.equalClusters", liquidity.equalClusters, (b) => [b, ATR]],
  ["liquidity.detectQML", liquidity.detectQML, (b) => [b, ATR, 90]],
  ["volume.volumeProfile", volume.volumeProfile, (b) => [b, ATR]],
  ["volume.profiles", volume.profiles, (b) => [b, ATR]],
  ["volume.volRatio", volume.volRatio, (b) => [b, Math.max(3, b.length - 2), 60]],
  ["volume.relParticipation", volume.relParticipation, (b) => [b]],
  ["volume.sessionVolRatio", volume.sessionVolRatio, (b) => [b, Math.max(3, b.length - 2), 120]],
  ["volume.deltaProxy", volume.deltaProxy, (b) => [b, Math.max(3, b.length - 2)]],
  ["volume.absorptionAt", volume.absorptionAt, (b) => [b, Math.max(3, b.length - 2), ATR]],
  ["volume.volRead", volume.volRead, (b) => [b, Math.max(3, b.length - 2), ATR]],
  ["buildup.detectTrendlineLiquidity", buildup.detectTrendlineLiquidity, (b) => [b, ATR, 120]],
  ["htfFvg.analyze4HFVGs", htfFvg.analyze4HFVGs, (b) => [b, ATR, 80]],
  ["institutional.confirmedFractals", institutional.confirmedFractals, (b) => [b, 5]],
  ["institutional.displacementAt", institutional.displacementAt, (b) => [b, Math.max(5, b.length - 2), 1, {}]],
  ["institutional.detectPDArrays", institutional.detectPDArrays, (b) => [b, {}]],
  ["zones.detectOrderBlocks", zones.detectOrderBlocks, (b) => [b, ATR, 120]],
  ["zones.fvgZones", zones.fvgZones, (b) => [b, ATR, 60]],
];

for (const [name, fn, argFn] of singles) contract(name, fn, argFn, bars);

// Frame-bundle entry points take the whole timeframe map.
function frameContract(name, fn, makeArg) {
  const snapshot = clone(frames);
  let a;
  let b;
  try {
    a = fn(...makeArg(clone(frames)));
    b = fn(...makeArg(clone(frames)));
  } catch (err) {
    ok(false, `${name}: threw on a healthy bundle — ${err?.message}`);
    return;
  }
  ok(JSON.stringify(frames) === JSON.stringify(snapshot), `${name}: does not mutate its frames`);
  ok(JSON.stringify(a) === JSON.stringify(b), `${name}: deterministic on a frame bundle`);
  const bad = firstViolation(a, (v) => !Number.isFinite(v));
  ok(bad === null, `${name}: no NaN in frame-bundle output${bad ? ` (${bad})` : ""}`);
  try {
    const r = fn(...makeArg({}));
    ok(r !== undefined, `${name}: survives an empty bundle`);
  } catch (err) {
    ok(false, `${name}: threw on an empty bundle — ${err?.message}`);
  }
}

frameContract("ranges.analyzeAllDealingRanges", ranges.analyzeAllDealingRanges, (f) => [f, {}, {}]);
frameContract("retracement.analyzeAllRetracements", retracement.analyzeAllRetracements, (f) => [f, {}, dr, 1]);
frameContract("htfLiquidity.analyzeHTFLiquidity", htfLiquidity.analyzeHTFLiquidity, (f) => [f, {}]);

// Scalar-quality micros: the adaptive kernel is the ATR and regime source of truth.
ok(Number.isFinite(adaptive.computeCausalAtr(bars, bars.length - 1)), "adaptive.computeCausalAtr is finite");
ok(adaptive.computeCausalAtr([], 0) >= 0, "computeCausalAtr returns a non-negative fallback on no bars");
ok(adaptive.computeCausalAtr(bars.filter((_, i) => i % 5 === 0), bars.length - 2) >= 0, "computeCausalAtr survives a sparse series");
const regime = adaptive.volRegime(bars, bars.length - 1);
ok(["expanded", "normal", "compressed"].includes(regime.state) || ["expanded", "normal", "compressed"].includes(regime.regime), "volRegime names a known regime");
ok(Number.isFinite(adaptive.efficiencyRatio(bars)), "efficiencyRatio is finite");
ok(adaptive.adaptiveLegs(bars, bars.length - 1).left >= 0, "adaptiveLegs returns non-negative pivot legs");
ok(Number.isFinite(adaptive.signalDecay(12, 6, 240)), "signalDecay is finite");
ok(adaptive.weightedMean([[0.8, 2], [null, 1]]) === 0.8, "weightedMean ignores missing evidence");

// The ensemble itself.
const allLenses = Object.fromEntries(lenses.LENSES.map((l) => [l.id, l]));
const drives = Object.keys(allLenses).map((id) => ({ lens: id, dir: 1, w: 5, label: `${id}+` }));
const voteA = lenses.lensVote(drives, lenses.lensFitness({}));
const voteB = lenses.lensVote(clone(drives), lenses.lensFitness({}));
ok(JSON.stringify(voteA) === JSON.stringify(voteB), "lensVote is deterministic");
ok(Number.isFinite(voteA.final) && voteA.final >= -100 && voteA.final <= 100, "lensVote final stays in -100..100");
const stability = lenses.stability(drives, lenses.lensFitness({}), voteA.final);
ok(stability === null || (stability && Number.isFinite(stability.score ?? stability.stability ?? 0)), "stability returns a finite score or null for a flat verdict");

const vetoes = conviction.convictionGateVetoes({ conviction: 80, brain: { allowedToLong: true } });
ok(Array.isArray(vetoes), "convictionGateVetoes returns a list");
ok(conviction.convictionGateVetoes({}).length > 0, "convictionGateVetoes fails closed on empty input");

// ---- Modules the detector table does not reach ------------------------------
// These are entry points rather than detectors: they take lookups, raw frames or
// whole verdicts. Each one obeys the same rule — fail soft, never throw, never
// leak a NaN — and each of them used to break it.
const nonFinite = (root) => firstViolation(root, (v) => !Number.isFinite(v));
function failsSoft(name, fn, cases) {
  for (const [label, args] of cases) {
    let out;
    try {
      out = fn(...args);
    } catch (e) {
      ok(false, `${name} threw on ${label}: ${e.message}`);
      continue;
    }
    ok(nonFinite(out) === null, `${name} leaked ${nonFinite(out)} on ${label}`);
  }
}

const lookups = market(320);
const lookupsAtr = adaptive.computeCausalAtr(lookups);

ok(JSON.stringify(news.symbolCurrencies("EURUSD", "fx")) === JSON.stringify(["EUR", "USD"]), "news.symbolCurrencies splits an FX pair");
ok(JSON.stringify(news.symbolCurrencies(undefined, "fx")) === "[]", "news.symbolCurrencies returns [] for a missing symbol");
ok(news.newsRisk([{ currency: "USD", at: 1690000000000 + 60000 }], ["USD"], { now: 1690000000000 }).length > 0, "news.newsRisk finds an event inside its window");
failsSoft("news.newsRisk", news.newsRisk, [["no events", [null, ["USD"], {}]], ["no currencies", [[{ currency: "USD", at: 1690000000000 }], null, {}]]]);

ok(Number.isFinite(context.riskBeta("EURUSD", "fx")), "context.riskBeta returns a finite beta");
ok(context.riskBeta(undefined, "fx") === 0, "context.riskBeta defaults to 0 without a symbol");
ok(Array.isArray(context.getSmtPartners("EURUSD")), "context.getSmtPartners returns a list");
failsSoft("context.getSmtPartners", context.getSmtPartners, [["no symbol", [undefined]], ["null symbol", [null]]]);

ok(engine.classifySymbol("EURUSD") === "fx", "engine.classifySymbol classifies an FX pair");
ok(typeof engine.classifySymbol(undefined) === "string", "engine.classifySymbol names a category for a missing symbol");
failsSoft("engine.classifySymbol", engine.classifySymbol, [["null", [null]], ["a number", [12345]]]);

const aggregated = engine.aggregate([
  { symbol: "EURUSD", category: "fx", score: 30 },
  { symbol: "GBPUSD", category: "fx", score: -20 },
]);
ok(aggregated.categories.length === 1 && Number.isFinite(aggregated.categories[0].score), "engine.aggregate groups by category and keeps a finite score");
ok(Array.isArray(aggregated.currencyStrength), "engine.aggregate returns currency strength");
failsSoft("engine.aggregate", engine.aggregate, [["null", [null]], ["a member with no score", [[{ category: "fx" }]]], ["a null member", [[null, { symbol: "EURUSD", score: 10 }]]]]);

const brainOut = brain.evaluateMarketBrain({ symbol: "EURUSD", ranges: {}, htfFvg: {}, htfLiq: {}, score: 12, extras: {} });
ok(Boolean(brainOut) && typeof brainOut.verdict === "string", "brain.evaluateMarketBrain returns a verdict");
ok(Array.isArray(brainOut.cascade) && brainOut.cascade.length === 4, "brain reports its four-gate cascade");
failsSoft("brain.evaluateMarketBrain", brain.evaluateMarketBrain, [["no input", [{}]], ["null input", [null]]]);

ok(nonFinite(lenses.lensFitness({ er: 0.3, atr: 1.2 })) === null, "lenses.lensFitness returns finite fitness per lens");
failsSoft("lenses.lensFitness", lenses.lensFitness, [["null ctx", [null]]]);

ok(Number.isFinite(adaptive.trueRangeAt(lookups, 10)), "adaptive.trueRangeAt returns a finite range");

const level = { name: "PDH", side: 1, price: lookups[40].high, formedAt: 40 };
ok(Boolean(liquidity.classifyLevel(lookups, level, lookupsAtr)?.state), "liquidity.classifyLevel classifies a real level");
ok(liquidity.classifyLevel(lookups, null, lookupsAtr)?.state === "untapped", "liquidity.classifyLevel fails soft without a level");
failsSoft("liquidity.classifyLevel", liquidity.classifyLevel, [
  ["no level", [lookups, null, lookupsAtr]],
  ["no bars", [null, level, lookupsAtr]],
  ["a level with no formedAt", [lookups, { name: "PDH", side: 1, price: 2000 }, lookupsAtr]],
  ["a NaN atr", [lookups, level, NaN]],
]);

ok(Array.isArray(institutional.detectLiquidityRaids(lookups, {})), "institutional.detectLiquidityRaids returns a list");
failsSoft("institutional.detectLiquidityRaids", institutional.detectLiquidityRaids, [
  ["no bars", [null, {}]],
  ["no options", [lookups, null]],
  ["malformed levels", [lookups, { levels: [null, { price: NaN, side: 1 }] }]],
]);

// A sweep that arrives without an `age` is aged from its own index instead of
// vanishing, so a producer that omits the field cannot silence the playbook.
const recentI = lookups.length - 3;
const withAge = playbook.detectSetup([{ name: "PDH", side: 1, sweptAt: recentI, age: 2 }], lookups);
const withoutAge = playbook.detectSetup([{ name: "PDH", side: 1, sweptAt: recentI }], lookups);
ok(JSON.stringify(withAge) === JSON.stringify(withoutAge), "playbook.detectSetup ages a sweep that arrives without `age`");
ok(playbook.detectSetup([{ name: "PDH", side: 1, sweptAt: 2, age: 40 }], lookups) === null, "playbook.detectSetup drops a stale sweep");
failsSoft("playbook.detectSetup", playbook.detectSetup, [["no sweeps", [null, lookups]], ["no bars", [[{ name: "PDH", side: 1, sweptAt: 3 }], null]]]);

// Group confirmation must not fetch when every leg is already in hand.
const pairingLegs = {};
for (const p of ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "EURGBP", "EURJPY", "GBPJPY", "EURCHF", "AUDJPY", "CADJPY", "NZDJPY"]) pairingLegs[p] = { M15: lookups };
const grouped = [{ symbol: "EURUSD", score: -40, setup: { dir: -1 } }];
await group.confirmSetups(grouped, pairingLegs);
ok(grouped[0].setup.group?.frame?.fetchedLegs === 0, "group.confirmSetups uses the shared frames, fetching nothing");
ok(grouped[0].setup.group?.frame?.basis === "engine-bias", "group.confirmSetups records its frame provenance");
await group.confirmSetups(null, pairingLegs);
await group.confirmSetups([{ symbol: "AAPL", setup: { dir: 1 } }], null);
ok(true, "group.confirmSetups fails soft on null results and null frames");

ok((await notify.notifySetups([{ symbol: "EURUSD" }])) === undefined, "notify.notifySetups is a silent no-op");

const rawBars = lookups.slice(0, 30);
rawBars.push({ ...rawBars[4] });
const rawSnapshot = clone(rawBars);
const normalized = data.normalizeClosedBars(rawBars, "M15", { now: 1690000000 * 1000 + 400 * 3600 * 1000, timestampSemantics: "UTC_INSTANT" });
ok(JSON.stringify(rawBars) === JSON.stringify(rawSnapshot), "data.normalizeClosedBars leaves the caller's bars untouched");
ok(normalized.length === rawBars.length - 1, "data.normalizeClosedBars drops a duplicated timestamp");
ok(nonFinite(normalized) === null, "data.normalizeClosedBars emits no NaN");
failsSoft("data.normalizeClosedBars", data.normalizeClosedBars, [["null raw", [null, "M15"]], ["empty raw", [[], "M15"]]]);
ok(/^b[0-9a-f]{8}$/.test(data.framesVersion({ M15: lookups })), "data.framesVersion fingerprints a frame set");

// The chart primitive is a consumer, not a detector: a malformed verdict must
// not throw and must never place a NaN coordinate.
{
  const calls = [];
  const stub = new Proxy({}, {
    get: (t, k) => (k === "measureText" ? (s) => ({ width: String(s).length * 6 }) : k === "canvas" ? { width: 900, height: 500 } : (...args) => { calls.push(args); }),
    set: () => true,
  });
  const target = { useMediaCoordinateSpace: (cb) => cb({ context: stub, mediaSize: { width: 900, height: 500 } }) };
  const prim = new primitive.BiasEnginePrimitive();
  prim.attached({ chart: { timeScale: () => ({ logicalToCoordinate: (i) => 20 + i * 3 }) }, series: { priceToCoordinate: (p) => 500 - (p - 1900) * 2 }, requestUpdate: () => {} });
  for (const verdict of [null, {}, { liquidity: null, htfLiquidity: null, brain: null }]) {
    prim.update(verdict, "M15", lookups, true, 5);
    for (const v of prim.paneViews()) v.renderer().draw(target);
  }
  ok(calls.flat().filter((x) => typeof x === "number").every(Number.isFinite), "primitive.BiasEnginePrimitive draws no NaN coordinate on a malformed verdict");
}

// Registry: every module in lib/bias must expose the entry point the engine calls.
const registry = {
  adaptive: "computeCausalAtr", brain: "evaluateMarketBrain", buildup: "detectTrendlineLiquidity",
  context: "riskBeta", conviction: "resolveBrainConviction", data: "normalizeClosedBars",
  engine: "computeSymbolBias", group: "confirmSetups", htfFvg: "analyze4HFVGs",
  htfLiquidity: "analyzeHTFLiquidity", institutional: "detectPDArrays", lenses: "lensVote",
  liquidity: "liquidityMap", news: "newsRisk", notify: "notifySetups", playbook: "detectSetup",
  primitive: "BiasEnginePrimitive", ranges: "computeDealingRange", retracement: "analyzeRetracementQuality",
  reversals: "vReversal", structure: "analyzeStructure", volume: "volRead", zones: "detectOrderBlocks",
};
const loaded = { adaptive, brain, buildup, context, conviction, data, engine, group, htfFvg, htfLiquidity, institutional, lenses, liquidity, news, notify, playbook, primitive, ranges, retracement, reversals, structure, volume, zones };
for (const [name, fn] of Object.entries(registry)) {
  ok(typeof loaded[name]?.[fn] === "function", `micro registry: ${name}.${fn} is exported and callable`);
}
ok(Object.keys(registry).length === 23, "micro registry names every module in lib/bias except constants");

// The registry must stay honest.
const moduleFiles = readdirSync("./lib/bias").filter((f) => f.endsWith(".js"));
ok(moduleFiles.length === 24, `lib/bias holds 24 modules (found ${moduleFiles.length})`);

console.log(failed ? `\n${failed} of ${checks} checks FAILED` : `\n${checks} checks ALL PASS`);
process.exit(failed ? 1 : 0);
