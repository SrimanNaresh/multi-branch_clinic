// Item → Scan: the item names of a printed product list (a company's catalogue / price list page) – a table with
// S.No and Name but no Qty, Batch or MRP, often two tables side by side, photographed at a tilt.
//  1. nameColumns: from where the letters sit on the page (nothing read yet), where each table's Name column runs
//     (it may slant).
//  2. straighten:  that column alone, cut out of the page with its tilt taken out, to be read again.
//  3. listNames:   the lines read from it → names (a name wrapped onto a second line is joined up).
// Pure functions (no canvas / OCR) so they can be tested in Node (backend/test/billScan.test.js).

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const lettersIn = (t) => (t.match(/[A-Za-z]/g) || []).length;

/** Straight line through points [[y, v]]: y → v (outliers left out once) */
function lineThrough(pts) {
  const fit = (ps) => {
    const n = ps.length;
    const my = ps.reduce((s, p) => s + p[0], 0) / n;
    const mv = ps.reduce((s, p) => s + p[1], 0) / n;
    const yy = ps.reduce((s, p) => s + (p[0] - my) ** 2, 0);
    const k = yy ? ps.reduce((s, p) => s + (p[0] - my) * (p[1] - mv), 0) / yy : 0;
    return (y) => mv + k * (y - my);
  };
  const first = fit(pts);
  const off = pts.map((p) => Math.abs(p[1] - first(p[0])));
  const lim = Math.max(1, median(off) * 3);
  const kept = pts.filter((_, i) => off[i] <= lim);
  return kept.length >= 2 ? fit(kept) : first;
}

/** letters: [{ x0, y0, x1, y1 }] in page pixels (cleanPage) → the name columns, left to right:
 *  [{ left: y → x, right: y → x of the next column, width, top, bottom, line: letter height, cells: [[y, x from left]] of the next column }] */
export function nameColumns(letters, pageWidth) {
  const print = letters.filter((l) => l.y1 - l.y0 >= 6 && l.x1 - l.x0 >= 2);
  if (print.length < 40) return [];
  const line = median(print.map((l) => l.y1 - l.y0));
  // letters side by side → phrases (the words of one cell)
  const phrases = [];
  for (const l of print.filter((q) => q.y1 - q.y0 >= line * 0.45 && q.y1 - q.y0 <= line * 3).sort((a, b) => a.x0 - b.x0)) {
    const mid = (l.y0 + l.y1) / 2;
    const p = phrases.find((q) => Math.abs(q.mid - mid) < line * 0.7 && l.x0 - q.x1 < line && l.x0 - q.x1 > -line);
    if (p) { p.n += 1; p.x1 = Math.max(p.x1, l.x1); p.mid = p.mid * 0.6 + mid * 0.4; } else phrases.push({ n: 1, x0: l.x0, x1: l.x1, y: mid, mid });
  }
  // phrases starting at the same place, going down the page (following a slant) → columns
  const near = Math.max(line, pageWidth * 0.015);
  const all = [];
  for (const p of phrases.sort((a, b) => a.y - b.y)) {
    const at = all.map((c) => ({ c, d: Math.abs(p.x0 - median(c.slice(-5).map((q) => q.x0))) })).sort((a, b) => a.d - b.d)[0];
    if (at && at.d <= near) at.c.push(p); else all.push([p]);
  }
  const wideOf = (c) => median(c.map((p) => p.x1 - p.x0));
  const isWide = (c) => wideOf(c) >= line * 5.5 && median(c.map((p) => p.n)) >= 5;
  const most = Math.max(0, ...all.filter(isWide).map((c) => c.length));
  const columns = all.filter((c) => c.length >= Math.max(5, most * 0.3));
  let names = columns.filter(isWide);
  if (!names.length) return [];
  // how far column b is to the right of a on the same rows
  const beside = (a, b) => {
    const at = lineThrough(a.map((p) => [p.y, p.x0]));
    return median(b.map((p) => p.x0 - at(p.y)));
  };
  // a Name column has the serial numbers just before it; when one has them, the others (composition, use …) are not names
  const numbered = names.filter((c) => columns.some((o) => {
    if (o === c || wideOf(o) > line * 3) return false;
    const d = beside(o, c);
    return d > 0 && d < line * 8;
  }));
  if (numbered.length) names = numbered;
  // one column on a curved page can come out as two that run into each other: join them
  names = names.reduce((out, c) => {
    const same = out.find((o) => Math.abs(beside(o, c)) < near * 1.5);
    if (same) same.push(...c); else out.push([...c]);
    return out;
  }, []);

  return names.map((found) => {
    let c = found;
    // names printed after a code ("A07  Dental") with others starting where the codes do ("Gripe Mixture"):
    // the column starts at the codes. (Serial numbers stay out: nothing wide starts there.)
    const codes = columns.find((o) => {
      if (names.includes(o) || o === c) return false;
      const d = beside(o, c);
      return d > line * 0.5 && d < line * 8 && o.filter((p) => p.x1 - p.x0 > d + line).length >= 2;
    });
    if (codes) c = codes;
    const left = lineThrough(c.map((p) => [p.y, p.x0]));
    const wide = Math.max(...c.filter((p) => Math.abs(p.x0 - left(p.y)) < near).map((p) => p.x1 - left(p.y)),
      ...(codes ? found.map((p) => p.x1 - left(p.y)) : []));
    // the next column (price, potency …): the name runs up to it, and its cells show where the rows are
    const next = columns.map((o) => ({ o, d: beside(c, o) })).filter((q) => q.d > (codes ? beside(c, found) + wideOf(found) * 0.8 : wideOf(c) * 0.8))
      .sort((a, b) => a.d - b.d)[0];
    const ys = [...c, ...(next?.o || [])].map((p) => p.y);
    const cells = next ? next.o.map((p) => [p.y, p.x0 - left(p.y)]) : [];
    const top = Math.min(...ys) - line * 2; const bottom = Math.max(...ys) + line * 2;
    // (the two edges of a photographed page are rarely parallel, so the next column has its own slant)
    const edge = next && lineThrough(next.o.map((p) => [p.y, p.x0]));
    const right = edge ? (y) => edge(y) - line * 0.1 : () => Infinity;
    const room = next ? Math.max(right(top) - left(top), right(bottom) - left(bottom)) : Infinity;
    return { left, right, width: Math.min(wide + line, room), top, bottom, line, cells, x: left((top + bottom) / 2) };
  }).sort((a, b) => a.x - b.x);
}

