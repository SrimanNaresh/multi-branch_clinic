// Scan Bill (Three in One): column placing and the price rules for one bill line (frontend/src/lib/billColumns.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMap, fieldsOf, monthIn, packSizeOf } from '../../frontend/src/lib/billColumns.js';
import { parseItemLine } from '../../frontend/src/lib/billScan.js';
import { cleanPage } from '../../frontend/src/lib/billClean.js';
import { listNames, looksLikeBill, nameColumns } from '../../frontend/src/lib/billList.js';

test('Clear bill headings are placed on the Three in One columns', () => {
  const heads = ['Item Description', 'Batch', 'Exp', 'Qty', 'Free', 'MRP', 'Rate', 'Disc', 'GST %'].map((label) => ({ label }));
  heads[0].field = 'name'; heads[1].field = 'category'; heads[3].field = 'qty'; heads[5].field = 'mrp';
  assert.deepEqual(autoMap({ heads, rows: [] }),
    { name: 0, batch: 1, exp: 2, qty: 3, free: 4, mrp: 5, pRate: 6, disc: 7, gst: 8 });
});

test('Disc % is a % of the MRP; an amount is turned into a %', () => {
  assert.equal(fieldsOf(['A', '100', '90', '10', '2'], { name: 0, mrp: 1, pRate: 2, disc: 3, qty: 4 }).disc, '10');
  // MRP 200 − 10 = Rate 190 → the 10 is an amount: 5 %
  assert.equal(fieldsOf(['A', '200', '190', '10'], { name: 0, mrp: 1, pRate: 2, disc: 3 }).disc, '5');
  // a Disc above 100 is an amount: 150 of MRP 1000 → 15 %
  assert.equal(fieldsOf(['A', '1000', '150', '1'], { name: 0, mrp: 1, disc: 2, qty: 3 }).disc, '15');
});

test('No rate column: Amount ÷ Qty is the rate', () => {
  const o = fieldsOf(['A', '100', '2', '160'], { name: 0, mrp: 1, qty: 2, amount: 3 });
  assert.equal(o.pRate, '80');
  assert.equal(o.amount, undefined);   // Amount itself is worked out again on the screen
});

test('No GST % column: from "9%+9%", CGST + SGST, GST Amt or Total', () => {
  assert.equal(fieldsOf(['A', '9%+9%'], { name: 0, gst: 1 }).gst, '18');
  assert.equal(fieldsOf(['A', '6', '6'], { name: 0, cgst: 1, sgst: 2 }).gst, '12');
  assert.equal(fieldsOf(['A', '2', '50', '100', '12'], { name: 0, qty: 1, pRate: 2, amount: 3, gstAmt: 4 }).gst, '12');
  assert.equal(fieldsOf(['A', '2', '50', '100', '105'], { name: 0, qty: 1, pRate: 2, amount: 3, total: 4 }).gst, '5');
});

test('Bill months as YYYY-MM', () => {
  assert.equal(monthIn('02/28'), '2028-02');
  assert.equal(monthIn('MAY-27'), '2027-05');
  assert.equal(monthIn('31/05/2027'), '2027-05');
  assert.equal(monthIn('0527'), '2027-05');
  assert.equal(monthIn('13/27'), '');
});

test("Pack text \"10's\" / \"1x15\" gives the pack size", () => {
  assert.equal(parseItemLine("ARNICA MONTANA 30 10's 2 85.00 170.00").pack, "10'S");
  assert.equal(packSizeOf("10'S"), '10');
  assert.equal(packSizeOf('15S'), '15');
  assert.equal(packSizeOf('1x15'), '15');
  assert.equal(packSizeOf('10*10'), '10');
  assert.equal(packSizeOf('STRIP'), '');
});

