import assert from "node:assert/strict";
import { createAutonomousEngine } from "file:///R:/TradeSpace/lib/autonomous/engine.js";
import { normalizeJournalRow } from "file:///R:/TradeSpace/lib/journal/store.js";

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

function baseCfg(overrides = {}) {
  return {
    enabled: true,
    liveTrading: true,
    executionMode: "auto",
    telegram: true,
    timestampSemantics: "UTC_INSTANT",
    accountFreshnessMs: 60000,
    trailingPollMs: 60000,
    brokerPollMs: 5000,
    riskPerTradePct: 1,
    accountSize: 10000,
    paperSymbolSpecs: {
      XAUUSD: { digits: 2, point: 0.01, trade_tick_size: 0.01, trade_tick_value: 1, volume_min: 0.01, volume_max: 10, volume_step: 0.01 },
    },
    ...overrides,
  };
}

function makeBrokerState({ positions = [], orders = [], history = [], historyComplete = true, nowMs, days = 7 }) {
  return {
    ok: true,
    positions,
    orders,
    history,
    historyComplete,
    _days: days,
    order_history: [],
    requests: [],
    account: { login: 12345, equity: 10000, balance: 10000 },
    dayStartEquity: 10000,
    dailyPnl: 0,
    brokerDayStart: Math.floor(nowMs / 1000) - 3600,
    at: Math.floor(nowMs / 1000),
  };
}

console.log("===============================================================================");
console.log("TEST SUITE: Server Crash & Restart Trade Recovery");
console.log("===============================================================================");

// 1. Live trade hits 1.5R TP during crash while cfg.enabled === false -> recovered with exact timestamps & TP HIT Telegram
{
  const openMs = 1793000000000;
  const exitMs = openMs + 3600_000;
  const restartMs = openMs + 7200_000;
  const tradesCol = makeCol([{
    _id: "t_live_tp",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    horizon: "day",
    dir: 1,
    status: "active",
    isLive: true,
    isBreakeven: true,
    brokerAccountLogin: 12345,
    ticket: 2001,
    orderTicket: 2001,
    positionId: 2001,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2600.05,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2615,
    targetRR: 1.5,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    managementLogic: "prop_firm_safe",
    isPropFirm: true,
    magicNumber: 23221200,
    brokerComment: "TS:XAU:M15:M1:MG2:T00",
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const telegrams = [];
  let journalSyncedDays = null;
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg({ enabled: false }),
    sendTelegram: async (t) => { telegrams.push(t); return true; },
    broadcast: () => {},
    syncMT5HistoryToJournal: async ({ days }) => { journalSyncedDays = days; return { ok: true, synced: 1 }; },
    getMT5State: async ({ days }) => makeBrokerState({
      nowMs: restartMs,
      days,
      history: [
        { ticket: 3001, order: 2001, position_id: 2001, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(openMs / 1000) },
        { ticket: 3002, order: 2002, position_id: 2001, entry: 1, reason: 5, symbol: "XAUUSD", type: "SELL", volume: 0.1, price: 2615, profit: 150, time: Math.floor(exitMs / 1000) },
      ],
    }),
  });
  const res = await engine.recoverOpenTrades({ force: true });
  assert.equal(res.ok, true);
  assert.equal(tradesCol.docs[0].status, "closed_tp");
  assert.equal(tradesCol.docs[0].closedAt.getTime(), exitMs, "closedAt must use real broker deal timestamp");
  assert.equal(tradesCol.docs[0].realizedR, 1.5);
  assert.equal(journalSyncedDays, 7);
  assert.ok(telegrams.some((m) => m.includes("TP HIT") && m.includes("Recovered")), `Expected recovered TP HIT alert, got ${JSON.stringify(telegrams)}`);
  assert.equal(normalizeJournalRow(tradesCol.docs[0])?.outcome, "WIN");
  console.log("✅ PASS: Scenario 1 — Live TP hit recovered even with cfg.enabled=false & exact exit timestamp");
}

// 2. Live trade STILL OPEN after crash, SL had already moved to BE on MT5 before crash -> restores BE state
{
  const openMs = 1793000000000;
  const restartMs = openMs + 1800_000;
  const tradesCol = makeCol([{
    _id: "t_live_open_be",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: true,
    isBreakeven: false,
    brokerAccountLogin: 12345,
    ticket: 2010,
    orderTicket: 2010,
    positionId: 2010,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2625,
    targetRR: 2.5,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    managementLogic: "prop_firm_safe",
    isPropFirm: true,
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async () => true,
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: true }),
    getMT5State: async ({ days }) => makeBrokerState({
      nowMs: restartMs,
      days,
      positions: [{ ticket: 2010, identifier: 2010, symbol: "XAUUSD", type: 0, volume: 0.1, price_open: 2600, sl: 2600.05, tp: 2625 }],
      history: [{ ticket: 3010, order: 2010, position_id: 2010, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(openMs / 1000) }],
    }),
  });
  await engine.recoverOpenTrades({ force: true });
  assert.equal(tradesCol.docs[0].status, "managing");
  assert.equal(tradesCol.docs[0].isBreakeven, true);
  assert.equal(tradesCol.docs[0].breakevenPrice, 2600.05);
  assert.equal(tradesCol.docs[0].confirmedSlPrice, 2600.05);
  console.log("✅ PASS: Scenario 2 — Open position broker BE SL state restored on restart");
}

