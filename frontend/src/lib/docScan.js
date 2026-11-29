// Doc Scanner image steps (pure canvas / pixel code, no libraries):
//  - warpPage: cuts out the page inside 4 corners and straightens it (perspective correction)
//  - rotateCanvas: quarter turns
//  - applyFilter: Original / Enhanced colour / Grayscale / B&W document – the last three remove
//    uneven light and shadows by dividing by an estimate of the paper's brightness, so text becomes clear

export const SCAN_FILTERS = ['original', 'enhance', 'gray', 'bw'];
export const SCAN_MAX_PX = 1600;   // longest side of a scanned page

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Copy of `source` (img / canvas / video) whose longest side is at most `max` px. */
export function fitCanvas(source, w, h, max) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = makeCanvas(w * k, h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** Corners 4 % inside the edges, in 0..1 units: [top-left, top-right, bottom-right, bottom-left]. */
export function defaultCorners(inset = 0.04) {
  return [[inset, inset], [1 - inset, inset], [1 - inset, 1 - inset], [inset, 1 - inset]];
}

export const FULL_CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Solves the 8 unknowns of the perspective transform that maps each dst point to its src point. */
function homography(dst, src) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const [x, y] = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  for (let col = 0; col < 8; col++) {   // Gaussian elimination with partial pivoting
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    const p = A[col][col];
    if (Math.abs(p) < 1e-12) throw new Error('The 4 corners do not make a page – move them apart');
    for (let c = col; c < 9; c++) A[col][c] /= p;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (f) for (let c = col; c < 9; c++) A[r][c] -= f * A[col][c];
    }
  }
  return A.map((row) => row[8]);
}

/**
 * The page inside `corners` (0..1 units of `src`, order TL, TR, BR, BL) as a straight rectangle,
 * longest side at most `max` px.
 */
export function warpPage(src, corners, max = SCAN_MAX_PX) {
  const W = src.width;
  const H = src.height;
  const pts = corners.map(([x, y]) => [x * W, y * H]);
  const [tl, tr, br, bl] = pts;
  let ow = Math.max(dist(tl, tr), dist(bl, br));
  let oh = Math.max(dist(tl, bl), dist(tr, br));
  const k = Math.min(1, max / Math.max(ow, oh));
  ow = Math.max(1, Math.round(ow * k));
  oh = Math.max(1, Math.round(oh * k));

  const h = homography([[0, 0], [ow, 0], [ow, oh], [0, oh]], pts);
  const sData = src.getContext('2d').getImageData(0, 0, W, H).data;
  const out = makeCanvas(ow, oh);
  const octx = out.getContext('2d');
  const oImg = octx.createImageData(ow, oh);
  const d = oImg.data;
  let o = 0;
  for (let v = 0; v < oh; v++) {
    const vv = v + 0.5;
    for (let u = 0; u < ow; u++) {
      const uu = u + 0.5;
      const den = h[6] * uu + h[7] * vv + 1;
      let x = (h[0] * uu + h[1] * vv + h[2]) / den - 0.5;
      let y = (h[3] * uu + h[4] * vv + h[5]) / den - 0.5;
      x = x < 0 ? 0 : x > W - 1 ? W - 1 : x;
      y = y < 0 ? 0 : y > H - 1 ? H - 1 : y;
      const x0 = x | 0;
      const y0 = y | 0;
      const x1 = x0 + 1 < W ? x0 + 1 : x0;
      const y1 = y0 + 1 < H ? y0 + 1 : y0;
      const fx = x - x0;
      const fy = y - y0;
      const i00 = (y0 * W + x0) * 4;
      const i10 = (y0 * W + x1) * 4;
      const i01 = (y1 * W + x0) * 4;
      const i11 = (y1 * W + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = sData[i00 + c] + (sData[i10 + c] - sData[i00 + c]) * fx;
        const bot = sData[i01 + c] + (sData[i11 + c] - sData[i01 + c]) * fx;
        d[o + c] = top + (bot - top) * fy;
      }
      d[o + 3] = 255;
      o += 4;
    }
  }
  octx.putImageData(oImg, 0, 0);
  return out;
}

