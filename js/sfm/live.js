// While pictures are being taken: does each new one fit the ones before? Better to
// know at once than after minutes of calculation. Runs in a worker of its own and
// remembers the pictures it has seen.
import { boundingBox } from '../segment.js';
import { signedDistance } from '../calibrate.js';
import { findSpots } from './arrange.js';
import { compare, largest, match } from './match.js';

const LIMIT = 2.5; // pixels a match may be off
const RECENT = 3; // compared with so many pictures before it
const ALIKE = 6; // and with those earlier ones that look most alike

let seen = [];

// photo: { width, height, mask, hand, rgba, fov }; restart: forget the earlier ones.
// Returns { spots, linked, around, connected, total }: spots on the object; whether it
// fits an earlier picture, and only thanks to the surroundings; how many hang together.
export function follow({ restart, width, height, mask, hand, rgba, fov }) {
  if (restart) seen = [];
  const known = hand ? mask.map((v, k) => (hand[k] ? 0 : v)) : mask;
  const box = boundingBox(known, width, height);
  if (!box) return null;
  const photo = { width, height, rgba, box, clear: signedDistance(known, width, height), tex: { x: 0, y: 0, scale: 1, width, height, rgba } };
  const lens = { focal: Math.max(width, height) / 2 / Math.tan((fov * Math.PI) / 360), cx: width / 2, cy: height / 2 };
  const now = { group: seen.length, own: { ...findSpots(photo), ...lens }, around: null, photo };
  // On the object first; if that is too plain, whatever stands around it may help.
  const around = (o) => (o.around ??= { ...findSpots({ ...o.photo, whole: true }), ...lens });
  let helped = false;
  const fits = (other) => {
    const links = (a, b, still) => compare({ photos: [a, b], pairs: [[0, 1]], limit: LIMIT, still }).length > 0;
    if (links(other.own, now.own, false)) return true;
    const fine = now.own.x.length < 150 && links(around(other), around(now), true);
    helped ||= fine;
    return fine;
  };
  now.quick = largest(now.own);
  // The latest ones and those that look most alike.
  const recent = seen.slice(-RECENT).reverse();
  const alike = seen.slice(0, -RECENT)
    .map((o) => ({ o, score: match(o.quick, now.quick).length }))
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, ALIKE)
    .map(({ o }) => o);
  const friends = [];
  // Those that already hang together with a friend tell nothing new.
  for (const o of [...recent, ...alike]) if (!friends.some((f) => f.group === o.group) && fits(o)) friends.push(o);
  const joined = new Set(friends.map((o) => o.group));
  for (const o of seen) if (joined.has(o.group)) o.group = now.group;
  const linked = friends.length > 0 || !seen.length;
  seen.push(now);
  // Whole pictures take up memory; only the latest are needed.
  if (seen.length > RECENT + 1) {
    const past = seen[seen.length - RECENT - 2];
    if (past.own.x.length < 150) around(past);
    past.photo = null;
    if (!past.around) past.around = past.own;
  }
  const sizes = new Map();
  for (const { group } of seen) sizes.set(group, (sizes.get(group) ?? 0) + 1);
  return { spots: now.own.x.length, linked, around: helped, connected: Math.max(...sizes.values()), total: seen.length };
}
