// Lens ensemble — the final bias is a REGIME-WEIGHTED VOTE of eight models
// that each read the same market through one concept:
//   structure — continuation: swing sequences, breaks holding, displacement
//   liquidity — pools: sweeps (against), draws/magnets, weekly stop hunts
//   reversal  — the trap: sweeps→MSS, QML, wicks, V-shapes; the user's playbook
//               (pool sweep → 1M/5M MSS) lives here with the largest weight
//   fvg       — imbalance: unfilled gap stacks, inversions (iFVG)
//   ob        — order blocks: unmitigated origin candles of displacement legs
//   sr        — levels: defended strong highs/lows, SR flips, premium/discount
//   volume    — participation: volume profile POC, value area acceptance (VAH/VAL), HVN/LVN
//   flow      — the group: SMT, risk tape, currency/category consensus
//
// Each lens has a FITNESS for the current regime (a reversal lens is most
// credible right after a sweep; structure/fvg during expansion; sr in ranges;
// ob when price is actually at a zone; flow when several group signals
// corroborate). Disagreement is output, not noise — and stability()
// stress-tests the verdict by jittering model and drive weights across 200 seeded
// trials: a bias that flips under small perturbation is FRAGILE no matter how
// big its score.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const LENSES = [
  { id: "structure", label: "Structure", base: 1.0 },
  { id: "liquidity", label: "Liquidity", base: 1.0 },
  { id: "reversal", label: "Reversal", base: 1.1 }, // playbook priority
  { id: "fvg", label: "FVG", base: 0.8 },
  { id: "ob", label: "Order Blk", base: 0.85 },
  { id: "sr", label: "S/R", base: 0.9 },
  { id: "volume", label: "Volume", base: 0.9 },
  { id: "flow", label: "Flow", base: 0.7 },
];

const BASE = Object.fromEntries(LENSES.map((l) => [l.id, l.base]));

// ctx: { er (H1 efficiency ratio 0..1), reversalPush (signed), flowN,
//        liveLevels (pools+sweeps in play), obNear (price at an unmitigated OB),
//        obDist (distance to nearest OB in avg units), hasFreshOb (displacement left fresh block),
//        relPart (fast/slow volume SMA — participation),
//        sessionPart (participation vs the same session's own baseline),
//        regime ("compressed"|"normal"|"expanded"), quality (structure event
//        conviction), revQuality (best reversal conviction), sweepConviction }
export function lensFitness(ctx) {
  ctx = ctx || {};
  // Smoothstep transition over a wider band [0.15, 0.50] to eliminate the 1-candle knife-edge cliff
  const rawEr = clamp(((ctx.er ?? 0) - 0.15) / 0.35, 0, 1);
  const erNorm = rawEr * rawEr * (3 - 2 * rawEr);

  // Continuous exponential distance decay for Order Block fitness + fresh displacement OB awareness
  let obFit;
  if (Number.isFinite(ctx.obDist)) {
    obFit = Math.max(ctx.hasFreshOb ? 0.85 : 0.60, 0.60 + 0.35 * Math.exp(-ctx.obDist / 0.8));
  } else {
    obFit = ctx.hasFreshOb ? 0.85 : (ctx.obNear ? 0.9 : 0.6);
  }

  const revPush = ctx.reversalPush != null ? Math.abs(ctx.reversalPush) : (ctx.setupActive ? 25 : 0);

  // Regime tilts which concept deserves the benefit of the doubt: in a squeeze
  // imbalances and blocks survive because nothing sweeps them; in expansion a
  // zone is far more likely to be vapourised on the next leg.
  const regime = ctx.regime ?? "normal";
  const zoneTilt = regime === "expanded" ? 0.92 : regime === "compressed" ? 1.05 : 1;

  // A structure event that barely cleared its displacement gate should not
  // speak as loudly as one that tore through the level.
  const quality = clamp(ctx.quality ?? 0, 0, 1);
  const revQuality = clamp(ctx.revQuality ?? 0, 0, 1);
  const participation = ctx.sessionPart ?? ctx.relPart;

  return {
    // Structure keeps a working floor in a squeeze: range edges, swing sequence
    // and the sweeps that bracket them are exactly what a range trade reads, so
    // low efficiency must soften the lens, not silence it.
    structure: clamp(0.58 + 0.27 * erNorm + 0.15 * quality, 0, 1),
    liquidity: clamp(0.60 + 0.08 * Math.min(ctx.liveLevels ?? 0, 5) + 0.08 * clamp(ctx.sweepConviction ?? 0, 0, 1), 0, 1),
    reversal: clamp(0.50 + 0.40 * clamp(revPush / 25, 0, 1) + 0.10 * revQuality, 0, 1),
    fvg: clamp((0.55 + 0.35 * erNorm) * zoneTilt, 0, 1),
    ob: clamp(obFit * zoneTilt, 0, 1),
    sr: 0.55 + 0.45 * (1 - erNorm),
    // Trusted when the tape is awake — measured against its own session, not
    // against a quiet session from another part of the day.
    volume: clamp(0.5 + 0.4 * clamp((participation ?? 0) / 1.25, 0, 1), 0, 1),
    flow: 0.5 + 0.1 * Math.min(ctx.flowN ?? 0, 5),
  };
}

