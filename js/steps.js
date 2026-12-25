// The steps on the way to a model, how far along they are and how long the rest will
// take. No display here, see app.js.

// seconds: [for each photo, in any case]; only the proportions matter, they are those
// of a real phone. How fast this one is gets measured.
const STEPS = {
  find: ['Gegenstand auf den Fotos suchen', 1.4, 1],
  spots: ['Markante Stellen suchen', 0.22, 0.5],
  compare: ['Fotos miteinander vergleichen', 0.12, 0],
  places: ['Blickwinkel jedes Fotos berechnen', 0.6, 3],
  slanted: ['Übrige Fotos genauer untersuchen', 0.8, 1],
  around: ['Zweiter Versuch mit der Umgebung', 0.4, 1],
  looks: ['Form aus Umrissen und Farben ableiten', 0.4, 4],
  outlines: ['Umrisse mit allen Fotos prüfen', 0.4, 0],
  table: ['Standfläche suchen', 0.1, 2],
  plate: ['Drehung auf dem Teller berechnen', 0.15, 1],
  shape: ['Form berechnen', 0.03, 1.5],
  depth: ['Vertiefungen messen', 0.2, 0.5],
  surface: ['Fotos auf die Form auftragen', 0.05, 3],
  save: ['Modell fertigstellen', 0, 1],
};
const FREE = ['spots', 'compare', 'places']; // always come together
const SPEED = 'speed'; // where the measured speed is kept

// Whether these photos may be one full turn on a plate. round: see reconstruct.js.
export const maybePlate = ({ photos, free }) => !free && photos.length >= 8 && photos.every((p) => p.width === photos[0].width && p.height === photos[0].height);

// The steps that find out from where the photos were taken.
export const waysFor = (rounds) => (rounds.every(maybePlate) ? ['plate'] : FREE);

// names: the steps to expect, others are added when they turn out to be necessary.
export function plan(names, photos, now = () => performance.now() / 1000) {
  const steps = names.map((name) => ({ name, part: 0, state: 'open', took: 0 }));
  const cost = ({ name }) => STEPS[name][1] * photos + STEPS[name][2];
  const before = Number(globalThis.localStorage?.getItem(SPEED)) || 0;
  const start = now();
  let since = start;
  let current = null;
  let shown = 0;
  let worked = 0; // expected seconds of what is done
  let speed = before || 2;

  function close(step, state) {
    step.state = state;
    step.took = now() - since;
    if (state === 'done') worked += cost(step);
    since = now();
  }
  const done = () => worked + (current ? cost(current) * current.part : 0);
  return {
    steps,
    title: (step) => STEPS[step.name][0],
    // Step `name` is done to `part` (0..1). Steps never go back.
    tell(name, part) {
      let step = steps.find((s) => s.name === name);
      if (!step) {
        const missing = name === FREE[0] ? FREE : [name];
        steps.splice(steps.indexOf(current) + 1, 0, ...missing.map((n) => ({ name: n, part: 0, state: 'open', took: 0 })));
        step = steps.find((s) => s.name === name);
      }
      if (step.state === 'done') return;
      if (step !== current) {
        if (current) close(current, 'done');
        // Whatever was left out on the way was not necessary.
        for (let k = steps.indexOf(step) - 1; k >= 0; k--) if (steps[k].state === 'open') steps.splice(k, 1);
        current = step;
        step.state = 'now';
      }
      step.part = Math.max(step.part, Math.min(1, part));
    },
    // More is known now: these steps follow the current one.
    expect(next) {
      steps.splice(steps.indexOf(current) + 1, Infinity, ...next.map((name) => ({ name, part: 0, state: 'open', took: 0 })));
    },
    end(state) {
      if (current) close(current, state);
      if (state === 'done' && now() - start > 3) globalThis.localStorage?.setItem(SPEED, String((now() - start) / Math.max(1, worked)));
      current = null;
    },
    get current() {
      return current;
    },
    get elapsed() {
      return now() - start;
    },
    // Share of everything; it never shrinks, even if steps are added.
    get share() {
      const total = steps.reduce((sum, s) => sum + cost(s), 0);
      shown = Math.max(shown, Math.min(0.99, done() / total));
      return shown;
    },
    // Seconds left, or null as long as that would be a mere guess.
    get left() {
      const ready = done();
      if (!before && ready < 6) return null;
      const measured = (now() - start) / Math.max(1, ready);
      const trust = Math.min(1, ready / 15);
      speed = trust * measured + (1 - trust) * (before || measured);
      return speed * (steps.reduce((sum, s) => sum + cost(s), 0) - ready);
    },
  };
}

export function duration(seconds) {
  if (seconds < 10) return 'ein paar Sekunden';
  if (seconds < 50) return `${Math.ceil(seconds / 10) * 10} Sekunden`;
  if (seconds < 90) return 'eine Minute';
  return `${Math.round(seconds / 60)} Minuten`;
}

export const NARROW = 50; // degrees; with less nothing can be said about the shape
const AROUND = 90; // unless the photos go this far around it, only from steeply above

// Taken all from above: the shape is known from its base, but not how high its parts are.
export const steep = ({ spread, turned = 0 }) => spread < NARROW && turned >= AROUND;
