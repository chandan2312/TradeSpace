import assert from "node:assert";
import {
  trueRangeAt,
  computeCausalAtr,
  volRegime,
  efficiencyRatio,
  adaptiveLegs,
  signalDecay,
  conviction,
  clamp,
} from "./lib/bias/adaptive.js";
import { analyzeStructure } from "./lib/bias/structure.js";
import { sessionVolRatio, deltaProxy, absorptionAt, volRead } from "./lib/bias/volume.js";
import { lensFitness } from "./lib/bias/lenses.js";

const pass = (msg) => console.log(`✅ PASS: ${msg}`);

console.log("\n=======================================================");
console.log("TEST SUITE: Adaptive Control Kernel (v5 micros)");
console.log("=======================================================\n");

// ---------------------------------------------------------------------------
// Deterministic synthetic frames (no clock, no random, no network)
// ---------------------------------------------------------------------------
const bar = (t, o, h, l, c, v = 1000) => ({ time: t, open: o, high: h, low: l, close: c, v, closed: true });
const rangeBars = (n, range, t0 = 1700000000, step = 14400) =>
  Array.from({ length: n }, (_, i) => {
    const o = 100 + 0.1 * i;
    return bar(t0 + i * step, o, o + range / 2, o - range / 2, o + 0.01);
  });

// ---------------------------------------------------------------------------
// trueRangeAt / computeCausalAtr
// ---------------------------------------------------------------------------
{
  assert.strictEqual(trueRangeAt([bar(0, 100, 105, 98, 102)], 0), 7, "First bar TR is high-low");
  assert.strictEqual(trueRangeAt([bar(0, 100, 105, 98, 102)], 5), 0, "Out-of-range index yields 0");
  assert.strictEqual(trueRangeAt(null, 0), 0, "Null bars yield 0");

  // Gap up: TR must include the gap, i.e. |high - prevClose|
  const gap = [bar(0, 100, 101, 99, 100), bar(14400, 105, 106, 104, 105)];
  assert.strictEqual(trueRangeAt(gap, 1), 6, "TR accounts for the gap against previous close");

  assert.strictEqual(computeCausalAtr([]), 1.0, "ATR with no bars falls back to 1.0");
  assert.strictEqual(computeCausalAtr([bar(0, 100, 101, 99, 100)]), 1.0, "ATR with a single bar falls back to 1.0");
  assert.strictEqual(computeCausalAtr(rangeBars(30, 2)), 2, "ATR of a constant 2-wide tape is exactly 2");
  pass("trueRangeAt / computeCausalAtr boundaries and gap handling");
}

// ---------------------------------------------------------------------------
// volRegime: cold start, bounds, purity, causality
// ---------------------------------------------------------------------------
{
  const cold = volRegime(rangeBars(14, 2));
  assert.strictEqual(cold.stable, false, "Fewer than 15 bars reports stable:false");
  assert.strictEqual(cold.state, "normal", "Cold start reports the neutral regime");
  assert.strictEqual(cold.scale, 1, "Cold start applies no threshold scaling");

  const warm = volRegime(rangeBars(120, 2));
  assert.strictEqual(warm.stable, true, "A warm window reports stable:true");
  assert.ok(warm.window <= 60, `Window is capped at 60 bars, got ${warm.window}`);

  const copy = rangeBars(120, 2);
  const snapshot = JSON.stringify(copy);
  const a = volRegime(copy);
  const b = volRegime(copy);
  assert.deepStrictEqual(a, b, "Same input yields the same regime (deterministic)");
  assert.strictEqual(JSON.stringify(copy), snapshot, "volRegime does not mutate its input");

  // A regime flip nudges sensitivity, it never rewrites it.
  for (const n of [20, 61, 200]) {
    const r = volRegime(rangeBars(n, 2));
    assert.ok(r.scale >= 0.8 && r.scale <= 1.2, `scale stays within [0.8,1.2], got ${r.scale}`);
    assert.ok(r.ratio >= 0.2 && r.ratio <= 5, `ratio stays within [0.2,5], got ${r.ratio}`);
    assert.ok(r.percentile >= 0 && r.percentile <= 1, `percentile stays within [0,1], got ${r.percentile}`);
  }

  // Causality: the regime of a prefix is a pure function of that prefix alone.
  const prefix = rangeBars(40, 2);
  const before = volRegime(prefix);
  volRegime([...prefix, ...rangeBars(20, 12, 1710000000)]);
  assert.deepStrictEqual(volRegime(prefix), before, "Appending future bars cannot change a past regime read");
  pass("volRegime cold start, bounds, purity and causality");
}

