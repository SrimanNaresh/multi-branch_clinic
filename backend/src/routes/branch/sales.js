// Pharmacy → Sales: counter sale to a customer (Date, Customer Name, Mobile No and the items sold).
// Each line may be sold from a batch (a Stock In line): its stock there is received (paid + free) − returned − sold.
// A line sells packs or single units (Sell by); stock is counted in packs, so 5 units of a 15's pack take 0.3333.
// Amount = Quantity × Sale Price less Disc %; TOTAL = Sub Total less Bill Discount % (shared/sale.js).
// Nothing may be sold above MRP or below its purchase cost (per line and for the whole bill).
// Saving takes the packs out of the item's stock (stock_movements, reason 'issue', ref_type 'sale'); an edit
// applies only the change. Saves are serialised per clinic so two bills can't take the last units.
import { Router } from '../../lib/mini-express.js';
import { query, tx, insertRow, pageSql } from '../../config/db.js';
import { clinicScope, requirePermission } from '../../middleware/access.js';
import { badRequest, forbidden, notFound, paging, toAmount, toId, like } from '../../utils/http.js';
import { isISODate, todayISO } from '../../utils/dates.js';
import { nextSequence, formatSaleNo } from '../../utils/codes.js';
import { batchLeftSql, isAdmin, lockStock, r4 } from '../../utils/stock.js';
import { roundOffOf } from '../../../../shared/purchase.js';
import { packSize } from '../../../../shared/stockin.js';
import { lineAmount, lineCost, packsOf, perSaleUnit, saleTotals, unitsPerPack } from '../../../../shared/sale.js';

const router = Router();
router.use(clinicScope(), requirePermission('dispense'));

const MAX_LINES = 200;
const money = (n) => Number(n || 0).toFixed(2);

/** The item's batches (earliest expiry first) with the packs left; `exceptSale`'s own lines count as not sold. */
async function batchesOf(clinicId, itemId, exceptSale = 0) {
  return query(
    `SELECT l.id AS stock_in_item_id, l.batch_no, l.mfg_date, l.exp_date, l.sel_amount, l.mrp, l.rate AS cost, si.si_no,
            ${batchLeftSql('l')} AS available
       FROM stock_in_items l JOIN stock_ins si ON si.id = l.stock_in_id
      WHERE l.item_id = ? AND l.clinic_id = ? AND si.is_deleted = 0
      ORDER BY CASE WHEN l.exp_date IS NULL THEN 1 ELSE 0 END, l.exp_date, l.id`,
    [exceptSale, 0, 0, itemId, clinicId],
  );
}

/**
 * Checks the sale and its lines (batch stock, price not above MRP, not below cost); lines with no item or
 * quantity are left out. Runs inside the save's stock lock, so the batch stock read here is current.
 */
