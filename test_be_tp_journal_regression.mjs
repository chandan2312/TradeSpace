import assert from "node:assert/strict";
import { createAutonomousEngine } from "file:///R:/TradeSpace/lib/autonomous/engine.js";
import { evaluatePropFirmSafeAction, determineTerminalStatus } from "file:///R:/TradeSpace/lib/autonomous/management.js";
import { normalizeJournalRow } from "file:///R:/TradeSpace/lib/journal/store.js";
import { buildAutonomousDrawings } from "file:///R:/TradeSpace/lib/autonomous/tradeDrawing.js";

function makeCol(initial = []) {
  const docs = initial.map((d) => ({ ...d }));
  const match = (doc, q) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (k === "$or") {
        if (!v.some((sub) => match(doc, sub))) return false;
        continue;
      }
      if (k === "$and") {
        if (!v.every((sub) => match(doc, sub))) return false;
        continue;
      }
      if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
        if ("$in" in v && !v.$in.includes(doc[k])) return false;
        if ("$nin" in v && v.$nin.includes(doc[k])) return false;
        if ("$ne" in v && doc[k] === v.$ne) return false;
        if ("$gte" in v && !(new Date(doc[k]) >= new Date(v.$gte))) return false;
        if ("$exists" in v && (doc[k] !== undefined) !== v.$exists) return false;
      } else if (String(doc[k]) !== String(v)) return false;
    }
    return true;
  };
  return {
    docs,
    find(q = {}) {
      const res = docs.filter((d) => match(d, q));
      return {
        sort() { return this; },
        limit() { return this; },
        toArray: async () => res.map((d) => ({ ...d })),
      };
    },
    async findOne(q = {}) {
      const d = docs.find((x) => match(x, q));
      return d ? { ...d } : null;
    },
    async insertOne(d) {
      const id = d._id || "id_" + (docs.length + 1);
      docs.push({ ...d, _id: id });
      return { insertedId: id };
    },
    async updateOne(q, upd) {
      const d = docs.find((x) => match(x, q));
      if (!d) return { matchedCount: 0, modifiedCount: 0 };
      if (upd.$set) Object.assign(d, upd.$set);
      if (upd.$push) {
        for (const [k, v] of Object.entries(upd.$push)) {
          d[k] = d[k] || [];
          d[k].push(v);
        }
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

let nowMs = 1793000000000;
const tradesCol = makeCol();
const logsCol = makeCol();
const controlCol = makeCol();
const sentTelegrams = [];
let brokerPos = [
  { ticket: 1001, identifier: 1001, symbol: "XAUUSD", type: 0, volume: 0.1, price_open: 2600, sl: 2590, tp: 2618, price_current: 2600 },
];
let brokerHistory = [
  { ticket: 9001, order: 1001, position_id: 1001, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(nowMs / 1000) },
];
let closeCalls = 0;

const cfg = {
  enabled: true,
  liveTrading: true,
  executionMode: "auto",
  telegram: true,
  accountFreshnessMs: 60000,
  trailingPollMs: 60000,
  brokerPollMs: 5000,
  riskPerTradePct: 1,
  accountSize: 10000,
  paperSymbolSpecs: {
    XAUUSD: { digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 1, volume_min: 0.01, volume_max: 10, volume_step: 0.01 },
  },
};

const engine = createAutonomousEngine({
  now: () => nowMs,
  autonomousCols: async () => ({ tradesCol, logsCol, controlCol }),
  logEvent: async () => {},
  releaseTradeCapacity: async () => {},
  getConfig: async () => cfg,
  sendTelegram: async (txt) => {
    sentTelegrams.push(txt);
    return true;
  },
  broadcast: () => {},
  getMT5MicroBars: async () => ({
    ok: true,
    bars: [
      { t: Math.floor(nowMs / 1000) - 1800, o: 2600, h: 2605, l: 2599, c: 2604 },
      { t: Math.floor(nowMs / 1000) - 1500, o: 2604, h: 2610, l: 2603, c: 2609 },
      { t: Math.floor(nowMs / 1000) - 1200, o: 2609, h: 2616, l: 2608, c: 2615 },
      { t: Math.floor(nowMs / 1000) - 900, o: 2615, h: 2617, l: 2612, c: 2616 },
      { t: Math.floor(nowMs / 1000) - 600, o: 2616, h: 2622, l: 2614, c: 2621 },
      { t: Math.floor(nowMs / 1000) - 300, o: 2621, h: 2623, l: 2619, c: 2622 },
    ],
  }),
  getMT5Symbol: async () => ({ ok: true, info: cfg.paperSymbolSpecs.XAUUSD }),
  getMT5State: async () => ({
    ok: true,
    positions: brokerPos,
    orders: [],
    history: brokerHistory,
    order_history: [],
    requests: [],
    account: { login: 12345, equity: 10000, balance: 10000 },
    dayStartEquity: 10000,
    dailyPnl: 0,
    brokerDayStart: Math.floor(nowMs / 1000) - 3600,
    at: nowMs / 1000,
  }),
  modifyMT5Order: async ({ ticket, sl, tp }) => {
    if (brokerPos[0]) {
      brokerPos[0].sl = sl;
      if (tp) brokerPos[0].tp = tp;
    }
    return { ok: true, sl };
  },
  closeMT5Position: async ({ ticket, volume }) => {
    closeCalls++;
    return { ok: true, dealTicket: 9002, ticket: 9002 };
  },
});

// 1. Live trade lifecycle: 1.8R prop trade -> +1.5R BE -> slight BE pullback tick does NOT close prematurely in software -> +1.5R native TP hit does NOT notify as BE EXIT!
await tradesCol.insertOne({
  _id: "trade_m5_day",
  symbol: "XAUUSD",
  canonicalSymbol: "XAUUSD",
  tf: "M5",
  horizon: "day",
  horizonCode: 2,
  dir: 1,
  dirLabel: "BUY",
  status: "active",
  isLive: true,
  executionMode: "auto",
  brokerAccountLogin: 12345,
  ticket: 1001,
  orderTicket: 1001,
  positionId: 1001,
  entryPrice: 2600,
  filledPrice: 2600,
  filledAt: new Date(nowMs),
  slPrice: 2590,
  initialSlPrice: 2590,
  initialRiskDistance: 10,
  initialRiskUsd: 100,
  tpPrice: 2618,
  targetRR: 1.8,
  targets: [{ id: "tp1", price: 2618, fraction: 1 }],
  initialVolume: 0.1,
  remainingVolume: 0.1,
  remainingFraction: 1,
  managementLogic: "prop_firm_safe",
  isPropFirm: true,
  magicNumber: 23221200,
  brokerComment: "TS:XAU:M5:M1:MG2:T00",
  symbolSpec: cfg.paperSymbolSpecs.XAUUSD,
  createdAt: new Date(nowMs),
  updatedAt: new Date(nowMs),
});

await engine.refreshBrokerState();
nowMs += 10000;
await engine.autonomousOnTicks({ XAUUSD: { bid: 2615.5, ask: 2615.8 } });
assert.equal(tradesCol.docs[0].status, "managing");
assert.equal(tradesCol.docs[0].isBreakeven, true);
assert.ok(tradesCol.docs[0].breakevenPrice > 2600);
assert.ok(tradesCol.docs[0].confirmedSlPrice > 2600);

// Transient tick dipping to BE while native MT5 broker position SL holds -> must NOT prematurely market-close
nowMs += 5000;
await engine.autonomousOnTicks({ XAUUSD: { bid: tradesCol.docs[0].slPrice, ask: tradesCol.docs[0].slPrice + 0.3 } });
assert.equal(closeCalls, 0, "Live trade with native broker SL must not software-exit on transient tick");

// Even at 2.2R on a 2.5R/3.0R prop bracket, M5 fractal trailing must NOT engage and stop out before TP
tradesCol.docs[0].tpPrice = 2625;
tradesCol.docs[0].targetRR = 2.5;
nowMs += 5000;
await engine.autonomousOnTicks({ XAUUSD: { bid: 2622, ask: 2622.3 } });
assert.equal(tradesCol.docs[0].isTrailing, undefined, "Prop bracket should not engage premature M5 fractal trailing before TP");

// Chart drawing remains live and active after BE
const bars = [
  { time: Math.floor(nowMs / 1000) - 600, open: 2600, high: 2616, low: 2599.5, close: 2615 },
  { time: Math.floor(nowMs / 1000) - 300, open: 2615, high: 2623, low: 2614, close: 2622 },
];
const drawings = buildAutonomousDrawings(tradesCol.docs[0], bars, 300);
assert.ok(drawings?.posDrawing, "Chart posDrawing must stay tracked after BE");
assert.equal(drawings.posDrawing.style.isLive, true, "Chart posDrawing must stay isLive after BE");

// Test evaluatePropFirmSafeAction: better fill slippage must NOT exit prematurely before tpPrice
const betterFillTrade = {
  dir: 1,
  entryPrice: 2600,
  filledPrice: 2598,
  initialSlPrice: 2590,
  initialRiskDistance: 8,
  slPrice: 2590,
  tpPrice: 2620,
  targetRR: 2.0,
  isBreakeven: true,
};
// At 2614 => r = (2614 - 2598) / 8 = 2.0R, BUT tpPrice is 2620! Must NOT exit before 2620!
const prematureAction = evaluatePropFirmSafeAction(betterFillTrade, 2614, 2.0, { digits: 2 });
assert.equal(prematureAction, null, "Must NOT exit prematurely on r >= targetRR before tpPrice is reached");
const actualTpAction = evaluatePropFirmSafeAction(betterFillTrade, 2620, 2.75, { digits: 2 });
assert.equal(actualTpAction?.action, "exit_full_tp", "Must exit_full_tp once tpPrice is reached");

// Simulate broker TP hit natively at 2615 (1.5R) or 2625 while isBreakeven=true
tradesCol.docs[0].tpPrice = 2615;
tradesCol.docs[0].targetRR = 1.5;
brokerPos = [];
brokerHistory.push({
  ticket: 9003,
  order: 1002,
  position_id: 1001,
  entry: 1,
  reason: 5,
  symbol: "XAUUSD",
  type: "SELL",
  volume: 0.1,
  price: 2615.0,
  profit: 150,
  swap: 0,
  commission: 0,
  time: Math.floor((nowMs + 20000) / 1000),
});
nowMs += 20000;
await engine.pollBroker();
assert.equal(tradesCol.docs[0].status, "closed_tp", "1.5R TP hit after BE must classify as closed_tp, not closed_be");
assert.ok(sentTelegrams.some((m) => m.includes("TP HIT")), `Expected TP HIT Telegram, got: ${JSON.stringify(sentTelegrams)}`);
assert.ok(!sentTelegrams.some((m) => m.includes("BE EXIT")), `Must NOT send BE EXIT when TP hit: ${JSON.stringify(sentTelegrams)}`);

// Also check native TP hit WITHOUT deal.reason (old bridge without restart) at 1.48R due to slippage when TP was 1.5R
const termWithoutDealReason = determineTerminalStatus(
  { dir: 1, filledPrice: 2600, initialSlPrice: 2590, initialRiskDistance: 10, tpPrice: 2615, targetRR: 1.5, isBreakeven: true, breakevenPrice: 2600.05 },
  1.48,
  "Broker close confirmed by exit deals",
  { exitPrice: 2614.8 }
);
assert.equal(termWithoutDealReason, "closed_tp", "Native TP close with 1.48R after BE must classify as closed_tp even without deal.reason");

// Check genuine BE stop exit still classifies as closed_be
const genuineBe = determineTerminalStatus(
  { dir: 1, filledPrice: 2600, initialSlPrice: 2590, initialRiskDistance: 10, tpPrice: 2620, targetRR: 2.0, isBreakeven: true, breakevenPrice: 2600.05 },
  0.01,
  "Broker close confirmed by exit deals",
  { exitPrice: 2600.05, dealReason: 4 }
);
assert.equal(genuineBe, "closed_be");

// Check M5 Day trade is logged in Journal
const jRow = normalizeJournalRow(tradesCol.docs[0]);
assert.ok(jRow, "Day-horizon M5 trade must be logged in Journal (not excluded as Scalp)");
assert.equal(jRow.outcome, "WIN");

// Check true Scalp trade is STILL excluded from Journal
const scalpRow = normalizeJournalRow({ ...tradesCol.docs[0], horizon: "scalp", horizonCode: 3, scenario: { id: "scalp", horizonCode: 3 }, magicNumber: 23231200, brokerComment: "TS:XAU:5M:M1:SCP:T00" });
assert.equal(scalpRow, null, "True Scalp-horizon trade must remain excluded");

console.log("✅ ALL REGRESSION ASSERTIONS PASSED:", {
  status: tradesCol.docs[0].status,
  telegrams: sentTelegrams,
  journalOutcome: jRow.outcome,
  journalActualR: jRow.actualR,
});
process.exit(0);