// Item → Scan: a company's printed product list (frontend/src/lib/billClean.js, billList.js)
test('Table lines are taken off the page, the letters stay', () => {
  const w = 600; const h = 400;
  const px = new Uint8ClampedArray(w * h * 4).fill(255);
  const dot = (x, y) => { const p = (y * w + x) * 4; px[p] = 20; px[p + 1] = 20; px[p + 2] = 20; };
  for (let x = 10; x < 590; x += 1) for (let k = 0; k < 2; k += 1) dot(x, 100 + Math.round(x * 0.03) + k);   // a tilted rule
  for (let y = 10; y < 390; y += 1) { dot(300, y); dot(301, y); }
  for (let y = 200; y < 216; y += 1) for (let x = 50; x < 53; x += 1) dot(x, y);                             // a letter
  const { grey, letters } = cleanPage(px, w, h);
  assert.equal(grey[(100 + 6) * w + 200], 255);
  assert.equal(grey[50 * w + 300], 255);
  assert.ok(grey[208 * w + 51] < 100);
  assert.deepEqual(letters, [{ x0: 50, y0: 200, x1: 53, y1: 216 }]);
});

test('Name columns of two tables side by side, on a slanting page', () => {
  const letters = [];
  const put = (x, y, n) => { for (let i = 0; i < n; i += 1) letters.push({ x0: x + i * 12, y0: y, x1: x + i * 12 + 9, y1: y + 16 }); };
  for (let r = 0; r < 20; r += 1) {
    const y = 100 + r * 36; const slant = -r * 2;
    for (const at of [60, 900]) { put(at + slant, y, 2); put(at + 70 + slant, y, 10 + (r % 5)); put(at + 420 + slant, y, 2); put(at + 550 + slant, y, 4); }
  }
  const cols = nameColumns(letters, 1800);
  assert.equal(cols.length, 2);
  assert.ok(Math.abs(cols[0].left(108) - 130) < 6 && Math.abs(cols[1].left(108) - 970) < 6);
  assert.ok(cols[0].width < 350);   // stops before the price column
});

test('A name wrapped onto a second line is joined; faint names are marked', () => {
  const rows = [['6 Antimonium sulphuratum', 90, 10], ['aureum', 85, 40], ['Baryta acetica', 92, 80], ['(Barium aceticum)', 92, 110],
    ['iodatum flavus', 90, 150], ['Kali bromatim', 40, 190], ['~ —', 20, 220]];
  const names = listNames(rows.map(([t, c, y]) => ({ t, c, y })), (y) => [10, 80, 150, 190].includes(y));
  assert.deepEqual(names, [
    { name: 'ANTIMONIUM SULPHURATUM AUREUM', sure: true }, { name: 'BARYTA ACETICA (BARIUM ACETICUM)', sure: true },
    { name: 'IODATUM FLAVUS', sure: true }, { name: 'KALI BROMATIM', sure: false }]);
});

test('A bill is told apart from a plain product list by its figures', () => {
  assert.ok(looksLikeBill(['ARNICA', '30049014', '12/27', '45.50', '10', '91.00']));
  assert.ok(!looksLikeBill(['Alumen', 'A,', 'A', '3X,', '6X', '41', 'Borax', '250']));
});

test('Names with and without a code before them: the column starts at the codes, up to the page numbers', () => {
  const letters = [];
  const put = (x, y, n) => { for (let i = 0; i < n; i += 1) letters.push({ x0: x + i * 14, y0: y, x1: x + i * 14 + 11, y1: y + 20 }); };
  for (let r = 0; r < 16; r += 1) {
    const y = 100 + r * 44;
    if (r % 4 === 0) put(200, y, 14); else { put(200, y, 3); put(290, y, 12 + r); }
    put(800, y, 2);
  }
  const cols = nameColumns(letters, 1800);
  assert.equal(cols.length, 1);
  assert.ok(Math.abs(cols[0].left(300) - 200) < 3);
  assert.ok(cols[0].width > 290 + 27 * 14 - 200 && cols[0].left(300) + cols[0].width < 805);
});

test('Group headings are left out, codes kept', () => {
  const names = listNames(['DROPS', 'AO7 Dental', 'Kids Multi Vitamins Drops', 'TAELETS', 'GrowUp'].map((t, i) => ({ t, c: 90, y: i * 40 })));
  assert.deepEqual(names.map((n) => n.name), ['A07 DENTAL', 'KIDS MULTI VITAMINS DROPS', 'GROWUP']);
});