async function clean(body, clinicId, exceptSale = 0) {
  const date = body?.sale_date || todayISO();
  if (!isISODate(date)) throw badRequest('Invalid date', 'VALIDATION');
  const customer = String(body?.customer_name ?? '').trim().slice(0, 150);
  if (!customer) throw badRequest('Enter the customer name', 'VALIDATION');
  const mobile = String(body?.mobile ?? '').trim().slice(0, 20) || null;
  if (mobile && !/^[0-9+\- ]{6,20}$/.test(mobile)) throw badRequest('Mobile No: digits only', 'VALIDATION');
  const billDisc = toAmount(body?.disc_percent, 'Bill Discount %');
  if (billDisc > 100) throw badRequest('Bill Discount % must be 0–100', 'VALIDATION');

  const input = Array.isArray(body?.lines) ? body.lines.filter((l) => l?.item_id && Number(l.qty) > 0) : [];
  if (!input.length) throw badRequest('Add at least one item with a quantity', 'VALIDATION');
  if (input.length > MAX_LINES) throw badRequest(`At most ${MAX_LINES} items per sale`, 'VALIDATION');

  const batchCache = new Map();
  const usedFromBatch = new Map();   // the same batch on two lines counts once against its stock (in packs)
  const lines = [];
  for (const l of input) {
    const itemId = toId(l.item_id, 'item');
    const [item] = await query('SELECT id, name, mrp, purchase_rate, unit FROM items WHERE id = ? AND clinic_id = ?', [itemId, clinicId]);
    if (!item) throw badRequest('Item not found', 'VALIDATION');
    const size = packSize(item.unit);
    const saleUnit = l.sale_unit === 'unit' ? 'unit' : 'pack';
    if (saleUnit === 'unit' && size <= 1) throw badRequest(`${item.name}: sold by the pack only`, 'VALIDATION');
    const f = unitsPerPack(saleUnit, size);
    const qty = toAmount(l.qty, 'quantity');
    const price = toAmount(l.price, 'sale price');
    const disc = toAmount(l.disc_percent, 'Disc %');
    if (disc > 100) throw badRequest(`${item.name}: Disc % must be 0–100`, 'VALIDATION');
    const packs = packsOf({ qty, sale_unit: saleUnit, pack_size: size });
    let batch = null;
    if (l.stock_in_item_id) {
      if (!batchCache.has(itemId)) batchCache.set(itemId, await batchesOf(clinicId, itemId, exceptSale));
      batch = batchCache.get(itemId).find((b) => b.stock_in_item_id === Number(l.stock_in_item_id));
      if (!batch) throw badRequest(`${item.name}: that batch is not in stock`, 'VALIDATION');
      const used = r4((usedFromBatch.get(batch.stock_in_item_id) || 0) + packs);
      if (used > r4(batch.available) + 0.00005) {
        throw badRequest(`${item.name} (batch ${batch.batch_no || '—'}): only ${r4(Number(batch.available) * f)} in stock`, 'VALIDATION');
      }
      usedFromBatch.set(batch.stock_in_item_id, used);
    }
    const mrp = Number(batch?.mrp || item.mrp || 0);
    const maxPrice = perSaleUnit(mrp, saleUnit, size);
    if (mrp > 0 && price > maxPrice) throw badRequest(`${item.name}: sale price is more than MRP ${money(maxPrice)}`, 'VALIDATION');
    const line = { qty, price, disc_percent: disc, sale_unit: saleUnit, pack_size: size, cost: Number(batch ? batch.cost : item.purchase_rate || 0) };
    const amount = lineAmount(line);
    const cost = lineCost(line);
    if (amount < cost) throw badRequest(`${item.name}: below cost – Amount ${money(amount)} is less than the purchase cost ${money(cost)}`, 'VALIDATION');
    lines.push({
      item_id: item.id, item_name: item.name, stock_in_item_id: batch?.stock_in_item_id || null,
      batch_no: batch?.batch_no || null, exp_date: batch?.exp_date || null,
      qty: packs, unit_qty: qty, sale_unit: saleUnit, pack_size: size, price, disc_percent: disc, amount, cost: line.cost,
    });
  }
  const sums = saleTotals(lines.map((l) => ({ ...l, qty: l.unit_qty })), billDisc);
  if (sums.total_amount < sums.cost) {
    throw badRequest(`Total ${money(sums.total_amount)} is below the purchase cost ${money(sums.cost)} – lower the Bill Discount`, 'VALIDATION');
  }
  // round_off: true rounds the TOTAL to the nearest rupee; total_amount includes it
  const roundOff = body?.round_off ? roundOffOf(sums.total_amount) : 0;
  return {
    head: {
      sale_date: date, customer_name: customer, mobile, disc_percent: billDisc,
      sub_total: sums.sub_total, discount_amount: sums.discount_amount, round_off: roundOff,
      total_amount: Math.round((sums.total_amount + roundOff) * 100) / 100,
    },
    lines: lines.map(({ cost, ...l }) => l),
  };
}

