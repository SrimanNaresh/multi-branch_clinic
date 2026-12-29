// Scan Bill: a page picture with its ruled table lines, boxes, dark heading bands and shadows taken out, so only
// the print is left for OCR (table lines close to the letters make Tesseract misread or skip whole rows).
// Pure functions on pixel data (no canvas / OCR) so they can be tested in Node (backend/test/billScan.test.js).

/** RGBA pixels → { ink: 1 where it is darker than the paper around it (so a shadow is not ink), tone: the page in
 *  grey with the paper evened out to white } */
export function inkMask(rgba, w, h) {
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i += 1) grey[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let row = 0;
    for (let x = 0; x < w; x += 1) { row += grey[y * w + x]; sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row; }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 100));
  const ink = new Uint8Array(w * h);
  const tone = new Uint8Array(w * h);
  // the paper's brightness (most of the page); a coloured heading band is far darker all around
  const hist = new Uint32Array(256);
  for (let i = 0; i < grey.length; i += 7) hist[grey[i]] += 1;
  let paper = 255;
  for (let seen = 0; paper > 0; paper -= 1) { seen += hist[paper]; if (seen * 7 >= grey.length * 0.4) break; }
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - r); const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - r); const x1 = Math.min(w, x + r + 1);
      const mean = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / ((y1 - y0) * (x1 - x0));
      if (mean < paper * 0.5) { tone[y * w + x] = 255; continue; }   // inside a band: its white title is not an item
      const share = grey[y * w + x] / Math.max(1, mean);
      if (share < 0.85) ink[y * w + x] = 1;
      tone[y * w + x] = Math.max(0, Math.min(255, Math.round(((share - 0.45) / 0.45) * 255)));
    }
  }
  return { ink, tone, raw: grey };
}

// Every joined-up shape of ink: fn(its pixels, width, height, left, top)
function eachShape(ink, w, h, fn) {
  const seen = new Uint8Array(w * h);
  for (let s = 0; s < ink.length; s += 1) {
    if (!ink[s] || seen[s]) continue;
    seen[s] = 1;
    const px = [s];
    let x0 = w; let x1 = 0; let y0 = h; let y1 = 0;
    for (let i = 0; i < px.length; i += 1) {
      const p = px[i];
      const x = p % w; const y = (p - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx += 1) {
          const q = ny * w + nx;
          if (ink[q] && !seen[q]) { seen[q] = 1; px.push(q); }
        }
      }
    }
    fn(px, x1 - x0 + 1, y1 - y0 + 1, x0, y0);
  }
}

/** Takes the ruled lines out of an ink mask (in place). A table's lines join up into shapes far bigger than any
 *  letter, whatever the tilt or curve of the page. Letters touching a line are kept: only the long strokes of
 *  such a shape are removed, then the bits of line left over. */
export function dropLines(ink, w, h) {
  const big = Math.max(40, Math.round(Math.max(w, h) / 26));   // longer than any letter of the item rows
  const shape = new Uint8Array(w * h);
  const gone = [];
  // how far the ink runs on from a pixel, drifting a little sideways on the way (a tilted line)
  const reach = (p, step, side, dir) => {
    let q = p; let len = 0; let drift = 0;
    while (len < big) {
      if (step === 1 && q % w === (dir > 0 ? w - 1 : 0)) break;
      const a = q + step * dir;
      if (a < 0 || a >= shape.length) break;
      if (shape[a]) q = a;
      else if (drift < 6 && shape[a + side]) { q = a + side; drift += 1; } else if (drift > -6 && shape[a - side]) { q = a - side; drift -= 1; } else break;
      len += 1;
    }
    return len;
  };
  eachShape(ink, w, h, (px, sw, sh) => {
    if (sw < big && sh < big) return;
    for (const p of px) shape[p] = 1;
    for (const p of px) if (reach(p, 1, w, 1) + reach(p, 1, w, -1) >= big || reach(p, w, 1, 1) + reach(p, w, 1, -1) >= big) gone.push(p);
    for (const p of px) shape[p] = 0;
  });
  for (const p of gone) ink[p] = 0;
  const bit = Math.max(10, big / 8);
  eachShape(ink, w, h, (px, sw, sh) => {
    const long = Math.max(sw, sh); const thick = px.length / long;
    if (long >= bit && thick <= 3.5 && Math.min(sw, sh) <= long * 0.3 && sw > sh) for (const p of px) ink[p] = 0;
    else if (sw >= big * 2 || sh >= big) for (const p of px) ink[p] = 0;   // a dark band, a photo's edge
  });
  return ink;
}

/** RGBA pixels → { grey: the page (one byte a pixel) with only the print left on white, letters: [{ x0, y0, x1, y1 }]
 *  the box around every joined-up shape of print, tone: the page with its lines, paper evened out, raw: plain grey } */
export function cleanPage(rgba, w, h) {
  const { ink, tone, raw } = inkMask(rgba, w, h);
  dropLines(ink, w, h);
  // keep the soft edge of each letter: the grey pixels next to its ink
  const out = new Uint8Array(w * h).fill(255);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const p = y * w + x;
      if (ink[p] || ((ink[p - 1] || ink[p + 1] || ink[p - w] || ink[p + w]) && tone[p] > 120)) out[p] = tone[p];
    }
  }
  const letters = [];
  eachShape(ink, w, h, (px, sw, sh, x0, y0) => { if (px.length >= 12) letters.push({ x0, y0, x1: x0 + sw, y1: y0 + sh }); });
  return { grey: out, letters, tone, raw };
}
