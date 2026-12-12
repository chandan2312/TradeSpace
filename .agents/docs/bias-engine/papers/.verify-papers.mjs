// .agents/docs/bias-engine/papers/.verify-papers.mjs
//
// Static verifier for the bias-engine paper set. Checks, with no dependencies:
//   1. every paper declared in README.md exists and every paper on disk is declared
//   2. every relative markdown link resolves
//   3. every `../../../../<path>:<line>` citation resolves inside its file and the cited line is not blank
//   4. the module inventory (22 files, line counts) matches lib/bias
//   5. the census numbers quoted in c04 reproduce from the current lib/bias sources
//
// Usage: node .verify-papers.mjs      (cwd = this folder)
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve("../../../..");
const LIBS = path.join(REPO, "lib", "bias");
const here = (p) => fs.readFileSync(p, "utf8");
const fail = [];
const ok = [];

const papers = [
  "README.md",
  ...[
    "m01-data", "m02-adaptive", "m03-structure", "m04-institutional", "m05-ranges", "m06-zones",
    "m07-liquidity", "m08-htf-fvg", "m09-htf-liquidity", "m10-retracement", "m11-reversals", "m12-buildup",
    "m13-volume", "m14-context", "m15-group", "m16-playbook", "m17-lenses", "m18-brain", "m19-engine",
    "m20-news", "m21-notify", "m22-primitive",
  ].map((n) => `micros/${n}.md`),
  ...[
    "c01-scoring-system", "c02-regime-and-adaptivity", "c03-leakage", "c04-overstrict-identifiers",
    "c05-variants", "c06-optimizations", "c07-upgrade-queue", "c08-smart-layer",
  ].map((n) => `crosscut/${n}.md`),
];

// 1. presence + README declaration
for (const p of papers) {
  if (!fs.existsSync(p)) fail.push(`missing paper: ${p}`);
}
const declared = new Set([...here("README.md").matchAll(/\]\((micros|crosscut)\/([a-z0-9-]+\.md)\)/g)]
  .map((m) => `${m[1]}/${m[2]}`));
for (const p of papers.filter((p) => p !== "README.md")) {
  if (!declared.has(p)) fail.push(`paper on disk but not in README table: ${p}`);
}
ok.push(`papers present: ${papers.length}`);

// 2. relative links
let links = 0;
for (const p of papers) {
  for (const m of here(p).matchAll(/\]\((?!#)([^)\s]+)\)/g)) {
    const target = m[1];
    if (/^https?:/.test(target)) continue;
    const clean = target.split("#")[0];
    if (!clean) continue;
    if (!fs.existsSync(path.join(path.dirname(p), clean))) fail.push(`broken link in ${p}: ${target}`);
    links++;
  }
}
ok.push(`relative links resolved: ${links}`);

// 3. code citations — resolved relative to the citing file's own folder
let cites = 0;
for (const p of papers) {
  for (const m of here(p).matchAll(/(\.\.[\/][A-Za-z0-9_.\/-]*\.js):(\d+)(?:-(\d+))?/g)) {
    const [, rel, a, b] = m;
    const abs = path.join(path.dirname(p), rel);
    if (!fs.existsSync(abs)) { fail.push(`citation target missing in ${p}: ${rel}`); continue; }
    const lines = here(abs).split("\n");
    const lo = Number(a), hi = b ? Number(b) : lo;
    if (lo < 1 || hi > lines.length) { fail.push(`citation out of range in ${p}: ${rel}:${a}${b ? "-" + b : ""} (file has ${lines.length})`); continue; }
    const slice = lines.slice(lo - 1, hi).join("").trim();
    if (!slice) fail.push(`citation points at blank lines in ${p}: ${rel}:${a}`);
    cites++;
  }
}
ok.push(`code citations resolved: ${cites}`);

// 3b. no citation may omit its path
const lonely = [];
for (const p of papers) {
  for (const m of here(p).matchAll(/(?<![\w/.-])([A-Za-z][A-Za-z0-9]*)\.js:(\d+)/g)) lonely.push(`${p}:${m[1]}.js:${m[2]}`);
}
if (lonely.length) fail.push(`citations without a path: ${lonely.slice(0, 5).join(", ")}`);
else ok.push("no citation omits its path");

// 4. module inventory (line counts are newline counts, i.e. `wc -l`, matching ../01-system-map.md)
const mods = fs.readdirSync(LIBS).filter((f) => f.endsWith(".js"));
const newlines = (s) => (s.match(/\n/g) || []).length;
const wc = mods.reduce((s, f) => s + newlines(here(path.join(LIBS, f))), 0);
const inventory = mods.length === 22 && wc === 8711;
if (!inventory) fail.push(`inventory mismatch: ${mods.length} modules, ${wc} lines (expected 22 / 8711)`);
ok.push(`inventory: ${mods.length} modules, ${wc} lines`);

// 5. census (must match c04)
let total = 0, magic = 0;
for (const f of mods) {
  for (const line of here(path.join(LIBS, f)).split("\n")) {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*")) continue;
    const a = /(>=|<=|>|<|===|!==)\s*-?\d/.test(t);
    const b = /-?\d+(\.\d+)?\s*(>=|<=|>|<)/.test(t);
    if (!a && !b) continue;
    total++;
    if (/(>=?|<=?)\s*(0\.\d+|\d{2,})/.test(t)) magic++;
  }
}
const c04 = here("crosscut/c04-overstrict-identifiers.md");
if (!c04.includes(`**${total}** | **${magic}**`)) fail.push(`c04 census header does not match measured ${total}/${magic}`);
if (!c04.includes(`TOTAL ${total} ${magic}`)) fail.push(`c04 census result line does not match measured ${total}/${magic}`);
ok.push(`census reproduced: ${total} sites, ${magic} magic`);

// 6. queue ids (must match the count stated in c07 and README)
const c07 = here("crosscut/c07-upgrade-queue.md");
const ids = new Set([...c07.matchAll(/^\| (U-\d{2}) \|/gm)].map((m) => m[1]));
const stated = c07.match(/^# C07 · Upgrade queue: (\d+) items/m);
if (!stated) fail.push("c07 title does not state an item count");
else if (Number(stated[1]) !== ids.size) fail.push(`c07 states ${stated[1]} items but lists ${ids.size}`);
ok.push(`queue items: ${ids.size}`);

console.log(ok.map((s) => `  ok  ${s}`).join("\n"));
if (fail.length) {
  console.log(fail.map((s) => `  FAIL ${s}`).join("\n"));
  console.log(`RESULT: ${fail.length} FAILED, ${ok.length} passed`);
  process.exit(1);
}
console.log(`RESULT: ALL PASS (${ok.length} checks)`);
