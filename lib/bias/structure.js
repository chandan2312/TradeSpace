import { findPivots, avgRange } from "../patterns/core.js";
import { computeDealingRange, analyzeAllDealingRanges } from "./ranges.js";
import { displacementAt } from "./institutional.js";
import { volRegime, efficiencyRatio, adaptiveLegs, clamp, sanitizeBars } from "./adaptive.js";

export { computeDealingRange, analyzeAllDealingRanges, displacementAt };

// Market structure per timeframe: swing sequence (HH/HL vs LH/LL), and the
// event stream of structure breaks — BOS (continuation) vs MSS/CHoCH (shift).
// An MSS only matters if it happened WITH displacement; a limp poke through a
// swing is noise, a strong body through it is intent.
//
// Adaptive behaviour:
//   · pivot width comes from the live volatility regime — a compressed tape
//     gets 2/2 legs so structure is seen while it is still actionable;
//   · a break with no established trend is typed against the PRIOR swing
//     arrangement, not against "no trend" (a first reversal is an MSS, not a
//     continuation BOS);
//   · every event carries a graded `quality` (displacement, close location,
//     volume evidence) instead of only the binary `displaced` flag.
export function analyzeStructure(bars = [], avg = null, { left = null, right = null, tf = "H4" } = {}) {
  bars = sanitizeBars(bars);
  bars = bars || [];
  const n = bars.length;
  const a = avg || avgRange(bars);
  const empty = {
    dir: 0,
    seq: "n/a",
    strength: 0,
    lastEvent: null,
    lastDisplacedEvent: null,
    events: [],
    ranging: true,
    range: null,
    regime: volRegime(bars, a),
    er: 0,
    quality: 0,
    trendAge: null,
    legs: null,
  };
  if (n < 10) return empty;

  const regime = volRegime(bars, a);
  const legs = adaptiveLegs(regime, tf);
  const lw = left ?? legs.left;
  const rw = right ?? legs.right;
  empty.legs = { left: lw, right: rw };

  const { highs, lows } = findPivots(bars, lw, rw);
  if (highs.length < 2 || lows.length < 2) return empty;

  // ---- event stream: walk bars, break of the last confirmed swing = event
  let dir = 0;
  let lastH = null;
  let lastL = null;
  let hIdx = 0;
  let lIdx = 0;
  const seenH = [];
  const seenL = [];
  const events = [];

  // Bias of the swing arrangement known at this point in the walk. With no
  // established trend this is what decides BOS vs MSS for the next break.
  const swingBias = () => {
    if (seenH.length < 2 || seenL.length < 2) return 0;
    const [h1, h2] = seenH.slice(-2);
    const [l1, l2] = seenL.slice(-2);
    const hh = h2.price > h1.price;
    const hl = l2.price > l1.price;
    if (hh && hl) return 1;
    if (!hh && !hl) return -1;
    return 0;
  };

  // Fallback when the swing arrangement is genuinely mixed (LH+HL / HH+LL):
  // the direction of the leg that led INTO the break. If the most recent
  // extreme before this bar was a high, the last leg was up — so a break
  // downward is a shift, not a continuation. This is the classic CHoCH read:
  // take out the high, then break the swing that formed before it.
  const legBias = (endIdx) => {
    const from = Math.max(0, endIdx - 20);
    let hi = -Infinity;
    let hiI = -1;
    let lo = Infinity;
    let loI = -1;
    for (let k = from; k < endIdx; k++) {
      if (bars[k].high >= hi) { hi = bars[k].high; hiI = k; }
      if (bars[k].low <= lo) { lo = bars[k].low; loI = k; }
    }
    if (hiI < 0 || loI < 0) return 0;
    return hiI > loI ? 1 : -1;
  };

  const push = (breakDir, i, pivot, side) => {
    const disp = displacementAt(bars, i, breakDir, { avg: a, minAtrRatio: 1.0 * regime.scale });
    const priorDir = dir !== 0 ? dir : swingBias() || legBias(i);
    const quality = eventQuality(disp);
    events.push({
      id: `${tf}:BREAK:${pivot.time}:${bars[i].time}`,
      type: priorDir !== 0 && priorDir !== breakDir ? "MSS" : "BOS",
      dir: breakDir,
      i,
      time: bars[i].time,
      confirmationTime: bars[i].time,
      level: pivot.price,
      pivotId: `P:${side}:${pivot.time}`,
      pivotConfirmedAt: pivot.i + rw,
      displaced: disp.valid,
      displacement: disp,
      quality,
      displacementScore: clamp((disp.atrRatio - 0.8) / 1.2, 0, 1),
      age: n - 1 - i,
    });
    dir = breakDir;
  };

  for (let i = 0; i < n; i++) {
    while (hIdx < highs.length && highs[hIdx].i + rw <= i) {
      lastH = highs[hIdx];
      seenH.push(lastH);
      hIdx++;
    }
    while (lIdx < lows.length && lows[lIdx].i + rw <= i) {
      lastL = lows[lIdx];
      seenL.push(lastL);
      lIdx++;
    }
    const c = bars[i].close;

    if (lastH && c > lastH.price) {
      push(1, i, lastH, "H");
      lastH = null;
    } else if (lastL && c < lastL.price) {
      push(-1, i, lastL, "L");
      lastL = null;
    }
  }

  // ---- swing sequence label from the last two highs + lows
  const [h1, h2] = highs.slice(-2);
  const [l1, l2] = lows.slice(-2);
  const hh = h2.price > h1.price;
  const hl = l2.price > l1.price;
  let seqDir = 0;
  let seq = "mixed";
  if (hh && hl) { seqDir = 1; seq = "HH+HL"; }
  else if (!hh && !hl) { seqDir = -1; seq = "LH+LL"; }

  const last = events[events.length - 1] || null;
  const lastDisplaced = events.filter((e) => e.displaced).at(-1) || null;
  const lastMss = events.filter((e) => e.type === "MSS").at(-1) || null;

  // strength: do the recent events agree with the sequence, weighted by how
  // much displacement actually stood behind them?
  const recent = events.slice(-4);
  const agree = recent.length
    ? recent.filter((e) => e.dir === (seqDir || dir)).length / recent.length
    : 0;
  const qAvg = recent.length ? recent.reduce((s, e) => s + e.quality, 0) / recent.length : 0;
  const baseStrength = Math.max(agree, seqDir !== 0 ? 0.5 : 0.25);
  const strength = clamp(baseStrength * (0.8 + 0.2 * qAvg), 0, 1);

  const flips = recent.filter((e, i) => i > 0 && e.dir !== recent[i - 1].dir).length;
  const er = efficiencyRatio(bars, 20);
  // A "range" is a conflicted swing sequence, or a tape that has no directional
  // sequence AND is not converting movement into progress. Low efficiency on its
  // own is not chop: a clean pullback-and-continue leg scores low there too, and
  // flagging it would damper setups that are still valid.
  const ranging = (seq === "mixed" && flips >= 2) || (seqDir === 0 && er < 0.18);

  return {
    dir: seqDir || dir,
    seq,
    strength,
    lastEvent: last,
    lastDisplacedEvent: lastDisplaced,
    events,
    ranging,
    range: computeDealingRange(bars, tf, a),
    fractals: { highs, lows },
    regime,
    er,
    quality: Math.round(qAvg * 100) / 100,
    trendAge: lastMss ? lastMss.age : null,
    legs: { left: lw, right: rw },
  };
}

// Graded displacement conviction: a binary flag loses the difference between a
// candle that barely cleared the gate and one that tore through the level.
function eventQuality(disp) {
  if (!disp) return 0;
  const mass = disp.valid ? 1 : clamp((disp.bodyRatio - 0.30) / 0.20, 0, 1);
  const stretch = clamp((disp.atrRatio - 0.8) / 1.2, 0, 1);
  const closeLoc = clamp(disp.closeLocationRatio, 0, 1);
  const vol = disp.volumeRatio == null ? 0.5 : clamp(disp.volumeRatio / 1.6, 0, 1);
  return Math.round(clamp(0.4 * mass + 0.25 * stretch + 0.2 * closeLoc + 0.15 * vol, 0, 1) * 100) / 100;
}

export function isDisplaced(bars, i, dir, avg) {
  return displacementAt(bars, i, dir, avg).valid;
}