// 3. Pending limit filled AND hit SL during downtime -> single recovery pass confirms fill (no noisy fill alert) and closes as closed_sl
{
  const createdMs = 1793000000000;
  const fillMs = createdMs + 600_000;
  const exitMs = createdMs + 1800_000;
  const restartMs = createdMs + 3600_000;
  const tradesCol = makeCol([{
    _id: "t_pending_fill_sl",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "pending",
    isLive: true,
    brokerAccountLogin: 12345,
    orderTicket: 2020,
    entryPrice: 2600,
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    lotSize: 0.1,
    managementLogic: "prop_firm_safe",
    isPropFirm: true,
    magicNumber: 23221200,
    brokerComment: "TS:XAU:M15:M1:MG2:T00",
    createdAt: new Date(createdMs),
    updatedAt: new Date(createdMs),
  }]);
  const telegrams = [];
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async (t) => { telegrams.push(t); return true; },
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: true }),
    getMT5State: async ({ days }) => makeBrokerState({
      nowMs: restartMs,
      days,
      history: [
        { ticket: 3020, order: 2020, position_id: 2020, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(fillMs / 1000) },
        { ticket: 3021, order: 2021, position_id: 2020, entry: 1, reason: 4, symbol: "XAUUSD", type: "SELL", volume: 0.1, price: 2590, profit: -100, time: Math.floor(exitMs / 1000) },
      ],
    }),
  });
  await engine.recoverOpenTrades({ force: true });
  assert.equal(tradesCol.docs[0].status, "closed_sl");
  assert.equal(tradesCol.docs[0].filledAt.getTime(), fillMs);
  assert.equal(tradesCol.docs[0].closedAt.getTime(), exitMs);
  assert.equal(tradesCol.docs[0].realizedR, -1);
  assert.ok(!telegrams.some((m) => m.includes("BUY @ 2600")), "Must suppress stale fill alert when already closed");
  assert.ok(telegrams.some((m) => m.includes("SL HIT") && m.includes("Recovered")));
  console.log("✅ PASS: Scenario 3 — Pending fill+SL during downtime recovered with exact timestamps & suppressed fill alert");
}

// 4. Stopped at BE (+0.08R, dealReason=4) during downtime even before isBreakeven flag persisted -> closed_be
{
  const openMs = 1793000000000;
  const exitMs = openMs + 1800_000;
  const restartMs = openMs + 5000_000;
  const tradesCol = makeCol([{
    _id: "t_unflagged_be",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: true,
    isBreakeven: false,
    brokerAccountLogin: 12345,
    ticket: 2030,
    positionId: 2030,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async () => true,
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: true }),
    getMT5State: async ({ days }) => makeBrokerState({
      nowMs: restartMs,
      days,
      history: [
        { ticket: 3030, order: 2030, position_id: 2030, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(openMs / 1000) },
        { ticket: 3031, order: 2031, position_id: 2030, entry: 1, reason: 4, symbol: "XAUUSD", type: "SELL", volume: 0.1, price: 2600.8, profit: 8, time: Math.floor(exitMs / 1000) },
      ],
    }),
  });
  await engine.recoverOpenTrades({ force: true });
  assert.equal(tradesCol.docs[0].status, "closed_be");
  console.log("✅ PASS: Scenario 4 — Unflagged BE stop hit (+0.08R, DEAL_REASON_SL) recovered as closed_be");
}