// ---------------------------------------------------------------------------
// volRegime states: expansion, compression, climax smoothing
// ---------------------------------------------------------------------------
{
  // Continue the tape from its own last close so the appended true range is exact.
  const append = (series, range) => {
    const prev = series[series.length - 1];
    const o = prev.close;
    return [...series, bar(prev.time + 14400, o, o + range / 2, o - range / 2, o + 0.01)];
  };

  const quietThenClimax = append(rangeBars(40, 2), 6);
  const climactic = volRegime(quietThenClimax);
  assert.strictEqual(climactic.state, "expanded", "A climax candle expands the regime");
  assert.strictEqual(climactic.ratio, 1.667, "One 3x bar reads ~1.67 through the 3-bar mean");
  assert.strictEqual(climactic.scale, 1.15, "Expansion raises ATR thresholds by 15%");

  const wideThenQuiet = append(append(append(rangeBars(40, 2), 0.6), 0.6), 0.6);
  const compressed = volRegime(wideThenQuiet);
  assert.strictEqual(compressed.state, "compressed", "Three quiet bars after a wide tape compress the regime");
  assert.strictEqual(compressed.scale, 0.85, "Compression lowers ATR thresholds by 15%");

  // A future bar must not leak into the read of an earlier tape.
  const live = rangeBars(30, 2);
  live[live.length - 1] = { ...live[live.length - 1], closed: false };
  // 30 bars, one unclosed -> 29 closed bars; true range needs a previous close, so 28 samples.
  assert.strictEqual(volRegime(live).window, 28, "An unclosed bar is excluded from the window");
  pass("volRegime expansion/compression and unclosed-bar exclusion");
}

// ---------------------------------------------------------------------------
// efficiencyRatio
// ---------------------------------------------------------------------------
{
  const trend = Array.from({ length: 30 }, (_, i) => bar(1700000000 + i * 14400, 100 + i, 100.6 + i, 99.4 + i, 100 + i));
  assert.strictEqual(efficiencyRatio(trend), 1, "A clean one-way leg scores ER 1");

  const chop = Array.from({ length: 30 }, (_, i) => bar(1700000000 + i * 14400, 100, 100.5, 99.5, i % 2 ? 100.5 : 99.5));
  assert.ok(efficiencyRatio(chop) <= 0.1, `Alternating tape scores near zero, got ${efficiencyRatio(chop)}`);

  const flat = Array.from({ length: 30 }, () => bar(1700000000, 100, 100, 100, 100));
  assert.strictEqual(efficiencyRatio(flat), 0, "A perfectly flat tape has no efficiency");

  assert.strictEqual(efficiencyRatio([]), 0, "ER with no bars is 0");
  assert.strictEqual(efficiencyRatio([bar(0, 1, 1, 1, 1)]), 0, "ER with a single bar is 0");
  for (const n of [23, 61]) {
    const er = efficiencyRatio(trend, n);
    assert.ok(er >= 0 && er <= 1, `ER stays within [0,1], got ${er}`);
  }
  pass("efficiencyRatio separates a leg from chop and stays bounded");
}

