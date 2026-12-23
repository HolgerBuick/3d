// The calculation on the graphics chip must find what the processor finds, and whatever
// goes wrong there must not matter. Uses a chip made of software: this says nothing about
// speed. Usage: node test/gpu.mjs
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => assert.fail(e.message));
  page.on('console', (m) => /warn|error/.test(m.type()) && console.log(m.text().slice(0, 600)));
  await page.goto(address);
  const result = await page.evaluate(async () => {
    const [{ makeChip, withChip }, { small, suppose, settle, resized }, { plainPhotos }] = await Promise.all(['./js/sfm/gpu.js', './js/sfm/looks.js', './test/plain.js'].map((f) => import(new URL(f, location.href))));
    const photos = plainPhotos(12, 99);
    const views = photos.map((p) => small(p, 20));
    // Different numbers of photos, right and wrong suppositions.
    const jobs = [[9, 55, 24], [7, 30, -24], [12, 55, 11]].map(([n, height, turn]) => suppose({ views: views.slice(0, n), height, turn, steps: 8 })).map((job) => ({ ...job, wait: 3 }));
    const long = suppose({ views, height: 55, turn: 24, steps: 60 });
    const chip = await makeChip();
    if (!chip) return null;
    const off = (a, b) => ({
      error: Math.max(...a.errors.map((e, i) => Math.abs(e / b.errors[i] - 1))),
      turn: Math.max(...a.poses.map((p, i) => Math.max(...p.R.map((x, k) => Math.abs(x - b.poses[i].R[k]))))),
      place: Math.max(...a.poses.map((p, i) => Math.max(...p.t.map((x, k) => Math.abs(x - b.poses[i].t[k]))))),
      cells: a.fog.cells.reduce((s, x, i) => s + Math.abs(x - b.fog.cells[i]), 0) / a.fog.cells.length,
    });
    const compare = async (list) => {
      const start = performance.now();
      const mine = list.map((job) => settle(job));
      const middle = performance.now();
      const theirs = await chip.run(list);
      return { off: theirs.map((r, k) => off(r, mine[k])), errors: mine.map((m) => m.errors[0]), cpu: middle - start, gpu: performance.now() - middle };
    };
    const mean = ({ errors }) => errors.reduce((a, b) => a + b, 0) / errors.length;
    const first = await compare(jobs);
    // In the long run tiny differences grow, for the processor alone too: only the end counts.
    const far = mean((await chip.run([long]))[0]) / mean(settle(long));
    // The fine ones at the end: other sizes.
    const [good] = [settle(jobs[0])];
    const sharp = photos.slice(0, 9).map((p) => small(p, 32));
    const last = await compare([{ fog: resized(good.fog, 28), views: sharp, poses: good.poses, steps: 8, samples: 40, wait: 0, pace: 0.006 }]);
    // Whatever goes wrong: the crew does the work, and the chip is not asked again.
    let asked = 0;
    const crew = { size: 4, run: async (name, list, tell, shared) => list.map(() => 'crew') };
    const wrong = { missing: async () => null, failing: async () => { asked++; throw new Error('no'); }, hanging: async () => ({ close() {}, run: () => (asked++, new Promise(() => {})) }), lying: async () => ({ close() {}, run: async (list) => (asked++, list.map(({ views, fog, poses }) => ({ fog, poses, errors: views.map(() => 1) }))) }) };
    const answers = {};
    for (const [name, make] of Object.entries(wrong)) {
      asked = 0;
      const said = [];
      const quick = withChip(crew, (s) => said.push(s), make, 2);
      const one = await quick.run('settle', [{ ...jobs[0], steps: 4 }]);
      const before = asked;
      const two = await quick.run('settle', [{ ...jobs[0], steps: 4 }]);
      answers[name] = { one, two, again: asked - before, said };
    }
    return { first, far, last, answers };
  });
  assert.ok(result, 'no graphics chip, not even one of software');
  console.log(JSON.stringify(result, (k, v) => (typeof v === 'number' ? +v.toPrecision(3) : v), 1));
  for (const o of [...result.first.off, ...result.last.off]) {
    assert.ok(o.error < 0.02, 'errors differ');
    assert.ok(o.turn < 0.04 && o.place < 0.04, 'cameras differ');
  }
  assert.ok(Math.abs(result.far - 1) < 0.05, 'the chip gets somewhere else in the end');
  for (const [name, a] of Object.entries(result.answers)) assert.ok(a.one[0] === 'crew' && a.two[0] === 'crew' && !a.again, name);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