/** One column cut out of the page (grey, w × h) with its slant and tilt taken out.
 *  → { grey, w, h, top, tilt: y → slope of the text there } */
export function straighten(grey, w, h, col, scale = 1) {
  const pad = col.line * 0.5;
  const cw = Math.round(col.width + pad);
  const top = Math.max(0, Math.round(col.top));
  const ch = Math.min(h, Math.round(col.bottom)) - top;
  const at = (x, y) => {
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 255;
    const xi = Math.floor(x); const yi = Math.floor(y); const fx = x - xi; const fy = y - yi; const p = yi * w + xi;
    return (grey[p] * (1 - fx) + grey[p + 1] * fx) * (1 - fy) + (grey[p + w] * (1 - fx) + grey[p + w + 1] * fx) * fy;
  };
  // the tilt in each band of rows: the slope at which its lines of print fall into the sharpest rows
  const bands = Math.max(1, Math.min(8, Math.floor(ch / (col.line * 6))));
  const slopes = [];
  for (let b = 0; b < bands; b += 1) {
    const y0 = top + (ch * b) / bands; const y1 = top + (ch * (b + 1)) / bands;
    let best = { k: 0, score: -1 };
    for (let k = -0.12; k <= 0.1201; k += 0.01) {
      let score = 0;
      for (let y = y0; y < y1; y += 1) {
        let dark = 0;
        for (let x = 0; x < cw; x += 3) dark += 255 - at(Math.round(col.left(y) - pad + x), Math.round(y + k * x));
        score += dark * dark;
      }
      if (score > best.score) best = { k, score };
    }
    slopes.push([(y0 + y1) / 2, best.k]);
  }
  const mid = slopes.map((s, i) => [s[0], median(slopes.slice(Math.max(0, i - 1), i + 2).map((q) => q[1]))]);
  const tilt = (y) => {
    const i = mid.findIndex((s) => s[0] > y);
    if (i === 0) return mid[0][1];
    if (i < 0) return mid[mid.length - 1][1];
    const [a, b] = [mid[i - 1], mid[i]];
    return a[1] + ((b[1] - a[1]) * (y - a[0])) / (b[0] - a[0]);
  };
  const ow = Math.round(cw * scale); const oh = Math.round(ch * scale);
  const out = new Uint8Array(ow * oh);
  for (let Y = 0; Y < oh; Y += 1) {
    const y = top + Y / scale; const x0 = col.left(y) - pad; const k = tilt(y);
    const end = col.right ? col.right(y) : Infinity;
    for (let X = 0; X < ow; X += 1) out[Y * ow + X] = x0 + X / scale < end ? at(x0 + X / scale, y + (k * X) / scale) : 255;
  }
  return { grey: out, w: ow, h: oh, top, tilt };
}

