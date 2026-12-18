// Checks every colour combination of the Wada design against the contrast each of its uses needs,
// in both themes, and that the action colour is never also a data mark.
//   node tools/check-palettes.mjs
import { createRequire } from 'node:module';

const P = createRequire(import.meta.url)('../ui/wada/palettes.js');
let failed = 0;
for (const combo of P.COMBOS) {
  for (const [theme, gainLoss, marks] of [['light', 'plain'], ['dark', 'plain'], ['light', 'colour'], ['dark', 'colour']].flatMap((x) => P.PAIRS.map((p) => [...x, p.id]))) {
    const { tokens: t, checks, stepped } = P.derive(combo, theme, gainLoss, marks);
    const bad = checks.filter((c) => !c.ok).map((c) => `${c.what} ${c.ratio} (needs ${c.min})`);
    if ([t.m1, t.m2, t.m3].includes(t.solid)) bad.push('the action colour is also a data mark');
    failed += bad.length;
    const worst = checks.reduce((a, c) => (c.ratio / c.min < a.ratio / a.min ? c : a));
    if (t.m1 === t.m2) bad.push('the two marks are the same colour');
    console.log(`${combo.id} ${theme.padEnd(5)} ${gainLoss.padEnd(6)} ${marks.padEnd(15)} ${bad.length ? 'FAIL  ' + bad.join('; ') : `ok    tightest: ${worst.what} ${worst.ratio} of ${worst.min}`}${stepped.length ? `   [${stepped.length} stepped]` : ''}`);
  }
}
console.log(failed ? `\n${failed} problem(s).` : '\nEvery combination passes in both themes, with gain and loss plain and coloured, with every pair of allocation colours.');
process.exit(failed ? 1 : 0);
