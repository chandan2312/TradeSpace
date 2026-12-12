# M21 · `lib/bias/notify.js` — decommissioned hook

6 lines · no imports · imported by nothing on the bias path.

## Abstract

The entire module is a no-op with a comment explaining why:

```js
// Dropped legacy setup alerts: Disabled to prevent polluting Telegram.
// Autonomous trading notifications are managed through lib/autonomous/engine.js.
export async function notifySetups() { /* No-op */ }
```

## Why it is in this set

It is a **documented tombstone**, and tombstones are the cheapest form of migration hygiene: the function name still
exists so no caller crashes, the comment states the decision and the new owner (`lib/autonomous/engine.js`), and
nothing else in the file pretends to work.

## Findings

**NT1 · The pattern is correct and should be applied to the two other dead surfaces found in this survey.** `engine.js`'s
`aggregate` category boost is rarely reachable (`|boost| ≥ 2` requires ≥ 3 members), and `adaptive.js`'s `conviction()`
is unused. Neither carries a tombstone, so a reader cannot tell "unused" from "used somewhere I have not looked".

**NT2 · The bias engine no longer notifies, but it still *describes*.** Every field a notification once used (verdict,
conviction, action, reasons) is still computed and returned. Removing the notifier did not remove the cost.

## Recommendation

Keep as is. When the upgrade queue ([C07](../crosscut/c07-upgrade-queue.md)) touches `engine.js` and `adaptive.js`, add
the same one-line tombstone to anything decommissioned rather than deleting it outright, so that the diff history and the
reader both keep the reason.