/** Where the rows start under a dark heading band ("Name of the …" in white on colour) at the column's top, or its top */
export function belowBand(raw, w, h, col) {
  const y0 = Math.max(0, Math.round(col.top)); const y1 = Math.min(h, Math.round(col.bottom));
  const span = Math.round(col.width * 0.5);
  const xAt = (y) => Math.max(0, Math.round(col.left(y)));
  const rows = [];
  for (let y = y0; y < y1; y += 1) {
    const row = [];
    for (let x = xAt(y); x < Math.min(w, xAt(y) + span); x += 3) row.push(raw[y * w + x]);
    rows.push(row);
  }
  const paper = median(rows.flat());
  let top = y0;
  for (let i = 0; i < rows.length * 0.25; i += 1) {
    if (rows[i].filter((g) => g < paper * 0.65).length > rows[i].length * 0.6) top = y0 + i + 1;
  }
  return top;
}

// Headings of a group of items, never an item themselves
const GROUPS = ['TONIC', 'TONICS', 'DROPS', 'TABLET', 'TABLETS', 'CAPSULES', 'SYRUP', 'SYRUPS', 'OINTMENT', 'OINTMENTS', 'CREAM', 'CREAMS', 'GELS', 'OILS',
  'LOTIONS', 'LIQUIDS', 'POWDERS', 'SOAPS', 'SHAMPOOS', 'SPRAYS', 'INJECTIONS', 'DILUTION', 'DILUTIONS', 'MOTHER TINCTURE', 'MOTHER TINCTURES',
  'TRITURATIONS', 'BIOCHEMICS', 'GLOBULES'];
// (one letter may be misread: "TAELETS")
const isGroup = (t) => {
  const k = t.toUpperCase();
  return GROUPS.some((g) => g === k || (g.length >= 6 && g.length === k.length && [...g].filter((ch, i) => ch !== k[i]).length === 1));
};
// "AO7" → "A07": letters read for the figures of a product code
const codeOf = (t) => t.replace(/^([A-Z]{1,2})([\dOIl]{2,3})(?=\s)/, (all, a, n) => (/\d/.test(n) ? a + n.replace(/O/g, '0').replace(/[Il]/g, '1') : all));

/** One line as read → the name in it, or '' */
export function cleanName(text) {
  let t = text.replace(/[|¦[\]{}~_=<>«»“”"‘’`®©°•*^\\]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[^A-Za-z0-9(]+/, '').replace(/^\d{1,4}[.)]?\s+(?=[A-Za-z(])/, '').replace(/[\s.,;:'\-–—]+$/, '');
  // marks read beside the name: single letters or signs on their own at either end
  t = t.replace(/^(?:[A-Za-z]{1,2}|[^A-Za-z0-9(]+)\s+(?=[A-Z][a-z]|\()/, '').replace(/(\s+[^A-Za-z0-9\s]+)+$/, '').trim();
  return lettersIn(t) < 3 || lettersIn(t) < t.replace(/\s/g, '').length * 0.6 ? '' : codeOf(t);
}

/** Lines read with less certainty than this are read again, and marked for checking if they stay so */
export const SURE = 70;

/** The lines read from one name column, top to bottom ([{ t, y, c }], y in page pixels) → [{ name, sure }].
 *  hasCell(y): the row at y has something in the next column (price, potency …), so an item starts there. */
export function listNames(lines, hasCell = () => true) {
  const out = [];
  let open = false;   // the line before was a name this one may carry on
  for (const l of lines) {
    const t = cleanName(l.t);
    // a line OCR made little of: a faint row of the table, or just marks on the paper?
    if (!t || (l.c < SURE && !/[A-Za-z]{4,}/.test(t) && !hasCell(l.y))) { open = false; continue; }
    if (isGroup(t) || (l.c < SURE && lettersIn(t) <= 5 && !hasCell(l.y))) { open = false; continue; }
    const last = out[out.length - 1];
    if (open && (t.startsWith('(') || (/^[a-z]/.test(t) && !hasCell(l.y)))) {
      last.name += ` ${t}`;
      last.sure = last.sure && l.c >= SURE;
    } else out.push({ name: t, sure: l.c >= SURE });
    open = true;
  }
  return out.map((n) => ({ ...n, name: n.name.toUpperCase().slice(0, 200) }));
}

/** Do the words of a few rows have a bill's figures (rates like 45.50, HSN codes, expiry dates)? A plain list has none. */
export function looksLikeBill(texts) {
  return texts.filter((t) => /^[₹$]?\d+[.,]\d{2}$/.test(t) || /^(30|33|34)\d{2}(\d{2}|\d{4})?$/.test(t) || /^(0?[1-9]|1[0-2])[/-]\d{2,4}$/.test(t)).length >= 4;
}
