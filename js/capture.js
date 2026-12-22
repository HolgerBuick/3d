// Notices by itself when the object was turned and the hand is gone again.
const W = 64;
const H = 48;

export function watchForStillness(video, onStill) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let previous = null;
  let noise = 3; // what the camera shows as "motion" when nothing moves
  let moved = false;
  let calm = 0;
  let busy = false;

  const timer = setInterval(async () => {
    if (busy || !video.videoWidth) return;
    context.drawImage(video, 0, 0, W, H);
    const { data } = context.getImageData(0, 0, W, H);
    if (previous) {
      // Mean of the strongest 5% of changes: small moving parts count as well.
      const change = [];
      for (let i = 0; i < data.length; i += 4) {
        change.push(Math.abs(data[i] - previous[i]) + Math.abs(data[i + 1] - previous[i + 1]) + Math.abs(data[i + 2] - previous[i + 2]));
      }
      change.sort((a, b) => b - a);
      const top = Math.round(change.length * 0.05);
      const motion = change.slice(0, top).reduce((a, b) => a + b, 0) / top;
      if (motion > noise * 2 + 14) {
        moved = true;
        calm = 0;
      } else {
        noise = noise * 0.9 + Math.min(motion, 25) * 0.1;
        calm++;
      }
      if (moved && calm >= 7) {
        moved = false;
        calm = 0;
        busy = true;
        try {
          await onStill();
        } finally {
          busy = false;
          previous = null;
        }
        return;
      }
    }
    previous = data;
  }, 150);
  return () => clearInterval(timer);
}

let audio = null;
// Must first be called from a tap, otherwise phones keep the sound off.
export function beep(pitch = 880) {
  try {
    audio ??= new AudioContext();
    audio.resume();
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.2, audio.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.18);
    tone.connect(volume).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.2);
  } catch {
    // no sound, no problem
  }
  navigator.vibrate?.(40);
}