/** `src` turned by quarter turns (1 = 90° clockwise, -1 = 90° anticlockwise). */
export function rotateCanvas(src, quarter) {
  const q = ((quarter % 4) + 4) % 4;
  if (!q) return src;
  const swap = q % 2 === 1;
  const out = makeCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((q * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/**
 * Brightness of the bare paper at every pixel: the bright (95th percentile) value of each block,
 * smoothed and spread back over the image. Dividing by it removes shadows and uneven light.
 */
function paperLevel(lum, w, h) {
  const block = Math.max(12, Math.round(Math.max(w, h) / 36));
  const gw = Math.ceil(w / block);
  const gh = Math.ceil(h / block);
  let grid = new Float32Array(gw * gh);
  const hist = new Uint32Array(256);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      hist.fill(0);
      const x0 = gx * block;
      const y0 = gy * block;
      const x1 = Math.min(w, x0 + block);
      const y1 = Math.min(h, y0 + block);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[lum[y * w + x]]++;
      const target = (x1 - x0) * (y1 - y0) * 0.95;
      let acc = 0;
      let v = 255;
      for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) { v = i; break; } }
      grid[gy * gw + gx] = Math.max(v, 24);
    }
  }
  for (let pass = 0; pass < 2; pass++) {   // 3×3 mean, twice: no visible block edges
    const g2 = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        let s = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = gx + dx;
            const yy = gy + dy;
            if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) { s += grid[yy * gw + xx]; n++; }
          }
        }
        g2[gy * gw + gx] = s / n;
      }
    }
    grid = g2;
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let gyf = (y + 0.5) / block - 0.5;
    gyf = gyf < 0 ? 0 : gyf > gh - 1 ? gh - 1 : gyf;
    const gy0 = gyf | 0;
    const gy1 = Math.min(gh - 1, gy0 + 1);
    const fy = gyf - gy0;
    for (let x = 0; x < w; x++) {
      let gxf = (x + 0.5) / block - 0.5;
      gxf = gxf < 0 ? 0 : gxf > gw - 1 ? gw - 1 : gxf;
      const gx0 = gxf | 0;
      const gx1 = Math.min(gw - 1, gx0 + 1);
      const fx = gxf - gx0;
      const top = grid[gy0 * gw + gx0] + (grid[gy0 * gw + gx1] - grid[gy0 * gw + gx0]) * fx;
      const bot = grid[gy1 * gw + gx0] + (grid[gy1 * gw + gx1] - grid[gy1 * gw + gx0]) * fx;
      out[y * w + x] = top + (bot - top) * fy;
    }
  }
  return out;
}

/** Values at the given fractions (0..1) of the sorted values – for auto levels. */
function percentiles(values, fracs) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i++) hist[values[i]]++;
  return fracs.map((f) => {
    const target = values.length * f;
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) return i; }
    return 255;
  });
}

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** A new canvas: `src` with the filter applied ('original' | 'enhance' | 'gray' | 'bw'). */
export function applyFilter(src, filter) {
  const w = src.width;
  const h = src.height;
  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);
  if (filter === 'original') return out;

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const n = w * h;
  const lum = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) lum[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

  if (filter === 'gray') {
    const [lo, hi] = percentiles(lum, [0.01, 0.99]);
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const v = clamp255((lum[i] - lo) * k);
      d[p] = v; d[p + 1] = v; d[p + 2] = v;
    }
  } else {
    const paper = paperLevel(lum, w, h);
    if (filter === 'bw') {
      // paper → white; text and lines → black, with a soft edge so letters stay smooth
      const LO = 120;
      const HI = 225;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const norm = (lum[i] * 255) / paper[i];
        const v = clamp255(((norm - LO) / (HI - LO)) * 255);
        d[p] = v; d[p + 1] = v; d[p + 2] = v;
      }
    } else {   // enhance: colour kept, light evened out, more contrast and a little more colour
      const norm = new Uint8ClampedArray(n);
      for (let i = 0; i < n; i++) norm[i] = (lum[i] * 255) / paper[i];
      const [lo] = percentiles(norm, [0.02]);
      const kk = 255 / Math.max(1, 250 - lo);
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const gain = 255 / paper[i];
        const L = norm[i];
        const Lout = clamp255((L - lo) * kk);
        for (let c = 0; c < 3; c++) {
          const cv = d[p + c] * gain;
          const sat = L + (cv - L) * 1.2;            // colour boost around the pixel's brightness
          d[p + c] = clamp255(sat + (Lout - L));     // then the brightness stretch
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}
