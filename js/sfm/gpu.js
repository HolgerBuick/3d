// settle() from looks.js on the graphics chip, many jobs at once (WebGPU). Each ray of
// each picture is one thread there. Not every phone or browser offers this, and drivers
// have faults: the chip first has to show that it finds the same as the processor, and
// sooner. Whenever something goes wrong the processor does the work.
import { settle } from './looks.js';

const FINE = 2 ** 26; // threads can only add up whole numbers: slopes for the cells times this
const ROUGH = 2 ** 20; // the same for the cameras and errors
const SPAN = 100; // milliseconds of work at a time, or the screen would freeze
const LINE = 256; // bytes per step in the list of steps, as WebGPU wants it

// Must do the same as compareLooks(), smooth() and descent() in looks.js.
const code = ({ side, size, samples }) => /* wgsl */ `
struct Step { aside: vec2f, bm: f32, bv: f32, cm: f32, cv: f32, pace: f32, moves: f32 }
struct Camera { r0: vec4f, r1: vec4f, r2: vec4f, t: vec4f, look: vec4f } // rows of R; look: cx, cy, step, job
struct Memory { m: vec4f, v: vec4f }
@group(0) @binding(0) var<uniform> now: Step;
@group(0) @binding(1) var<storage, read> cells: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> slope: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read> photos: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> cameras: array<Camera>;
@group(0) @binding(5) var<storage, read_write> turns: array<atomic<i32>>; // 7 each, the last is the error
@group(0) @binding(6) var<storage, read_write> next: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> memory: array<Memory>;
@group(0) @binding(8) var<storage, read> counts: array<f32>; // photos per job
@group(0) @binding(9) var<storage, read_write> swing: array<vec2f>; // memory of the cameras

const SIDE = ${side}u;
const LAYER = ${side * side}u;
const ALL = ${side ** 3}u;
const SIZE = ${size}u;
const HALF = ${side / 2}f;
const LAST = ${side - 1.001}f;
const REACH = 1.3f;
const GAP = ${(2.6 / samples).toFixed(9)}f;
const THICK = ${(20 * (2.6 / samples)).toFixed(9)}f;
const SHARE = ${(1 / (size * size)).toFixed(9)}f;
const MOST = ${samples + 1}u;

fn corners(X: vec3f, base: u32, c: ptr<function, array<vec4f, 8>>, w: ptr<function, array<f32, 8>>) -> u32 {
  let x = vec3u(X);
  let f = X - vec3f(x);
  let e = 1 - f;
  let i = base + (x.z * SIDE + x.y) * SIDE + x.x;
  *c = array<vec4f, 8>(cells[i], cells[i + 1], cells[i + SIDE], cells[i + SIDE + 1], cells[i + LAYER], cells[i + LAYER + 1], cells[i + LAYER + SIDE], cells[i + LAYER + SIDE + 1]);
  *w = array<f32, 8>(e.x * e.y * e.z, f.x * e.y * e.z, e.x * f.y * e.z, f.x * f.y * e.z, e.x * e.y * f.z, f.x * e.y * f.z, e.x * f.y * f.z, f.x * f.y * f.z);
  return i;
}

fn give(i: u32, g: vec4f, all: bool) {
  atomicAdd(&slope[i * 4], i32(round(g.x * ${FINE}f)));
  if (all) {
    atomicAdd(&slope[i * 4 + 1], i32(round(g.y * ${FINE}f)));
    atomicAdd(&slope[i * 4 + 2], i32(round(g.z * ${FINE}f)));
    atomicAdd(&slope[i * 4 + 3], i32(round(g.w * ${FINE}f)));
  }
}

@compute @workgroup_size(64) fn look(@builtin(global_invocation_id) id: vec3u) {
  let p = id.y * ${64 * 1024}u + id.x;
  if (p >= arrayLength(&photos)) { return; }
  let which = p / (SIZE * SIZE);
  let q = p % (SIZE * SIZE);
  let cam = cameras[which];
  let base = u32(cam.look.w) * ALL;
  let ray = vec3f(cam.look.xy + (vec2f(vec2u(q % SIZE, q / SIZE)) + 0.5 - f32(SIZE) / 2 + now.aside) * cam.look.z, 1);
  let R = mat3x3f(cam.r0.xyz, cam.r1.xyz, cam.r2.xyz); // its columns are the rows: R * v turns back
  let t = cam.t.xyz;
  let o = (1 - R * t) * HALF - 0.5;
  let d = R * ray * HALF;
  let from0 = t.z - REACH + 0.5 * GAP;
  let a = -o / d;
  let b = (LAST - o) / d;
  let lo = min(a, b);
  let hi = max(a, b);
  let near = max(max(from0, lo.x), max(lo.y, lo.z));
  let far = min(min(t.z + REACH, hi.x), min(hi.y, hi.z));

  var c: array<vec4f, 8>;
  var w: array<f32, 8>;
  var value: array<vec4f, MOST>;
  var part: array<vec3f, MOST>; // weight, what gets through, where
  var n = 0u;
  var through = 1f;
  var seen = vec4f();
  var z = from0 + ceil((near - from0) / GAP) * GAP;
  for (; z < far && through > 0.01 && n < MOST; z += GAP) {
    let X = o + d * z;
    if (any(X < vec3f(0)) || any(X >= vec3f(LAST))) { continue; }
    corners(X, base, &c, &w);
    let v = c[0] * w[0] + c[1] * w[1] + c[2] * w[2] + c[3] * w[3] + c[4] * w[4] + c[5] * w[5] + c[6] * w[6] + c[7] * w[7];
    if (v.x < -7) { continue; }
    let stop = 1 - exp(-log(1 + exp(min(v.x, 60))) * THICK);
    let weight = through * stop;
    through *= 1 - stop;
    value[n] = v;
    part[n] = vec3f(weight, through, z);
    seen += weight * vec4f(1, v.yzw);
    n++;
  }
  let off = seen - photos[p];
  let error = SHARE * (off.x * off.x + 0.5 * (abs(off.y) + abs(off.z) + abs(off.w)));
  atomicAdd(&turns[which * 7 + 6], i32(round(error * ${ROUGH}f)));
  if (n == 0) { return; }
  let need = vec4f(2 * SHARE * off.x, 0.5 * SHARE * clamp(off.yzw * 50, vec3f(-1), vec3f(1)));
  var behind = 0f;
  var spin = vec3f();
  var shift = vec3f();
  for (var k = n; k > 0; k--) {
    let v = value[k - 1];
    let one = part[k - 1];
    let dw = dot(need, vec4f(1, v.yzw));
    let ds = (one.y * dw - behind) * THICK / (1 + exp(-v.x));
    behind += one.x * dw;
    let all = one.x >= 1e-4;
    let g = vec4f(ds, select(vec3f(), one.x * need.yzw, all));
    let i = corners(o + d * one.z, base, &c, &w);
    give(i, g * w[0], all);
    give(i + 1, g * w[1], all);
    give(i + SIDE, g * w[2], all);
    give(i + SIDE + 1, g * w[3], all);
    give(i + LAYER, g * w[4], all);
    give(i + LAYER + 1, g * w[5], all);
    give(i + LAYER + SIDE, g * w[6], all);
    give(i + LAYER + SIDE + 1, g * w[7], all);
    if (now.moves == 0) { continue; }
    let f = fract(o + d * one.z);
    let e = 1 - f;
    let gx = dot(g, (c[1] - c[0]) * e.y * e.z + (c[3] - c[2]) * f.y * e.z + (c[5] - c[4]) * e.y * f.z + (c[7] - c[6]) * f.y * f.z);
    let gy = dot(g, (c[2] - c[0]) * e.x * e.z + (c[3] - c[1]) * f.x * e.z + (c[6] - c[4]) * e.x * f.z + (c[7] - c[5]) * f.x * f.z);
    let gz = dot(g, (c[4] - c[0]) * e.x * e.y + (c[5] - c[1]) * f.x * e.y + (c[6] - c[2]) * e.x * f.y + (c[7] - c[3]) * f.x * f.y);
    let push = vec3f(gx, gy, gz) * R * HALF;
    spin -= cross(ray * one.z - t, push);
    shift -= push;
  }
  for (var k = 0u; k < 3; k++) {
    atomicAdd(&turns[which * 7 + k], i32(round(clamp(spin[k], -9, 9) * ${ROUGH}f)));
    atomicAdd(&turns[which * 7 + 3 + k], i32(round(clamp(shift[k], -9, 9) * ${ROUGH}f)));
  }
}

fn solid(x: f32) -> f32 { return 1 / (1 + exp(-x)); }

@compute @workgroup_size(64) fn change(@builtin(global_invocation_id) id: vec3u) {
  let i = id.y * ${64 * 1024}u + id.x;
  if (i >= arrayLength(&cells)) { return; }
  let me = cells[i];
  let job = i / ALL;
  let own = i % ALL;
  let at = vec3u(own % SIDE, (own / SIDE) % SIDE, own / LAYER);
  let p = solid(me.x);
  var g = vec4f();
  for (var k = 0u; k < 6; k++) {
    let axis = k / 2;
    let up = (k & 1) == 1;
    if ((up && at[axis] + 1 >= SIDE) || (!up && at[axis] == 0)) { continue; }
    let stride = select(select(LAYER, SIDE, axis == 1), 1u, axis == 0);
    let other = cells[select(i - stride, i + stride, up)];
    let q = solid(other.x);
    let e = clamp((vec4f(1, me.yzw) * p - vec4f(1, other.yzw) * q) * 50, vec4f(-1), vec4f(1));
    g += vec4f(dot(e, vec4f(1, me.yzw)) * p * (1 - p), e.yzw * p);
  }
  g *= ${(0.02 / (side ** 3 * 4)).toExponential(9)}f;
  for (var k = 0u; k < 4; k++) { g[k] += f32(atomicExchange(&slope[i * 4 + k], 0)) / ${FINE}f / counts[job]; }
  let old = memory[i];
  let m = 0.9 * old.m + 0.1 * g;
  let v = 0.98 * old.v + 0.02 * g * g;
  memory[i] = Memory(m, v);
  next[i] = me - 0.15 * (m / (1 - now.bm)) / (sqrt(v / (1 - now.bv)) + 1e-8);
}

@compute @workgroup_size(1) fn steer(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  var cam = cameras[i];
  cam.t.w = f32(atomicExchange(&turns[i * 7 + 6], 0)) / ${ROUGH}f; // the error, to be read at the end
  var d: array<f32, 6>;
  for (var k = 0u; k < 6; k++) {
    var g = f32(atomicExchange(&turns[i * 7 + k], 0)) / ${ROUGH}f;
    if (now.moves == 0) { continue; }
    if (k == 5) { g *= cam.t.z; }
    let old = swing[i * 6 + k];
    let m = 0.9 * old.x + 0.1 * g;
    let v = 0.98 * old.y + 0.02 * g * g;
    swing[i * 6 + k] = vec2f(m, v);
    d[k] = select(0.6f, 2f, k < 3) * -now.pace * (m / (1 - now.cm)) / (sqrt(v / (1 - now.cv)) + 1e-8);
  }
  if (now.moves != 0) {
    let turn = vec3f(d[0], d[1], d[2]);
    let angle = length(turn);
    if (angle > 1e-9) {
      let axis = turn / angle;
      let s = sin(angle);
      let c = cos(angle);
      // Rodrigues, for every column of R.
      let R = transpose(mat3x3f(cam.r0.xyz, cam.r1.xyz, cam.r2.xyz));
      var out: mat3x3f;
      for (var k = 0u; k < 3; k++) { out[k] = R[k] * c + cross(axis, R[k]) * s + axis * dot(axis, R[k]) * (1 - c); }
      let rows = transpose(out);
      cam.r0 = vec4f(rows[0], 0);
      cam.r1 = vec4f(rows[1], 0);
      cam.r2 = vec4f(rows[2], 0);
    }
    cam.t = vec4f(cam.t.x + d[3], cam.t.y + d[4], cam.t.z * exp(d[5]), cam.t.w);
  }
  cameras[i] = cam;
}`;