/** Saves the lines of a sale: stock goes down by (new − old) packs per item, never below zero. */
// lines = null (delete): only undo the stock of oldLines; the saved lines are kept
async function applyLines(q, clinicId, userId, saleId, saleNo, oldLines, newLines) {
  const lines = newLines || [];
  const change = new Map();
  for (const l of oldLines) change.set(l.item_id, (change.get(l.item_id) || 0) + Number(l.qty));
  for (const l of lines) change.set(l.item_id, (change.get(l.item_id) || 0) - l.qty);
  const isEdit = oldLines.length > 0;
  for (const [itemId, diff] of change) {
    if (!r4(diff)) continue;
    const [item] = await q('SELECT name, stock_qty FROM items WITH (UPDLOCK, ROWLOCK) WHERE id = ? AND clinic_id = ?', [itemId, clinicId]);
    const balance = r4(Number(item.stock_qty) + diff);
    if (balance < 0) throw badRequest(`${item.name}: only ${Number(item.stock_qty)} in stock`, 'VALIDATION');
    await q('UPDATE items SET stock_qty = ?, updated_at = NOW() WHERE id = ?', [balance, itemId]);
    await insertRow(q, 'stock_movements', {
      clinic_id: clinicId, item_id: itemId, qty_change: r4(diff), balance_after: balance,
      reason: 'issue', ref_type: 'sale', ref_id: saleId,
      note: !isEdit ? `Sale ${saleNo}` : lines.length ? `Sale ${saleNo} changed` : `Sale ${saleNo} deleted`, created_by: userId,
    });
  }
  if (!newLines) return;
  await q('DELETE FROM sale_items WHERE sale_id = ? AND clinic_id = ?', [saleId, clinicId]);
  for (const l of lines) await insertRow(q, 'sale_items', { clinic_id: clinicId, sale_id: saleId, ...l });
}

/** The sale with its lines and the clinic's name and contact (for the receipt) */
async function loadSale(clinicId, id) {
  const [sale] = await query('SELECT * FROM sales WHERE id = ? AND clinic_id = ? AND is_deleted = 0', [id, clinicId]);
  if (!sale) throw notFound('Sale');
  sale.lines = await query('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id', [id]);
  [sale.clinic] = await query('SELECT name, address, city, phone, email FROM clinics WHERE id = ?', [clinicId]);
  return sale;
}

// GET /api/sales?q=&page= – newest first, with the item names on each sale
router.get('/', async (req, res) => {
  const { limit, offset, page } = paging(req.query, { maxLimit: 100 });
  const where = ['s.clinic_id = ?', 's.is_deleted = 0'];
  const params = [req.clinicId];
  if (req.query.q) {
    where.push(`(s.sale_no LIKE ? OR s.customer_name LIKE ? OR s.mobile LIKE ?
                 OR EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id AND i.item_name LIKE ?))`);
    params.push(...Array(4).fill(like(req.query.q)));
  }
  const w = where.join(' AND ');
  const [{ total, amount }] = await query(`SELECT COUNT(*) AS total, SUM(s.total_amount) AS amount FROM sales s WHERE ${w}`, params);
  const rows = await query(
    `SELECT s.id, s.sale_no, s.sale_date, s.customer_name, s.mobile, s.total_amount,
            (SELECT STRING_AGG(i.item_name, ', ') WITHIN GROUP (ORDER BY i.id) FROM sale_items i WHERE i.sale_id = s.id) AS item_names,
            (SELECT SUM(COALESCE(i.unit_qty, i.qty)) FROM sale_items i WHERE i.sale_id = s.id) AS total_qty
       FROM sales s WHERE ${w} ORDER BY s.sale_date DESC, s.id DESC ${pageSql}`,
    [...params, offset, limit],
  );
  res.json({ rows, total, page, limit, amount: Number(amount || 0) });
});

// GET /api/sales/batches/:itemId?except= – the item's batches with stock left, and the item's own stock, prices,
// pack size and where it is kept (used for older stock with no batch)
router.get('/batches/:itemId', async (req, res) => {
  const itemId = toId(req.params.itemId);
  const [item] = await query('SELECT id, stock_qty, price, mrp, purchase_rate, unit, rack, box FROM items WHERE id = ? AND clinic_id = ?', [itemId, req.clinicId]);
  if (!item) throw notFound('Item');
  const except = req.query.except ? toId(req.query.except) : 0;
  const rows = (await batchesOf(req.clinicId, itemId, except)).filter((b) => Number(b.available) > 0);
  res.json({
    rows, stock_qty: Number(item.stock_qty), price: Number(item.price), mrp: Number(item.mrp), cost: Number(item.purchase_rate),
    pack_size: packSize(item.unit), rack: item.rack, box: item.box,
  });
});

