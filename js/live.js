// Tells while pictures are being taken whether they will do. See sfm/live.js.
const PLAIN = 130; // fewer spots than this are too little pattern
const WAITING = 2; // on slow phones pictures are left out rather than piled up

// say({ text, state, alarm }): state 'good' | 'poor'; alarm: something just went wrong.
export function watchLinks(say) {
  let worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const queue = [];
  const news = [];
  let busy = false;
  let first = true;
  let gap = false; // pictures were left out before this one
  let lost = 0; // pictures in a row that do not fit

  const stop = () => {
    worker?.terminate();
    worker = null;
  };
  // This is only an extra: if it fails, taking pictures goes on.
  worker.onerror = (event) => (event.preventDefault(), stop());
  worker.onmessage = ({ data }) => {
    if (data.error) return stop();
    if (!('done' in data)) return;
    busy = false;
    if (data.done) report(data.done);
    next();
  };

  function next() {
    if (busy || !queue.length || !worker) return;
    busy = true;
    const { width, height, mask, hand, rgba, fov, late } = queue.shift();
    gap = late;
    worker.postMessage({ name: 'follow', job: { restart: first, width, height, mask, hand, rgba, fov } });
    first = false;
  }

  function report(result) {
    news.push(result);
    const { linked, connected, total } = result;
    lost = linked || gap ? 0 : lost + 1;
    const spots = news.map((r) => r.spots).sort((a, b) => a - b)[news.length >> 1];
    const helped = news.filter((r) => r.around).length;
    if (total >= 4 && spots < PLAIN && helped < (total - 1) / 2) {
      say({ state: 'poor', alarm: total === 4, text: 'Zu wenig Muster, so klappt es wahrscheinlich nicht. Besser: auf eine bunte Zeitung stellen, stehen lassen und langsam darum herumgehen.' });
    } else if (lost) {
      say({ state: 'poor', alarm: lost === 2, text: 'Das letzte Bild passt nicht zu den vorigen. Drehe ein Stück zurück und dann langsamer.' });
    } else if (total > 1) {
      // Early pictures often find their place only later.
      const poor = total >= 8 && connected < total * 0.6;
      say({ state: poor ? 'poor' : 'good', alarm: false, text: `${connected} von ${total} geprüften Bildern hängen schon zusammen.${poor ? ' Zeige die Seiten noch einmal, langsamer.' : ''}` });
    }
  }

  return {
    // photo: { width, height, mask, hand, rgba, fov }
    add(photo) {
      if (queue.length >= WAITING) {
        queue.shift();
        queue[0].late = true;
      }
      queue.push({ ...photo, late: false });
      next();
    },
    stop,
  };
}