// The chip, ready to work, or null. run(jobs, tell) does what settle() does for each of
// the jobs; they have the same steps, samples, wait and pace, and pictures of one size.
export async function makeChip() {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  let broken = null;
  device.lost.then((info) => (broken = new Error(`graphics chip lost: ${info.message}`)));
  device.onuncapturederror = ({ error }) => (broken = error);
  const known = new Map(); // programs by the sizes they were made for

  const B = GPUBufferUsage;
  async function program(sizes) {
    const key = JSON.stringify(sizes);
    if (!known.has(key)) {
      const module = device.createShaderModule({ code: code(sizes) });
      const kinds = ['uniform', 'read-only-storage', 'storage', 'read-only-storage', 'storage', 'storage', 'storage', 'storage', 'read-only-storage', 'storage'];
      // Only what each part needs: phones allow eight lists at a time.
      const make = async (entryPoint, needs) => {
        const layout = device.createBindGroupLayout({ entries: needs.map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: kinds[binding], hasDynamicOffset: binding === 0 } })) });
        const pipeline = await device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint } });
        return { pipeline, group: (buffers) => device.createBindGroup({ layout, entries: needs.map((binding) => ({ binding, resource: binding === 0 ? { buffer: buffers[0], size: 32 } : { buffer: buffers[binding] } })) }) };
      };
      known.set(key, await Promise.all([make('look', [0, 1, 2, 3, 4, 5]), make('change', [0, 1, 2, 6, 7, 8]), make('steer', [0, 4, 5, 9])]));
    }
    return known.get(key);
  }

  async function run(jobs, tell = () => {}, patience = 30) {
    const { steps, samples, wait = 15, pace = 0.02 } = jobs[0];
    const { side } = jobs[0].fog;
    const { size } = jobs[0].views[0];
    const [look, change, steer] = await program({ side, size, samples });
    const slots = jobs.flatMap(({ views, poses }, job) => views.map((view, k) => ({ view, pose: poses[k], job })));
    const many = side ** 3 * jobs.length;

    const cells = new Float32Array(many * 4);
    jobs.forEach(({ fog }, k) => cells.set(fog.cells, k * side ** 3 * 4));
    const photos = new Float32Array(slots.length * size * size * 4);
    const cameras = new Float32Array(slots.length * 20);
    slots.forEach(({ view, pose: { R, t }, job }, k) => {
      const from = k * size * size * 4;
      for (let p = 0; p < size * size; p++) photos.set([view.on[p], view.colour[p * 3], view.colour[p * 3 + 1], view.colour[p * 3 + 2]], from + p * 4);
      cameras.set([R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, ...t, 0, view.cx, view.cy, view.step, job], k * 20);
    });
    const list = new ArrayBuffer(steps * LINE);
    for (let k = 0; k < steps; k++) {
      const aside = k === steps - 1 ? [0, 0] : [((k % 3) - 1) / 3, (((k / 3) | 0) % 3 - 1) / 3];
      const turned = Math.max(1, k - wait + 1);
      new Float32Array(list, k * LINE, 8).set([...aside, 0.9 ** (k + 1), 0.98 ** (k + 1), 0.9 ** turned, 0.98 ** turned, pace * Math.min(1, (2 * (steps - k)) / steps), k < wait ? 0 : 1]);
    }

    const made = [];
    const buffer = (bytes, usage, data) => {
      const b = device.createBuffer({ size: bytes, usage: usage | B.COPY_DST });
      made.push(b);
      if (data) device.queue.writeBuffer(b, 0, data);
      return b;
    };
    try {
      const [one, two] = [buffer(cells.byteLength, B.STORAGE | B.COPY_SRC, cells), buffer(cells.byteLength, B.STORAGE | B.COPY_SRC)];
      const buffers = [
        buffer(list.byteLength, B.UNIFORM, list), one, buffer(many * 16, B.STORAGE), buffer(photos.byteLength, B.STORAGE, photos), buffer(cameras.byteLength, B.STORAGE | B.COPY_SRC, cameras),
        buffer(slots.length * 28, B.STORAGE), two, buffer(many * 32, B.STORAGE), buffer(jobs.length * 4, B.STORAGE, Float32Array.from(jobs, (j) => j.views.length)), buffer(slots.length * 48, B.STORAGE),
      ];
      const swapped = buffers.with(1, two).with(6, one);
      const groups = [buffers, swapped].map((list) => [look, change, steer].map((part) => part.group(list)));
      // Up to 1024 groups of 64 threads in a row, then the next row.
      const spread = (n) => [Math.min(1024, Math.ceil(n / 64)), Math.ceil(n / 65536)];
      let share = 1;
      for (let k = 0; k < steps; ) {
        const until = Math.min(steps, k + share);
        const start = performance.now();
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        for (let s = k; s < until; s++) {
          [look, change, steer].forEach(({ pipeline }, part) => {
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, groups[s % 2][part], [s * LINE]);
            if (part === 2) pass.dispatchWorkgroups(slots.length);
            else pass.dispatchWorkgroups(...spread(part ? many : slots.length * size * size));
          });
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
        await soon(device.queue.onSubmittedWorkDone(), patience);
        if (broken) throw broken;
        const took = (performance.now() - start) / (until - k);
        share = Math.max(1, Math.min(2 * share, Math.floor(SPAN / Math.max(0.1, took))));
        k = until;
        tell(k / steps);
      }
      const last = steps % 2 ? two : one;
      const out = buffer(cells.byteLength + cameras.byteLength, B.MAP_READ);
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(last, 0, out, 0, cells.byteLength);
      encoder.copyBufferToBuffer(buffers[4], 0, out, cells.byteLength, cameras.byteLength);
      device.queue.submit([encoder.finish()]);
      await soon(out.mapAsync(GPUMapMode.READ), patience);
      if (broken) throw broken;
      const all = new Float32Array(out.getMappedRange().slice(0));
      if (!all.every(Number.isFinite)) throw new Error('graphics chip returned nonsense');
      let slot = 0;
      return jobs.map(({ views }, job) => {
        const poses = [];
        const errors = [];
        for (let k = 0; k < views.length; k++, slot++) {
          const c = all.subarray(cells.length + slot * 20, cells.length + slot * 20 + 20);
          poses.push({ R: [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => c[i]), t: [c[12], c[13], c[14]] });
          errors.push(c[15]);
        }
        return { fog: { side, cells: all.slice(job * side ** 3 * 4, (job + 1) * side ** 3 * 4) }, poses, errors };
      });
    } finally {
      for (const b of made) b.destroy();
    }
  }
  return { run, close: () => device.destroy() };
}