router.get('/:id', async (req, res) => {
  res.json(await loadSale(req.clinicId, toId(req.params.id)));
});

// POST /api/sales { sale_date, customer_name, mobile, disc_percent, round_off: bool,
//                   lines: [{ item_id, stock_in_item_id?, sale_unit: 'pack' | 'unit', qty, price, disc_percent }] }
router.post('/', async (req, res) => {
  const id = await tx(async (q) => {
    await lockStock(q, req.clinicId);
    const { head, lines } = await clean(req.body, req.clinicId);
    const [clinic] = await q('SELECT code FROM clinics WHERE id = ?', [req.clinicId]);
    const saleNo = formatSaleNo(clinic.code, await nextSequence(q, req.clinicId, 'sale'));
    const saleId = await insertRow(q, 'sales', { ...head, sale_no: saleNo, clinic_id: req.clinicId, created_by: req.user.id });
    await applyLines(q, req.clinicId, req.user.id, saleId, saleNo, [], lines);
    return saleId;
  });
  res.status(201).json(await loadSale(req.clinicId, id));
});

router.put('/:id', async (req, res) => {
  const id = toId(req.params.id);
  await tx(async (q) => {
    await lockStock(q, req.clinicId);
    const [sale] = await q('SELECT sale_no FROM sales WITH (UPDLOCK) WHERE id = ? AND clinic_id = ? AND is_deleted = 0', [id, req.clinicId]);
    if (!sale) throw notFound('Sale');
    const [ret] = await q('SELECT TOP 1 return_no FROM sales_returns WHERE sale_id = ? AND clinic_id = ? AND is_deleted = 0', [id, req.clinicId]);
    if (ret) throw badRequest(`Sales Return ${ret.return_no} is made from this sale – it can no longer be changed`, 'VALIDATION');
    const { head, lines } = await clean(req.body, req.clinicId, id);
    const old = await q('SELECT item_id, qty FROM sale_items WHERE sale_id = ?', [id]);
    await q(
      `UPDATE sales SET sale_date = ?, customer_name = ?, mobile = ?, disc_percent = ?, sub_total = ?, discount_amount = ?,
              round_off = ?, total_amount = ?, updated_at = NOW() WHERE id = ?`,
      [head.sale_date, head.customer_name, head.mobile, head.disc_percent, head.sub_total, head.discount_amount, head.round_off, head.total_amount, id],
    );
    await applyLines(q, req.clinicId, req.user.id, id, sale.sale_no, old, lines);
  });
  res.json(await loadSale(req.clinicId, id));
});

// DELETE /api/sales/:id – Admin only, and not once a Sales Return is made from it; puts its packs back into stock.
// The sale and its lines stay in the database, marked deleted (who / when), and are left out everywhere.
router.delete('/:id', async (req, res) => {
  if (!isAdmin(req.user)) throw forbidden('Only an Admin can delete a sale');
  const id = toId(req.params.id);
  await tx(async (q) => {
    await lockStock(q, req.clinicId);
    const [sale] = await q('SELECT sale_no FROM sales WITH (UPDLOCK) WHERE id = ? AND clinic_id = ? AND is_deleted = 0', [id, req.clinicId]);
    if (!sale) throw notFound('Sale');
    const [ret] = await q('SELECT TOP 1 return_no FROM sales_returns WHERE sale_id = ? AND clinic_id = ? AND is_deleted = 0', [id, req.clinicId]);
    if (ret) throw badRequest(`Sales Return ${ret.return_no} is made from this sale – it can't be deleted`, 'VALIDATION');
    const old = await q('SELECT item_id, qty FROM sale_items WHERE sale_id = ?', [id]);
    await q('UPDATE sales SET is_deleted = 1, deleted_at = NOW(), deleted_by = ?, updated_at = NOW() WHERE id = ?', [req.user.id, id]);
    await applyLines(q, req.clinicId, req.user.id, id, sale.sale_no, old, null);
  });
  res.json({ ok: true });
});

export default router;