// One weight table, two passes (upgrade queue U-16). The vote and the agreement
// accounting read the same numbers, so a lens can never be tilted in one pass and
// un-tilted in the other — the previous duplicate had exactly that divergence: a
// zero-score reversal lens got the 1.35x elevation in the vote but not in the
// agreement, so the verdict's confidence disagreed with its own arithmetic.
function lensWeightTable(drives, lenses, options = {}) {
  // ICT Sequential Override:
  // When a verified Sweep -> MSS reversal is active, the prior trend continuation
  // was merely the precondition building the swept liquidity pool. Opposing
  // continuation lenses are subordinated so the textbook reversal is not diluted
  // to ~0 by the democracy paradox.
  const revLens = lenses.reversal;
  const hasActiveReversal = Boolean(options.setupActive || (revLens && Math.abs(revLens.score) >= 40 && revLens.fitness >= 0.70));
  const revDir = options.setupDir || (revLens ? Math.sign(revLens.score) : 0);

  const table = {};
  for (const [id, l] of Object.entries(lenses)) {
    if (!l.n) continue;
    const members = drives.filter((d) => d.lens === id);
    const wTotal = members.reduce((s, d) => s + d.w, 0);

    // Calibrated saturation ceiling: Volume and Flow have lower maximum concurrent drive capacity (~9)
    const cap = id === "volume" || id === "flow" ? 9 : 16;
    const massMult = clamp(Math.sqrt(wTotal / cap), 0.6, 1.0);

    const base = BASE[id];
    let tilt = 1;
    if (hasActiveReversal && revDir !== 0) {
      if ((id === "structure" || id === "fvg") && Math.sign(l.score) !== revDir && Math.abs(l.score) >= 15) {
        tilt = 0.35; // Reversal regime override: subordinate opposing continuation
      } else if (id === "reversal" && (Math.sign(l.score) === revDir || l.score === 0)) {
        tilt = 1.35; // Elevate active reversal authority
      }
    }

    const wt = base * tilt * l.fitness * massMult;
    const posW = members.filter((d) => d.dir > 0).reduce((s, d) => s + d.w, 0);
    const negW = members.filter((d) => d.dir < 0).reduce((s, d) => s + d.w, 0);
    const conflictRatio = wTotal > 0 ? (2 * Math.min(posW, negW)) / wTotal : 0;
    // Boundary lenses (sr, volume) represent two-sided containment (floor + ceiling)
    // whereas directional lenses represent active force vectors.
    const contestWeight = id === "sr" || id === "volume" ? 40 : 70;

    // Intra-Lens Deadlock correction: a lens conflicted with itself (score near 0)
    // must not act as a 1.0x dead-weight anchor pulling the whole bias to zero.
    const directionConviction = Math.abs(l.score) / 100;

    table[id] = {
      wTotal,
      massMult,
      tilt,
      wt,
      effWeight: wt * (0.35 + 0.65 * directionConviction),
      conflictRatio,
      effMag: Math.max(Math.abs(l.score), conflictRatio * contestWeight),
    };

    // Per-lens diagnostics for replay (U-12): why this lens spoke at this volume.
    // `weight` stays the single number the verdict's `resolution` block reports.
    l.base = base;
    l.tilt = tilt;
    l.mass = Math.round(massMult * 1000) / 1000;
    l.weight = Math.round(wt * 1000) / 1000;
  }
  return table;
}

