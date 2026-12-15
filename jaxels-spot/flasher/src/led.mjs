// The logo's display: each cell three subpixel bars (red dark, green and blue lit), with a bloom. Only lit cells are
// drawn, so the words sit on the page's own black.

export function ledText(canvas, text, cell, { flip = 1, seed = 3 } = {}) {
  const size = 13, font = `800 ${size}px "Segoe UI", system-ui, sans-serif`;
  const t = document.createElement('canvas'), tc = t.getContext('2d');
  tc.font = font; const w = Math.max(1, Math.ceil(tc.measureText(text).width) + 2); t.width = w; t.height = size + 4;
  tc.font = font; tc.textBaseline = 'top'; tc.fillStyle = '#fff'; tc.fillText(text, 1, 1);
  const d = tc.getImageData(0, 0, w, size + 4).data; let y0 = size + 4, y1 = 0;
  for (let y = 0; y < size + 4; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 110) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  y0 = Math.max(0, y0 - 1); y1 = Math.min(size + 3, Math.max(y0, y1 + 1)); const H = y1 - y0 + 1, dpr = devicePixelRatio || 1;
  canvas.width = w * cell * dpr; canvas.height = H * cell * dpr; canvas.style.width = `${w * cell}px`; canvas.style.height = `${H * cell}px`;
  const c = canvas.getContext('2d'); c.scale(dpr, dpr);
  const pass = () => { for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) {
    const k = ((x * 31 + y * 17 + seed) % 97) / 97;
    if (!(d[((y + y0) * w + x) * 4 + 3] > 110 && k < flip)) continue;
    const X = x * cell, Y = y * cell, bw = cell * .22, bh = cell * .84, gap = cell / 3;
    c.fillStyle = '#1c0706'; c.fillRect(X + .5, Y + .7, bw, bh);
    c.globalAlpha = .8 + .2 * k; c.fillStyle = '#3cff9a'; c.fillRect(X + gap + .5, Y + .7, bw, bh);
    c.fillStyle = '#3aa0ff'; c.fillRect(X + 2 * gap + .5, Y + .7, bw, bh); c.globalAlpha = 1;
  } };
  c.clearRect(0, 0, w * cell, H * cell); pass(); c.filter = 'blur(4px)'; c.globalAlpha = .7; pass(); c.filter = 'none'; c.globalAlpha = 1;
}

/** A row of cells, lit up to part (0..1): the progress bar. Its unlit cells are the track. */
export function ledBar(canvas, part) {
  const cell = 9, cols = Math.max(10, Math.floor((canvas.clientWidth || 576) / cell)), dpr = devicePixelRatio || 1, c = canvas.getContext('2d');
  canvas.width = cols * cell * dpr; canvas.height = 14 * dpr; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, cols * cell, 14);
  for (let x = 0; x < cols; x++) {
    const on = x / cols < part, X = x * cell, gap = cell / 3;
    c.fillStyle = '#1c0706'; c.fillRect(X + .5, 1, cell * .22, 12);
    c.fillStyle = on ? '#3cff9a' : '#07180f'; c.fillRect(X + gap + .5, 1, cell * .22, 12);
    c.fillStyle = on ? '#3aa0ff' : '#070f1d'; c.fillRect(X + 2 * gap + .5, 1, cell * .22, 12);
  }
}
