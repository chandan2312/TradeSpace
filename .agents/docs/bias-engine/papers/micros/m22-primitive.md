# M22 · `lib/bias/primitive.js` — telemetry renderer

556 lines · no engine imports (pure drawing) · consumed by `components/BiasPanel.jsx`, `components/MiniBiasHeader.jsx`
and `app/api/bias`.

## Abstract

The renderer is deliberately constrained: markers, labels, dots and short segments only — **never** horizontal lines or
large shaded rectangles across historical candles. The constraint is documented at the top of the file as a
"STRICT NO-LINES ARCHITECTURE" and the reason given is visual: a chart covered in level lines is unreadable, and a
shaded box implies a precision the geometry does not have.

That is an unusually honest design decision for a trading UI, and it is the right one: a preview is a hint, not a claim.

## Contract

Primitives are supplied by the engine as arrays of `{type, price|index, label, side, tone}` and the renderer maps each
type to a drawing call. Unknown types must degrade to nothing rather than throw, because the engine can add a driver
without a matching renderer.

## Findings

**PR1 · The renderer is where the score's nonlinearity becomes a user-facing lie.** It draws conviction as a length or
opacity proportionally (`lenses.js` curve → 59–95 band, [C01](../crosscut/c01-scoring-system.md)). Because the band is
narrow, every symbol looks similarly convincing on screen. The renderer cannot fix the scale; it should stop implying
that it can.

**PR2 · 34 numeric comparisons in a display module.** They are layout thresholds (label collision, minimum spacing,
tone cut points), not market thresholds — correctly separated from the engine, and a reminder that "many constants" is
only a problem when the constants are *decisions* ([C04](../crosscut/c04-overstrict-identifiers.md)).

**PR3 · No test covers the primitive → drawing mapping.** `bias-v4-test.mjs` and `test_lens_ensemble_audit.mjs` cover the
engine; the renderer is effectively unverified except by eye. A snapshot test of the primitive list for one fixture
symbol would close the gap at almost no cost.

## Recommendation

Leave the architecture. Add one fixture-driven snapshot of the emitted primitive list so a driver change that breaks
the display is caught before it reaches the phone.