export function lensVote(drives, fitness, options = {}) {
  const lenses = {};
  for (const { id, label } of LENSES) {
    const members = drives.filter((d) => d.lens === id);
    const w = members.reduce((s, d) => s + d.w, 0);
    lenses[id] = {
      label,
      score: w ? Math.round((members.reduce((s, d) => s + d.dir * d.w, 0) / w) * 100) : 0,
      fitness: Math.round(fitness[id] * 100) / 100,
      n: members.length,
    };
  }

  const table = lensWeightTable(drives, lenses, options);

  // regime-weighted vote over lenses that actually have evidence
  // Scaled by evidence mass to prevent lone micro-signals from hijacking the consensus
  let num = 0;
  let den = 0;
  for (const [id, l] of Object.entries(lenses)) {
    const t = table[id];
    if (!t) continue;
    num += l.score * t.wt;
    den += t.effWeight;
  }
  const final = den ? clamp(num / den, -100, 100) : 0;

  // agreement: share of (fitness × magnitude) pointing with the verdict
  // Internally deadlocked lenses (split mass) are included in total mass to accurately reflect contestation
  let agreeMass = 0;
  let mass = 0;
  for (const [id, l] of Object.entries(lenses)) {
    const t = table[id];
    if (!t) continue;
    mass += t.wt * t.effMag;
    if (Math.abs(l.score) >= 10 && Math.sign(l.score) === Math.sign(final)) {
      agreeMass += t.wt * Math.abs(l.score);
    }
  }
  const agreement = mass ? Math.round((agreeMass / mass) * 100) : 100;
  const contested = agreement < 65;

  // U-10 — attribution: what each lens actually contributed, in score points.
  // share_i = score_i x wt_i / den, so the shares sum to `final` by construction
  // (unless the clamp bit, which `clamped` reports). This is the number that answers
  // "which lens moved the verdict" without re-deriving the table by hand.
  const raw = den ? num / den : 0;
  const clamped = Math.abs(raw) > 100;
  const scoreShare = {};
  for (const [id, l] of Object.entries(lenses)) {
    const t = table[id];
    if (!t || !den) continue;
    scoreShare[id] = Math.round(((l.score * t.wt) / den) * 100) / 100;
  }

  return { lenses, final, agreement, contested, weights: table, scoreShare, clamped };
}

// ---- stability: does the verdict survive ±30% weight jitter? ----
// Deterministic PRNG so the same inputs always report the same number.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function stability(drives, fitness, finalScore, trials = 200, options = {}) {
  if (Math.abs(finalScore) < 5) return null; // no verdict to stress-test
  const sign = Math.sign(finalScore);
  const rand = mulberry32(drives.length * 7919 + Math.round(Math.abs(finalScore)));
  let survived = 0;
  const jittered = drives.map((d) => ({ ...d }));

  for (let t = 0; t < trials; t++) {
    // Model-level perturbation to prevent Central Limit Theorem distortion
    // (Ensures multi-drive lenses aren't unfairly smoothed while single-drive lenses take full variance)
    const lensJitter = {};
    for (const { id } of LENSES) {
      lensJitter[id] = 0.75 + 0.50 * rand(); // ±25% model-level shock
    }
    for (let i = 0; i < jittered.length; i++) {
      const lj = lensJitter[jittered[i].lens] ?? 1.0;
      jittered[i].w = drives[i].w * lj * (0.92 + 0.16 * rand()); // model + idiosyncratic micro-variance
    }
    if (Math.sign(lensVote(jittered, fitness, options).final) === sign) survived++;
  }
  return Math.round((survived / trials) * 100);
}
