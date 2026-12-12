// Adaptive Control Kernel
//
// Every micro in the bias engine compares price action against ATR-relative
// thresholds (a "1.15× ATR wick", a "0.2× ATR gap", a "0.15× ATR coincidence").
// Those constants are only correct in one volatility regime: in a compressed
// tape they are too loose to see anything, and in an expansion they fire on
// noise. This module measures how the market is behaving RIGHT NOW and gives
// every micro one shared, bounded vocabulary to scale its thresholds with.
//
// Everything here is causal (only closed bars up to the caller's index) and
// deterministic, so the same frame always yields the same regime.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = (v) => Math.round(v * 1000) / 1000;

export { clamp };

/**
 * Repairs a bar series in place-index-preserving fashion: any non-finite OHLC or
 * volume is replaced by the previous close (or the bar's own finite fields).
 * Indices must stay stable because detectors accept a caller-supplied index and
 * because their evidence is keyed by bar time, so dropping dirty bars is not an
 * option. One corrupt tick from the feed would otherwise turn an ATR into NaN and
 * carry that NaN into a lens weight, a score and finally a gate decision.
 */
export function sanitizeBars(bars) {
  if (!Array.isArray(bars) || !bars.length) return Array.isArray(bars) ? bars : [];
  let prev = null;
  let repaired = 0;
  const out = bars.map((b) => {
    if (!b || typeof b !== "object") return b;
    const fin = (v) => Number.isFinite(v);
    if (fin(b.open) && fin(b.high) && fin(b.low) && fin(b.close)) {
      prev = b.close;
      return b;
    }
    const close = fin(b.close) ? b.close : fin(b.open) ? b.open : (prev ?? 0);
    const open = fin(b.open) ? b.open : close;
    const high = fin(b.high) ? b.high : Math.max(open, close, prev ?? close);
    const low = fin(b.low) ? b.low : Math.min(open, close, prev ?? close);
    const volume = fin(b.volume) ? b.volume : (fin(b.v) ? b.v : 0);
    repaired++;
    prev = close;
    return { ...b, open, high: Math.max(high, low), low: Math.min(high, low), close, volume };
  });
  out.repaired = repaired;
  return out;
}

export function trueRangeAt(bars, i) {
  if (!bars || i < 0 || i >= bars.length) return 0;
  const b = bars[i];
  const prevClose = i > 0 ? (bars[i - 1]?.close ?? b.open) : b.open;
  return Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose));
}

// Single implementation of the rolling ATR that was copied verbatim into
// ranges.js, retracement.js, reversals.js and zones.js.
export function computeCausalAtr(bars, count = 14) {
  if (!bars || bars.length < 2) return 1.0;
  const n = Math.min(bars.length - 1, count);
  let trSum = 0;
  for (let k = Math.max(1, bars.length - n); k < bars.length; k++) {
    trSum += trueRangeAt(bars, k);
  }
  return n > 0 ? trSum / n : 1.0;
}

// Rank of `value` inside a sorted array, 0..1.
function percentileOf(sorted, value) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return sorted.length > 1 ? lo / (sorted.length - 1) : 0.5;
}

/**
 * Volatility regime from the trailing true-range distribution.
 *
 * ratio   — recent (3-bar) true range / median true range of the window.
 *           Recent is a 3-bar mean, so a lone climax candle pulls the ratio
 *           toward expansion (one 3x bar reads ~1.67) without dominating it.
 * state   — "compressed" | "normal" | "expanded".
 * scale   — bounded multiplier each micro applies to its ATR-relative thresholds
 *           (0.85 quiet / 1.00 normal / 1.15 expansion). Never outside [0.8, 1.2],
 *           so a regime flip nudges sensitivity instead of rewriting it.
 * percentile — where the current tape sits in its own recent history, 0..1.
 */
