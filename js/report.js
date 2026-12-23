// One picture that shows all photos with the recognised object and what came out,
// so that somebody else can see what went wrong.
const WIDTH = 1920;
const COLUMNS = 6;

// photos: [{ width, height, rgba, mask, hand, number }]; dropped: numbers of photos
// that were not used; lines: text to go with it. Returns a canvas.
export function overview(photos, dropped, lines) {
  const w = Math.floor(WIDTH / COLUMNS);
  const tall = Math.max(...photos.map((p) => p.height / p.width));
  const h = Math.ceil(w * Math.min(tall, 1.4));
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.font = '26px sans-serif';
  const text = lines.flatMap((line) => wrap(context, line));
  canvas.width = WIDTH;
  canvas.height = Math.ceil(photos.length / COLUMNS) * h + 34 * (text.length + 1);
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const small = document.createElement('canvas');
  photos.forEach(({ width, height, rgba, mask, hand, number }, k) => {
    const data = new Uint8ClampedArray(rgba);
    for (let i = 0; i < mask.length; i++) {
      if (hand?.[i]) data[i * 4] = 255; // hands red
      else if (!mask[i]) for (let c = 0; c < 3; c++) data[i * 4 + c] *= 0.45;
    }
    small.width = width;
    small.height = height;
    small.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    const scale = Math.min((w - 6) / width, (h - 6) / height);
    const [x, y] = [(k % COLUMNS) * w, Math.floor(k / COLUMNS) * h];
    context.drawImage(small, x + 3, y + 3, width * scale, height * scale);
    const poor = dropped.includes(number);
    context.fillStyle = poor ? '#d11' : '#080';
    context.fillRect(x + 3, y + 3, 64, 36);
    context.fillStyle = 'white';
    context.font = 'bold 26px sans-serif';
    context.fillText(`${number}${poor ? '✗' : ''}`, x + 9, y + 30);
  });
  context.fillStyle = 'black';
  context.font = '26px sans-serif';
  text.forEach((line, k) => context.fillText(line, 12, canvas.height - 34 * (text.length - k) + 6));
  return canvas;
}

function wrap(context, line) {
  const rows = [''];
  for (const word of line.split(/(?<=[ ,])/)) {
    if (context.measureText(rows.at(-1) + word).width > WIDTH - 24) rows.push('');
    rows[rows.length - 1] += word;
  }
  return rows;
}
