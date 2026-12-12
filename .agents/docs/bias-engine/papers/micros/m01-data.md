# M01 · `lib/bias/data.js` — the feed and the closed-bar contract

214 lines · imports `../bridge.js`, `../symbols/mapping.js`, `../time.js` · imported by `group.js`, `engine.js` paths that go through `getBars`/`getFrames`.

## Abstract

Every other micro assumes it is handed a clean, closed, monotonically increasing bar array. This module is
the only place where that assumption is made true. It also owns three caches, and therefore owns the
staleness budget of the whole engine.

## Contract

`normalizeClosedBars(rawBars, tf, options)` returns bars sorted by open time, deduplicated by open time, with:

- `time` (open, seconds), `closeTime`, `open/high/low/close`, `v` (tick volume), `closed: true`
- a bar is **dropped** when `closeTime > now + 60_000`, when `raw.closed === false` / `raw.isClosed === false`,
  when any price is non-finite or ≤ 0, or when `low > min(open, close)` / `high < max(open, close)` / `high < low`
  (`../../../../../lib/bias/data.js:38-70`).

That last group is a free data-quality filter: a malformed broker bar cannot enter any detector.

`loadFrame(symbol, tf, options)` layers cache → shared rates cache → bridge `POST /rates`, with one 200 ms
retry when the bridge returns empty, and promise-level de-duplication through an `inFlight` map so twenty
concurrent callers produce one fetch.

## Observations

**D1 · Closed-bar discipline is real here and only here.** Because `closed: true` is stamped at this boundary,
downstream modules that never check `closed` are still correct *when fed through this module* — and wrong the
moment a caller passes raw bridge bars, a replay fixture, or a renderer's array. That is the whole leak surface
described in [../crosscut/c03-leakage.md](../crosscut/c03-leakage.md).

**D2 · Three caches with three staleness rules.** The per-symbol frame cache uses the timeframe's own TTL;
the shared rates cache hit is accepted only if `now − hit.at < spec.ttl` and the normalised array keeps at least
`min(spec.count × 0.75, 40)` bars (`../../../../../lib/bias/data.js:85-100`); the `inFlight` map has no TTL at all — it lives as long as the
promise does. A slow bridge therefore holds a stale frame open longer than the TTL suggests.

**D3 · `MT5_TIMESTAMP_SEMANTICS` is read from the environment inside the bar loop.** The semantics flag is
resolved per bar (`../../../../../lib/bias/data.js:44`) rather than once per call. Functionally harmless, but it means the module's
output is a function of process env, not only of its arguments — which is the first thing a replay harness has
to pin. Any parity run must set `MT5_TIMESTAMP_SEMANTICS` explicitly or the JS and Python sides can disagree.

**D4 · No gap detection here.** Holidays and weekend gaps are passed through untouched; `detectGaps` is applied
later by `engine.js`. Session-boundary logic (`sessionOf`, `getTradingDayKey`) lives in `../time.js` and is
therefore a second, hidden global for every session-relative threshold in the engine.

## Thresholds

| Value | Meaning | Line | Strictness |
|---|---|---|---|
| `60_000 ms` | future-bar tolerance before drop | 55 | safe |
| `0.75 × spec.count`, floor 40 | minimum acceptable shared-cache frame | 93 | strict on illiquid symbols |
| `200 ms` | single bridge retry delay | 100 | tuning knob |

## Variants

- **V1 (recommended)** Move the `closed` stamp out of the normaliser and make every consumer assert it, so
  the guarantee is checked rather than assumed. Cost: one predicate per module.
- **V2** Replace `spec.ttl` with "TTL = one bar interval minus 5 s" per timeframe, so a frame can never be
  served across a bar boundary.
- **V3** Emit `barsVersion` (hash of last bar time + count) so downstream caches can prove they did not mix frames.

## Upgrade queue

1. Resolve `timestampSemantics` once per call (`../../../../../lib/bias/data.js:44`) — determinism, 5 lines.
2. Add `barsVersion` to the frame envelope — enables cache-correctness assertions in tests.
3. Split `closed` assertion into a shared `assertClosedBars()` used by all 22 modules (see C03-L2).