export function volRegime(bars, atr = null, options = {}) {
  const lookback = options?.lookback ?? 60;
  const minBars = options?.minBars ?? 10;
  const list = (bars || []).filter((b) => b && b.closed !== false && b.isClosed !== false);
  const base = {
    state: "normal",
    ratio: 1,
    percentile: 0.5,
    atr: atr && atr > 0 ? atr : computeCausalAtr(list),
    window: 0,
    scale: 1,
    volatility: null,
    stable: false,
  };
  if (list.length < minBars + 5) return base;

  const start = Math.max(1, list.length - lookback);
  const trs = [];
  for (let i = start; i < list.length; i++) trs.push(trueRangeAt(list, i));
  if (trs.length < minBars) return base;

  const recent = trs.slice(-3).reduce((s, v) => s + v, 0) / Math.min(3, trs.length);
  const sorted = [...trs].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1] || 1e-9;
  const ratio = clamp(recent / median, 0.2, 5);
  const percentile = percentileOf(sorted, recent);

  const state = ratio <= 0.78 ? "compressed" : ratio >= 1.30 ? "expanded" : "normal";
  const scale = state === "compressed" ? 0.85 : state === "expanded" ? 1.15 : 1;

  return {
    state,
    ratio: round3(ratio),
    percentile: round3(percentile),
    atr: atr && atr > 0 ? atr : computeCausalAtr(list),
    window: trs.length,
    scale,
    volatility: round3(recent),
    stable: true,
  };
}

/**
 * Kaufman efficiency ratio: |net move| / sum(|bar-to-bar move|).
 * 1.0 = every bar advanced the trend, 0 = pure chop. This is the honest
 * measure of "is this a tradable leg or a range" that pivot labels miss.
 */
export function efficiencyRatio(bars, n = 20) {
  const list = (bars || []).filter((b) => b && b.closed !== false && b.isClosed !== false);
  if (list.length < 3) return 0;
  const span = Math.min(Math.max(1, n), list.length - 1);
  const from = list.length - 1 - span;
  let path = 0;
  for (let i = from + 1; i < list.length; i++) path += Math.abs(list[i].close - list[i - 1].close);
  const net = Math.abs(list[list.length - 1].close - list[from].close);
  return path > 0 ? round3(clamp(net / path, 0, 1)) : 0;
}

/**
 * Fractal width that suits the regime: a quiet tape produces smaller swings, so
 * a 2/2 pivot needs fewer bars to confirm and catches the structure that a 3/3
 * would only see after it is already spent. Expansion keeps 3/3 to avoid
 * mistaking a wide candle for a pivot.
 */
export function adaptiveLegs(regime, tf = "H4") {
  const state = typeof regime === "string" ? regime : regime?.state;
  if (tf === "D1" || tf === "W1") return { left: 2, right: 2 };
  if (state === "compressed") return { left: 2, right: 2 };
  return { left: 3, right: 3 };
}

// Exponential decay of a signal's authority: half weight after `halfLife` bars.
export function signalDecay(age, halfLife = 8) {
  if (!Number.isFinite(age) || age < 0) return 0;
  return round3(Math.pow(0.5, age / Math.max(1, halfLife)));
}

/**
 * Weighted mean of 0..1 evidence — the graded quality a micro produces where it
 * used to emit a boolean flag. Evidence with no weight contributes nothing;
 * evidence that is entirely missing returns 0, never a "neutral" 0.5, so a
 * caller can tell "no data" from "half confident".
 */
export function weightedMean(parts) {
  let sum = 0;
  let wsum = 0;
  for (const [value, weight] of parts) {
    if (value == null || !Number.isFinite(value)) continue;
    sum += clamp(value, 0, 1) * weight;
    wsum += weight;
  }
  return wsum > 0 ? round3(sum / wsum) : 0;
}

/**
 * @deprecated The name collided with the engine's conviction scale (0..100, a
 * different unit). Use {@link weightedMean}; this alias keeps older callers and
 * the 22 module papers working and will be removed in the next major.
 */
export const conviction = weightedMean;
