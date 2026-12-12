# M20 · `lib/bias/news.js` — calendar risk

62 lines · imports nothing beyond `fetch` · imported by `brain.js`, `engine.js`.

## Abstract

A minimal economic-calendar guard: fetch the ForexFactory weekly feed, keep the high-impact events, compute the risk
window around "now" for the currencies a symbol depends on. Short, clear, and the only module that reaches the public
internet during a bias computation.

## Contract

```
getNews()                                  -> events[]  (cached)
newsRisk(events, currencies, {soonMs, pastMs, now}) -> { atRisk, next, minutes }
symbolCurrencies(symbol, category)         -> ["USD","EUR", ...]
```

## Internals

```js
const TTL = 30 * 60_000;                                  // line 9
if (now - g._tsNews.at < TTL) return g._tsNews.events;     // line 13
g._tsNews.at = now - TTL + 5 * 60_000;                     // line 28: retry in 5 min
```

The retry trick on line 28 is a neat pattern: on failure it sets the timestamp to *nearly* expired, so the next call
retries in 5 minutes instead of 30. It also means a persistently failing feed is retried 6× more often than the TTL
suggests — a small denial-of-service on an already failing endpoint.

`newsRisk` defaults `soonMs = 2h`, `pastMs = 1h`, and accepts an injectable `now` (line 35, 38) — the only module in
the engine that takes the clock as a parameter. Every other time-dependent module should copy this.

## Findings

**N1 · One of two time-dependent modules with an injectable clock.** `context.js` and `news.js` both read wall time;
only `news.js` lets the caller override it. For a replay over 17 months this is the difference between reproducible and
not — and the replay harness had to work around it.

**N2 · Fail-soft, and fail-up.** When the feed fails, `events` is empty and `newsRisk` returns "not at risk". So a
network outage silently removes a *risk* check. This is the correct engineering default for uptime and the wrong
default for safety; the honest answer is "unknown", which the contract cannot express.

**N3 · High-impact filter is `impact === "High"` exact-match** (line 18). The feed's casing and vocabulary are external.
One schema change upstream and the guard silently passes everything.

**N4 · `symbolCurrencies` uses a category map, not the symbol's own definition.** XAUUSD → USD (correct); a
cross like EURGBP → both (correct); an index CFD like US30 → USD (correct). But the map is hand-maintained, so a new
instrument silently gets no news guard.

## Variants

- **V1 · Tri-state risk** (`clear | at-risk | unknown`) — makes N2 honest.
- **V2 · Freeze the calendar into the replay fixtures** so historical runs use the calendar as it was.
- **V3 · Position-size response, not just a boolean** — a 2-hour window before a 3-star NFP should reduce size, not
  veto the thesis.

## Upgrade queue

1. Tri-state risk (N1/V1).
2. Pass `now` through from the engine so replay and live share one clock.
