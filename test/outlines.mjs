// Spoilt outlines (a part left out, table stuck to the thing, half of it missed):
// do all photos together put them right? Usage: node test/outlines.mjs
import assert from 'node:assert/strict';
import { carve } from '../js/carve.js';
import { consensus, contradicting } from '../js/consensus.js';
import { FAULTS, SPACE, THINGS, likeness, photograph, refresh, spoil } from './scenes.js';

const shape = (name, views) => likeness(name, carve(views, SPACE, 80, () => {}, Math.round(views.length * 0.06)));

for (const name of Object.keys(THINGS)) {
  const photos = photograph(name);
  const best = shape(name, spoil(photos.map((v) => ({ ...v })), 'none'));
  const line = [];
  for (const fault of FAULTS) {
    const views = spoil(photos.map((v) => ({ ...v })), fault);
    const before = shape(name, views);
    const odd = contradicting(views, SPACE);
    if (fault === 'none' || fault === 'loose') assert.ok(!odd, `${name}, ${fault}: seen as contradicting`);
    if (fault === 'half' || fault === 'mixed') assert.ok(odd, `${name}, ${fault}: contradiction not noticed`);
    const masks = consensus(views, SPACE);
    // White on a light table: colour cannot tell, so nothing may be claimed.
    assert.equal(!masks, name === 'white', `${name}, ${fault}: ${masks ? 'judged by colours that cannot tell' : 'given up'}`);
    masks?.forEach((mask, i) => Object.assign(views[i], { mask }));
    views.forEach(refresh);
    const after = shape(name, views);
    line.push(`${fault} ${before.toFixed(2)}→${after.toFixed(2)}`);
    assert.ok(after >= before - 0.06, `${name}, ${fault}: made worse, ${before} → ${after}`);
    if (name !== 'white') assert.ok(after >= best - 0.08, `${name}, ${fault}: ${after} instead of ${best}`);
  }
  console.log(`${name.padEnd(6)} ${line.join('  ')}`);
}
