// Single source of truth for the conviction scale (finding F8: three different
// fallbacks — 70 / 50 / 75 — meant the same symbol could pass one path and fail
// another). Import these instead of writing the literals in a module.

export const CONVICTION = Object.freeze({
  // A missing or non-finite conviction is absence of evidence, not a mid-grade
  // signal: it must fail closed, never clear a gate.
  fallback: 0,
  base: 50,           // brain's starting point before the bonus/deduction ladder
  floor: 35,          // lowest value the ladder may produce
  ceiling: 95,        // highest value the ladder may produce
  gateDefault: 75,    // store-level minConviction default
  weightDefault: 60,  // aggregate weight input when a field is absent
  // Currency-strength weighting uses a slightly higher standing conviction for a
  // leg with no brain of its own; kept distinct so the value is not mistaken for
  // a gate threshold.
  usdConvictionDefault: 65,
});

// Bumped deliberately per upgrade phase so a replay can be told apart from a
// live capture that predates the change.
export const ENGINE_VERSION = "bias-v2.1-b0b1";

export default CONVICTION;
