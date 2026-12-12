// Resolution of the brain's conviction into a gate decision (findings F2 + F8).
// Kept dependency-free and pure so it can be unit-tested without a market feed,
// and so the entry layer cannot invent its own fallback value again.

import { CONVICTION } from "./constants.js";

// A numeric string from a journal replay is valid; null, "", NaN and Infinity are
// absence of evidence, not a mid-grade signal.
export function resolveBrainConviction(brain) {
  const raw = brain?.conviction;
  const valid = raw != null && raw !== "" && Number.isFinite(Number(raw));
  return {
    conviction: valid ? Number(raw) : CONVICTION.fallback,
    hasConviction: valid,
  };
}

// Returns the vetoes this gate contributes. Missing evidence fails closed with a
// distinct code so it is never mistaken for a merely weak conviction.
export function convictionGateVetoes({ hasConviction, conviction, minConviction, label }) {
  if (!hasConviction) {
    return [{
      code: "BIAS_UNAVAILABLE",
      reason: "Brain conviction is missing or non-finite; the symbol cannot be qualified.",
    }];
  }
  if (conviction < minConviction) {
    return [{
      code: "CONVICTION",
      reason: `[${label}] Brain conviction (${conviction}%) is below required threshold (${minConviction}%).`,
    }];
  }
  return [];
}
