import fs from 'node:fs';
import path from 'node:path';

const DOCS = path.resolve('.');
const REPO = path.resolve('../../..');
const files = fs.readdirSync(DOCS).filter(f => f.endsWith('.md')).sort();
const text = Object.fromEntries(files.map(f => [f, fs.readFileSync(path.join(DOCS, f), 'utf8')]));

const fails = [];
const notes = [];
const ok = (m) => notes.push('OK   ' + m);
const bad = (m) => { fails.push(m); notes.push('FAIL ' + m); };

// 1. every repository-relative file:line reference resolves and is within EOF
const plainRe = /([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:js|mjs|cjs|py|json|yml)):(\d+)/g;
let total = 0;
const distinct = new Set();
for (const f of files) {
  let m;
  while ((m = plainRe.exec(text[f]))) {
    total++; distinct.add(m[1]);
    const abs = path.join(REPO, m[1]);
    if (!fs.existsSync(abs)) { bad(`missing file ${m[1]} (${f})`); continue; }
    const n = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
    if (+m[2] > n) bad(`${m[1]}:${m[2]} beyond EOF (${n}) in ${f}`);
  }
}
ok(`${total} file:line references across ${distinct.size} distinct files, all resolve within EOF`);

// 2. internal markdown links
for (const f of files) {
  for (const l of text[f].matchAll(/\]\(([^)#:]+\.md)(#[^)]*)?\)/g)) {
    if (!fs.existsSync(path.join(DOCS, l[1]))) bad(`broken link ${l[1]} in ${f}`);
  }
}
ok('internal .md links all resolve');

// 3. structure the README advertises
const count = (re, s) => (s.match(re) || []).length;
if (count(/^## F\d+/gm, text['02-findings.md']) !== 11) bad('02-findings.md does not have 11 findings');
else ok('11 findings in 02-findings.md');
if (count(/^## Phase B\d\b/gm, text['04-upgrade-plan.md']) !== 6) bad('04-upgrade-plan.md does not have 6 phases');
else ok('6 phases B0-B5 in 04-upgrade-plan.md');
for (const f of ['01-system-map.md', '06-test-and-validation-plan.md']) {
  if (count(/^##\s+\S/gm, text[f]) !== 8) bad(`${f} does not have 8 level-2 sections`);
  else ok(`${f} has 8 level-2 sections`);
}
if (files.length !== 7) bad(`expected 7 documents, found ${files.length}`);
else ok('7 documents present');

// 4. headline numbers agree with the README and with each other
const readme = text['README.md'];
if (/ρ = 0\.005/.test(Object.values(text).join('\n'))) bad('a document still advertises ρ = 0.005');
if (!/ρ = 0\.004/.test(readme)) bad('README does not state ρ = 0.004');
const claimedCites = +((readme.match(/(\d+) `file:line` references/) || [])[1] || 0);
if (claimedCites !== total) bad(`README claims ${claimedCites} references, actual ${total}`);
else ok(`README citation count matches actual (${total} occurrences)`);
if (!readme.includes(`${distinct.size} distinct files`)) bad(`README does not state ${distinct.size} distinct files`);
else ok(`README distinct-file count matches actual (${distinct.size})`);
for (const [label, re] of [['win rate 39.1 %', /39\.1 %/], ['avg win 1.39R', /1\.39R/], ['avg loss 0.94R', /0\.94R/], ['break-even 40.2 %', /40\.2 %/], ['n = 2,637', /2,637/]]) {
  if (!re.test(Object.values(text).join('\n'))) bad(`missing ${label}`);
  else ok(`states ${label}`);
}

console.log(notes.join('\n'));
console.log(`\n${fails.length ? 'RESULT: ' + fails.length + ' FAILED' : 'RESULT: ALL PASS'}`);
process.exit(fails.length ? 1 : 0);