// 5. Crash lasting > 7 days (12 days) dynamically widens lookbackDays beyond 7
{
  const openMs = 1793000000000;
  const exitMs = openMs + 2 * 86_400_000;
  const restartMs = openMs + 12 * 86_400_000;
  let capturedDays = null;
  const tradesCol = makeCol([{
    _id: "t_old_crash",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: true,
    brokerAccountLogin: 12345,
    ticket: 2040,
    positionId: 2040,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    // Intentionally undefined remainingVolume to also verify Scenario 8 fallback ledger!
    remainingVolume: undefined,
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async () => true,
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: true }),
    getMT5State: async ({ days }) => {
      capturedDays = days;
      return makeBrokerState({
        nowMs: restartMs,
        days,
        history: days >= 12 ? [
          { ticket: 3040, order: 2040, position_id: 2040, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(openMs / 1000) },
          { ticket: 3041, order: 2041, position_id: 2040, entry: 1, reason: 5, symbol: "XAUUSD", type: "SELL", volume: 0.1, price: 2620, profit: 200, time: Math.floor(exitMs / 1000) },
        ] : [],
      });
    },
  });
  await engine.recoverOpenTrades({ force: true });
  assert.ok(capturedDays >= 14, `Expected lookbackDays >= 14, got ${capturedDays}`);
  assert.equal(tradesCol.docs[0].status, "closed_tp");
  assert.equal(tradesCol.docs[0].remainingVolume, 0);
  assert.equal(tradesCol.docs[0].realizedR, 2);
  console.log("✅ PASS: Scenario 5 & 8 — 12-day outage widens lookbackDays & undefined remainingVolume recovers cleanly");
}

// 6. Degraded historyComplete:false snapshot NEVER triggers absentPositionPollCount close
{
  const openMs = 1793000000000;
  const restartMs = openMs + 1800_000;
  const tradesCol = makeCol([{
    _id: "t_hist_down",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: true,
    brokerAccountLogin: 12345,
    ticket: 2050,
    positionId: 2050,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async () => true,
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: false }),
    getMT5State: async ({ days }) => makeBrokerState({ nowMs: restartMs, days, historyComplete: false, positions: [], history: [] }),
  });
  for (let i = 0; i < 12; i++) {
    await engine.pollBroker({ force: true });
  }
  assert.equal(tradesCol.docs[0].status, "active", "Must never close trade when historyComplete === false");
  console.log("✅ PASS: Scenario 6 — Degraded history outage never falsely closes open trade");
}

