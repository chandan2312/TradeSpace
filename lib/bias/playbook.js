import { avgRange } from "../patterns/core.js";
import { analyzeStructure } from "./structure.js";
import { volRead } from "./volume.js";
import { clamp } from "./adaptive.js";

// The user's core playbook, detected as one signature:
//   a real liquidity pool gets SWEPT → M15 prints a DISPLACED MSS in the
//   reversal direction AFTER the sweep bar. (M1/M5 removed by design — they
//   added noise, M15 is the execution frame.)
//
// The grade is a graded conviction now, not just "which pool was it": how
// important the pool was, how deep the raid pierced, how hard the MSS displaced
// and whether participation was measured against the same session.

const STRONG_POOLS = /^(PDH|PDL|PWH|PWL|EQH|EQL)$/;

// sweeps: liquidityMap() output ({ name, side, sweptAt, age, conviction } —
// indices into `bars`, the M15 series).
export function detectSetup(sweeps, bars) {
  if (!sweeps?.length || !bars) return null;

  const avg = avgRange(bars);
  const lastI = bars.length - 1;
  // A sweep without an explicit age is aged from its own index rather than
  // disappearing: a producer that omits `age` would otherwise silence the
  // whole setup engine for that symbol.
  const ageOf = (s) => (Number.isFinite(s.age) ? s.age : Number.isFinite(s.sweptAt) ? lastI - s.sweptAt : Infinity);
  const fresh = sweeps
    .filter((s) => s && Number.isFinite(s.side))
    .map((s) => ({ ...s, age: ageOf(s) }))
    .filter((s) => s.age <= 12)
    .sort((a, b) => a.age - b.age);
  for (const s of fresh) {
    const sweepTime = bars[s.sweptAt]?.time;
    if (!sweepTime) continue;
    const dir = -s.side; // reversal trades against the sweep
    const mss = mssConfirm(bars, dir, sweepTime, 16, avg);
    if (!mss) continue;

    // volume vet: climactic MSS upgrades the grade, a thin one downgrades it —
    // measured against this session's own baseline, not the previous 60 bars.
    const vr = mss.volRatio;
    const poolStrength = clamp(s.conviction ?? (STRONG_POOLS.test(s.name) ? 0.8 : 0.55), 0, 1);
    const volStrength = vr == null ? 0.5 : clamp(vr / 1.8, 0, 1);
    const conviction = Math.round((0.4 * poolStrength + 0.35 * clamp(mss.quality ?? 0.5, 0, 1) + 0.25 * volStrength) * 100) / 100;

    let grade = STRONG_POOLS.test(s.name) ? "A" : "B";
    if (vr != null && vr >= 1.8) grade = "A";
    else if (vr != null && vr < 0.6) grade = "B";
    // An A that only just qualified should not outrank a clean B.
    if (grade === "A" && ((s.conviction != null && s.conviction < 0.45) || (mss.quality ?? 1) < 0.45)) grade = "B";

    return {
      dir,
      pool: s.name,
      sweptAgo: s.age, // M15 bars
      mssTf: "M15",
      mssAgeMin: mss.age * 15,
      volRatio: vr,
      grade,
      conviction,
      sweepConviction: s.conviction ?? null,
      mssQuality: mss.quality ?? null,
    };
  }
  return null;
}

// A fresh displaced MSS in `dir` printed after the sweep. A later break against
// it negates the setup — but a break from BEFORE the sweep belongs to the prior
// structure and must not veto it (that was the old walk's failure: every
// reversal has an opposite break in its own history).
function mssConfirm(bars, dir, sweepTime, maxAge, avg = null) {
  if (!bars || bars.length < 30) return null;
  const st = analyzeStructure(bars, avg ?? avgRange(bars));
  for (let k = st.events.length - 1; k >= 0; k--) {
    const ev = st.events[k];
    if (bars[ev.i].time <= sweepTime) return null; // walked past the sweep
    if (ev.dir !== dir) return null; // opposite break after the sweep: dead
    if (ev.type !== "MSS" || !ev.displaced) continue;
    const age = bars.length - 1 - ev.i;
    if (age > maxAge) return null;
    const read = volRead(bars, ev.i, avg ?? avgRange(bars));
    return { ...ev, age, volRatio: read.sessionRatio ?? read.ratio };
  }
  return null;
}