// ---------------------------------------------------------------------------
// adaptiveLegs / signalDecay / conviction / clamp
// ---------------------------------------------------------------------------
{
  assert.deepStrictEqual(adaptiveLegs("compressed", "H4"), { left: 2, right: 2 }, "Compressed tape confirms a pivot in 2/2");
  assert.deepStrictEqual(adaptiveLegs("normal", "H4"), { left: 3, right: 3 }, "Normal tape keeps 3/3");
  assert.deepStrictEqual(adaptiveLegs("expanded", "H4"), { left: 3, right: 3 }, "Expansion keeps 3/3");
  assert.deepStrictEqual(adaptiveLegs({ state: "compressed" }, "M15"), { left: 2, right: 2 }, "Accepts a regime object");
  assert.deepStrictEqual(adaptiveLegs("expanded", "D1"), { left: 2, right: 2 }, "Daily frames always use 2/2");

  assert.strictEqual(signalDecay(0), 1, "A fresh signal keeps full authority");
  assert.strictEqual(signalDecay(8), 0.5, "Half-life halves authority");
  assert.strictEqual(signalDecay(16), 0.25, "Two half-lives quarter authority");
  assert.strictEqual(signalDecay(-1), 0, "A negative age has no authority");
  assert.strictEqual(signalDecay(NaN), 0, "A non-finite age has no authority");
  assert.strictEqual(signalDecay(4, 4), 0.5, "A custom half-life is honoured");
  assert.ok(signalDecay(1) > signalDecay(9), "Authority decays monotonically");

  assert.strictEqual(conviction([[1, 1], [0, 1]]), 0.5, "Conviction is the weighted mean");
  assert.strictEqual(conviction([[0.5, 2], [1, 1]]), 0.667, "Conviction weights each part");
  assert.strictEqual(conviction([[1, 1], [null, 1]]), 1, "Missing values are skipped, not counted as zero");
  assert.strictEqual(conviction([[1, 0]]), 0, "Zero total weight yields no conviction");
  assert.strictEqual(conviction([]), 0, "Empty input yields no conviction");
  assert.strictEqual(conviction([[5, 1]]), 1, "Values above 1 are clamped");
  assert.strictEqual(conviction([[-5, 1]]), 0, "Values below 0 are clamped");

  assert.strictEqual(clamp(-5, 0, 1), 0, "clamp lower bound");
  assert.strictEqual(clamp(5, 0, 1), 1, "clamp upper bound");
  assert.strictEqual(clamp(0.5, 0, 1), 0.5, "clamp passes values inside the range");
  pass("adaptiveLegs / signalDecay / conviction / clamp contracts");
}

// ---------------------------------------------------------------------------
// structure.js: the adaptive fields are wired through, not decorative
// ---------------------------------------------------------------------------
{
  const pts = [];
  let px = 100;
  const walk = (n, step) => {
    for (let k = 0; k < n; k++) {
      px += step;
      pts.push(px);
    }
  };
  walk(6, 1);
  walk(4, -1.2);
  walk(8, 1);
  walk(3, -1.1);
  walk(5, 1);
  const bars = pts.map((c, i) => bar(1700000000 + i * 14400, c - 0.2, c + 0.5, c - 0.5, c));
  const last = bars[bars.length - 1];
  bars.push(bar(last.time + 14400, last.close, last.close + 0.2, last.close - 6, last.close - 5.5));

  const s = analyzeStructure(bars, null, { tf: "H4" });
  assert.ok(s.events.length > 0, "The zig-zag frame produces structure events");
  assert.strictEqual(s.regime.state, volRegime(bars).state, "Structure regime is the kernel's regime");
  assert.deepStrictEqual(s.legs, adaptiveLegs(s.regime, "H4"), "Structure legs follow the regime and timeframe");
  assert.ok(s.quality >= 0 && s.quality <= 1, `Structure quality stays within [0,1], got ${s.quality}`);
  assert.ok(s.er >= 0 && s.er <= 1, `Structure ER stays within [0,1], got ${s.er}`);
  for (const ev of s.events) {
    assert.ok(ev.quality == null || (ev.quality >= 0 && ev.quality <= 1), `Event quality stays within [0,1], got ${ev.quality}`);
  }

  const short = analyzeStructure(bars.slice(0, 5), null, { tf: "H4" });
  assert.strictEqual(short.legs, null, "Too few bars reports no legs rather than guessing");
  assert.strictEqual(short.events.length, 0, "Too few bars reports no events");
  assert.strictEqual(analyzeStructure([], null, { tf: "D1" }).legs, null, "An empty frame reports no legs");
  pass("structure.js exposes regime, quality, ER and regime-fitted legs");
}