// Does it find what the processor finds, and is it worth it? helpers: how many
// processors would share the work otherwise.
async function trusty(chip, job, helpers) {
  const short = { ...job, steps: 10, wait: 3 };
  const time = async (work) => {
    const start = performance.now();
    const result = await work();
    return [result, performance.now() - start];
  };
  const [[mine], alone] = await time(() => [settle(short)]);
  const many = Array(12).fill(short);
  await chip.run(many.slice(0, 1)); // getting ready does not count
  const [theirs, together] = await time(() => chip.run(many));
  const mean = ({ errors }) => errors.reduce((a, b) => a + b, 0) / errors.length;
  const off = Math.max(...theirs.map((r) => Math.abs(mean(r) / mean(mine) - 1)));
  const gain = (alone * many.length) / helpers / together;
  return { ok: off < 0.03 && gain > 1.2, off, gain };
}

// Some drivers simply never answer.
function soon(promise, seconds) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('graphics chip does not answer')), seconds * 1000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// A crew that has the graphics chip do what it is good at. tell({ ok, off, gain }): how the
// comparison went, or { problem }. patience: seconds without any progress.
export function withChip(crew, tell = () => {}, make = makeChip, patience = 30) {
  let chip; // undefined: not looked for yet, null: does not help
  const give = (problem) => {
    chip?.close();
    chip = null;
    tell({ problem: String(problem?.message ?? problem) });
  };
  return {
    ...crew,
    async run(name, jobs, progress = () => {}, shared = {}) {
      if (name !== 'settle' || chip === null) return crew.run(name, jobs, progress, shared);
      const whole = jobs.map((job) => ({ ...shared, ...job }));
      try {
        if (chip === undefined) {
          chip = await soon(make(), patience);
          if (chip) {
            const found = await soon(trusty(chip, whole[0], crew.size), patience);
            tell(found);
            if (!found.ok) {
              chip.close();
              chip = null;
            }
          }
        }
        if (chip) return await chip.run(whole, progress, patience);
      } catch (error) {
        give(error);
      }
      return crew.run(name, jobs, progress, shared);
    },
    close() {
      chip?.close();
      chip = undefined;
    },
  };
}