// 7. Absent across 10 polls with historyComplete:true triggers symbol-scoped getMT5History recovery
{
  const openMs = 1793000000000;
  const exitMs = openMs + 1200_000;
  const restartMs = openMs + 2400_000;
  const tradesCol = makeCol([{
    _id: "t_hist_fallback",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: true,
    brokerAccountLogin: 12345,
    ticket: 2060,
    positionId: 2060,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  let histCalls = 0;
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg(),
    sendTelegram: async () => true,
    broadcast: () => {},
    syncMT5HistoryToJournal: async () => ({ ok: true }),
    getMT5State: async ({ days }) => makeBrokerState({ nowMs: restartMs, days, historyComplete: true, positions: [], history: [] }),
    getMT5History: async () => {
      histCalls++;
      return {
        ok: true,
        history: [
          { ticket: 3060, order: 2060, position_id: 2060, entry: 0, symbol: "XAUUSD", type: "BUY", volume: 0.1, price: 2600, time: Math.floor(openMs / 1000) },
          { ticket: 3061, order: 2061, position_id: 2060, entry: 1, reason: 5, symbol: "XAUUSD", type: "SELL", volume: 0.1, price: 2620, profit: 200, time: Math.floor(exitMs / 1000) },
        ],
      };
    },
  });
  for (let i = 0; i < 10; i++) {
    await engine.pollBroker({ force: true });
  }
  assert.equal(histCalls, 1);
  assert.equal(tradesCol.docs[0].status, "closed_tp");
  assert.equal(tradesCol.docs[0].realizedR, 2);
  console.log("✅ PASS: Scenario 7 — Absent-poll symbol-scoped /history fallback recovers real TP deal");
}

// 9. Paper trade active during crash: bar replay advances 1.5R BE then hits BE pullback during downtime -> closed_be
{
  const openMs = 1793000000000;
  const openSec = Math.floor(openMs / 1000);
  const restartMs = openMs + 3600_000;
  const tradesCol = makeCol([{
    _id: "t_paper_be",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: false,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2625,
    targetRR: 2.5,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    symbolSpec: { digits: 2, point: 0.01 },
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg({ liveTrading: false }),
    sendTelegram: async () => true,
    broadcast: () => {},
    getMT5MicroBars: async () => ({
      ok: true,
      bars: [
        { t: openSec + 300, o: 2600, h: 2611, l: 2598, c: 2610 },   // +1.0R -> half-risk
        { t: openSec + 600, o: 2610, h: 2616, l: 2608, c: 2615 },   // +1.5R -> BE
        { t: openSec + 900, o: 2615, h: 2616, l: 2599.5, c: 2601 }, // pulls back through BE -> closed_be
      ],
    }),
  });
  await engine.recoverOpenTrades({ force: true });
  assert.equal(tradesCol.docs[0].status, "closed_be");
  assert.equal(tradesCol.docs[0].isBreakeven, true);
  assert.equal(tradesCol.docs[0].closedAt.getTime(), (openSec + 900) * 1000);
  console.log("✅ PASS: Scenario 9 — Paper trade replays downtime M5 candles (1.0R -> 1.5R BE -> BE exit)");
}

// 10. Paper trade active during crash hits TP cleanly -> closed_tp
{
  const openMs = 1793000000000;
  const openSec = Math.floor(openMs / 1000);
  const restartMs = openMs + 3600_000;
  const tradesCol = makeCol([{
    _id: "t_paper_tp",
    symbol: "XAUUSD",
    canonicalSymbol: "XAUUSD",
    tf: "M15",
    dir: 1,
    status: "active",
    isLive: false,
    entryPrice: 2600,
    filledPrice: 2600,
    filledAt: new Date(openMs),
    slPrice: 2590,
    initialSlPrice: 2590,
    initialRiskDistance: 10,
    initialRiskUsd: 100,
    tpPrice: 2620,
    targetRR: 2.0,
    initialVolume: 0.1,
    remainingVolume: 0.1,
    remainingFraction: 1,
    symbolSpec: { digits: 2, point: 0.01 },
    createdAt: new Date(openMs),
    updatedAt: new Date(openMs),
  }]);
  const engine = createAutonomousEngine({
    now: () => restartMs,
    autonomousCols: async () => ({ tradesCol, logsCol: makeCol(), controlCol: makeCol() }),
    logEvent: async () => {},
    releaseTradeCapacity: async () => {},
    getConfig: async () => baseCfg({ liveTrading: false }),
    sendTelegram: async () => true,
    broadcast: () => {},
    getMT5MicroBars: async () => ({
      ok: true,
      bars: [
        { t: openSec + 300, o: 2600, h: 2612, l: 2599, c: 2611 },
        { t: openSec + 600, o: 2611, h: 2621, l: 2610, c: 2620 },
      ],
    }),
  });
  await engine.recoverOpenTrades({ force: true });
  assert.equal(tradesCol.docs[0].status, "closed_tp");
  assert.equal(tradesCol.docs[0].realizedR, 2);
  console.log("✅ PASS: Scenario 10 — Paper trade downtime TP hit recovered cleanly");
}

console.log("\n🎯 ALL SERVER CRASH & RESTART RECOVERY TESTS PASSED!");
process.exit(0);