// ---------------------------------------------------------------------------
// volume.js: session baseline, delta proxy, absorption
// ---------------------------------------------------------------------------
{
  // 36 M5 bars from 08:00 UTC: all inside the London session.
  const t0 = Date.UTC(2023, 10, 15, 8, 0, 0) / 1000;
  const m5 = [];
  for (let i = 0; i < 36; i++) {
    const o = 100 + (i % 5) * 0.1;
    m5.push(bar(t0 + i * 300, o, o + 0.6, o - 0.6, o + 0.05, i === 35 ? 3000 : 1000));
  }

  assert.strictEqual(sessionVolRatio(m5, 35), 3, "A 3x bar against its own session baseline reads 3.0");
  assert.strictEqual(sessionVolRatio(m5, 3), null, "Fewer than 8 same-session bars falls back instead of inventing a baseline");
  assert.strictEqual(sessionVolRatio([], 0), null, "No bar yields no session ratio");

  const read = volRead(m5, 35, 1.2);
  assert.strictEqual(read.sessionRatio, 3, "volRead surfaces the session ratio");
  assert.strictEqual(read.reference, read.sessionRatio, "volRead prefers the session baseline over the flat one");
  assert.strictEqual(read.climax, true, "3x participation is a climax");

  assert.strictEqual(deltaProxy([bar(0, 100, 101, 99, 101, 10)], 0), 1, "Close at the high is full buy pressure");
  assert.strictEqual(deltaProxy([bar(0, 100, 101, 99, 99, 10)], 0), -1, "Close at the low is full sell pressure");
  assert.strictEqual(deltaProxy([bar(0, 100, 101, 99, 100, 10)], 0), 0, "Close at the middle is neutral");
  assert.strictEqual(deltaProxy([bar(0, 100, 100, 100, 100, 10)], 0), 0, "A zero-range bar has no pressure");
  assert.strictEqual(deltaProxy([bar(0, 100, 101, 99, 100, 0)], 0), null, "No volume yields no delta");

  // Absorption: heavy participation, no range, close near the middle.
  const absorbed = m5.slice(0, 35);
  absorbed.push(bar(t0 + 35 * 300, 100, 100.6, 99.6, 100.1, 4000));
  const abs = absorptionAt(absorbed, 35, 2);
  assert.ok(abs, "A tight, heavy, centred bar is flagged as absorption");
  assert.strictEqual(abs.dir, 0, "Absorption carries no directional resolution");
  assert.strictEqual(abs.tightness, 0.5, "Tightness is range relative to average range");
  assert.ok(abs.conviction >= 0 && abs.conviction <= 1, `Absorption conviction stays within [0,1], got ${abs.conviction}`);

  const wide = m5.slice(0, 35);
  wide.push(bar(t0 + 35 * 300, 100, 102, 98, 100, 4000));
  assert.strictEqual(absorptionAt(wide, 35, 2), null, "Heavy participation with wide range is not absorption");
  pass("volume.js session baseline, delta proxy and absorption");
}

// ---------------------------------------------------------------------------
// lenses.js: regime and session participation tilt the votes
// ---------------------------------------------------------------------------
{
  const ctx = { er: 1, revPush: 25, liveLevels: 3, sweepConviction: 0.9, revQuality: 0.9, relPart: 0.4 };
  const normal = lensFitness({ ...ctx, regime: "normal" });
  const expanded = lensFitness({ ...ctx, regime: "expanded" });
  const compressed = lensFitness({ ...ctx, regime: "compressed" });

  assert.ok(expanded.fvg < normal.fvg, "Expansion discounts FVG continuation");
  assert.ok(compressed.fvg > normal.fvg, "Compression rewards FVG continuation");
  assert.ok(expanded.ob < normal.ob, "Expansion discounts order-block continuation");
  assert.ok(compressed.ob > normal.ob, "Compression rewards order-block continuation");

  const withSession = lensFitness({ ...ctx, regime: "normal", sessionPart: 1.2 });
  assert.notStrictEqual(withSession.volume, normal.volume, "Session participation overrides the flat participation ratio");
  assert.ok(withSession.volume > normal.volume, "Higher session participation raises the volume lens");
  pass("lenses.js tilts votes by regime and session participation");
}

console.log("\n✅ ALL ADAPTIVE KERNEL TESTS PASSED");
