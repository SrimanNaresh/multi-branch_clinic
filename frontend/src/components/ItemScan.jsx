// Pharmacy → Item → Scan: read the item names of a supplier's bill and add them to the Item list.
// One step: pick the Manufacturer, upload a photo / PDF (or take a photo) – every page is turned upright and
// read whole (OCR in the browser, the same reader as Three in One → Scan Bill), and the Item Name column is
// taken from it. No Select table / Match columns. A company's printed product list (S.No + Name, often two tables
// side by side; no Qty / Batch / MRP) is read too – see lib/billList.js; names it wasn't sure of are marked to check.
// First the Manufacturer is picked from the clinic's Manufacturer list (dbo.manufacturer_master, or + New) –
// every item added from this bill gets it.
// Only the item description (name) is taken. The names read come up in a list of just S.No · Manufacturer ·
// Item Description: the Manufacturer of each line is a dropdown of that same list (starting on the one picked
// first) and the description can be corrected (a cleared description leaves that line out). Names that are
// already items are left out of the list, so there are no repeats. The lines are saved one by one as new items
// (POST /items, unit "nos"); pack, MRP, GST … are filled in later on the item, and stock is not changed.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useT } from '../lib/i18n.jsx';
import { buildIndex, compact, extractBillRows, extractBillTable, extractItems, matchName } from '../lib/billScan.js';
import { autoMap } from '../lib/billColumns.js';
import { Button, Modal, useToast } from './ui.jsx';
import Icon from './Icon.jsx';
import RxListPicker from './RxListPicker.jsx';

let seq = 0;

/** One bill line → a list row; `exists` = an item with this name is in the list already */
function rowOf(name, manufacturer, index, sure = true) {
  return {
    key: `s${++seq}`,
    name: String(name || '').trim().slice(0, 200),
    manufacturer,
    exists: !!matchName(name, index).exact,
    check: !sure,      // faint print: compare with the paper
    error: '',
  };
}

/** The item names on one page as read (layout from the reader): the bill's Item Name column when it has a
 *  header row, else the item lines that could be told apart */
function namesOf({ text, layout }) {
  const table = extractBillTable(layout);
  if (table?.rows.length) {
    const col = autoMap(table).name;
    if (col != null) return table.rows.map((cells) => cells[col]);
  }
  const rows = extractBillRows(layout)?.rows;
  return (rows?.length ? rows : extractItems(text, layout, { column: false })).map((f) => f.name);
}

/** The item names on one upright page: a printed product list's, else a bill's → [{ name, sure }] */
async function readNames(ocr, page, percent) {
  const list = await ocr.readList(page);
  if (list.length) return list;
  // a bill: read without its table lines; if hardly anything came of that, as it is
  let names = namesOf(await ocr.read(page, null, percent, true));
  if (names.length < 3) {
    const plain = namesOf(await ocr.read(page, null, percent));
    if (plain.length > names.length) names = plain;
  }
  return names.map((name) => ({ name, sure: true }));
}

export default function ItemScanButton() {
  const { t } = useT();
  const toast = useToast();
  const [scanning, setScanning] = useState(false);
  const [rows, setRows] = useState(null);
  const [saving, setSaving] = useState(false);
  const [manufacturer, setManufacturer] = useState('');
  const [splitting, setSplitting] = useState(null);  // key of the line whose name is being split
  const [skipped, setSkipped] = useState(0);       // names left out because they are items already
  const [mfrList, setMfrList] = useState({ rows: [], added: [] });   // the clinic's Manufacturer list

  const [busy, setBusy] = useState(null);         // { stage, percent } while a bill is read
  const [scanError, setScanError] = useState('');
  const fileRef = useRef(null);
  const photoRef = useRef(null);
  const ocrRef = useRef(null);

  // the reader is made when the pop-up opens (its first use downloads the language data) and closed with it
  const getOcr = () => {
    if (!ocrRef.current) {
      const p = import('../lib/billOcr.js').then((m) => m.createOcr());
      ocrRef.current = p;
      p.catch(() => { if (ocrRef.current === p) ocrRef.current = null; });
    }
    return ocrRef.current;
  };
  const closeOcr = () => { const o = ocrRef.current; ocrRef.current = null; o?.then((r) => r.done()).catch(() => {}); };
  useEffect(() => closeOcr, []);

  async function openScan() {
    setScanError('');
    setScanning(true);
    getOcr();
    try { setMfrList(await api('/visits/manufacturer-options')); } catch { /* + New still works */ }
  }
  const closeScan = () => { if (!busy) { setScanning(false); closeOcr(); } };

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanError('');
    try {
      setBusy({ stage: t('scan.opening'), percent: null });
      const { loadBillPages, rotateCanvas } = await import('../lib/billOcr.js');
      const pages = await loadBillPages(file);
      setBusy({ stage: t('scan.loadingOcr'), percent: null });
      const ocr = await getOcr();
      const names = [];
      let deg = null;
      for (const [i, page] of pages.entries()) {
        const of = pages.length > 1 ? ` (${t('scan.pageOf', { n: i + 1, of: pages.length })})` : '';
        setBusy({ stage: t('scan.turningAll') + of, percent: null });
        deg = await ocr.uprightAngle(page, deg);
        setBusy({ stage: t('scan.readingWhole') + of, percent: null });
        names.push(...await readNames(ocr, rotateCanvas(page, deg), (percent) => setBusy((b) => (b ? { ...b, percent } : b))));
      }
      let index = [];
      try { index = buildIndex((await api('/ips/items')).rows); } catch { /* no repeat check then: every line ticked */ }
      const seen = new Set();
      const read = names.map((n) => rowOf(n.name, manufacturer.trim(), index, n.sure))
        .filter((r) => { const k = compact(r.name); if (!k || seen.has(k)) return false; seen.add(k); return true; });
      if (!read.length) { setScanError(t('itemScan.none')); return; }
      const found = read.filter((r) => !r.exists);
      if (!found.length) { setScanError(t('itemScan.allExist', { n: read.length })); return; }
      setSkipped(read.length - found.length);
      setSplitting(null);
      setRows(found);
      setScanning(false);
    } catch (err) {
      setScanError(err.message || t('scan.cantRead'));
    } finally {
      setBusy(null);
    }
  }

  const set = (key, field, value) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [field]: value, error: '', check: field === 'name' ? false : r.check } : r)));
  /** Split a line's name before its i-th character: the rest becomes a new line under it */
  const splitAt = (key, i) => {
    setRows((rs) => rs.flatMap((r) => {
      if (r.key !== key) return [r];
      const [a, b] = [r.name.slice(0, i).trim(), r.name.slice(i).trim()];
      return a && b ? [{ ...r, name: a, error: '' }, { ...r, key: `s${++seq}`, name: b, error: '' }] : [r];
    }));
    setSplitting(null);
  };
  const toCheck = rows?.filter((r) => r.check && r.name.trim()).length || 0;
  const picked = rows?.filter((r) => r.name.trim()) || [];    // a cleared description leaves the line out

  async function save() {
    setSaving(true);
    let added = 0;
    const left = [];
    for (const r of picked) {
      try {
        await api('/items', {
          method: 'POST',
          body: { name: r.name.trim(), manufacturer: r.manufacturer.trim(), unit: 'nos', status: 'active' },
        });
        added += 1;
      } catch (err) {
        left.push({ ...r, error: err.message });
      }
    }
    setSaving(false);
    if (added) toast(t('itemScan.added', { n: added }));
    if (left.length) { toast(t('itemScan.someFailed', { n: left.length }), 'error'); setRows(left); setSkipped(0); }
    else setRows(null);
  }

  // the clinic's Manufacturer list for each line's dropdown (the line's own value kept, even if not in the list)
  const mfrOptions = (current) => {
    const all = [...(mfrList.rows || [])];
    if (current && !all.some((m) => m.toLowerCase() === current.toLowerCase())) all.unshift(current);
    return all;
  };

  const cell = (r, field, props = {}) => (
    <input className={`scan-item-${field}`} value={r[field]} disabled={saving} onChange={(e) => set(r.key, field, e.target.value)} {...props} />
  );

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={openScan}><Icon name="scan" size={15} /> {t('itemScan.button')}</Button>
      {scanning && (
        <Modal title={t('itemScan.modalTitle')} onClose={closeScan}>
          <div className="scan-bill">
            <input ref={fileRef} type="file" accept="image/*,application/pdf,.pdf" hidden onChange={onFile} />
            <input ref={photoRef} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
            <div className="field item-scan-mfr">
              <span className="field-label">{t('items.manufacturer')} *</span>
              <RxListPicker kind="manufacturer" label={t('items.manufacturer')} value={manufacturer} list={mfrList}
                onChange={setManufacturer} onListChange={setMfrList} disabled={!!busy} />
            </div>
            {busy ? (
              <div className="scan-progress">
                <div className="scan-progress-head"><Icon name="scan" size={14} /> {busy.stage}{busy.percent != null && <span>{busy.percent}%</span>}</div>
                <div className="scan-progress-bar"><span className={busy.percent == null ? 'busy' : ''} style={busy.percent != null ? { width: `${busy.percent}%` } : undefined} /></div>
              </div>
            ) : (
              <div className="scan-drop">
                <span className="scan-drop-icon"><Icon name="scan" size={30} /></span>
                <b>{t('scan.uploadTitle')}</b>
                <p className={manufacturer.trim() ? '' : 'scan-warn'}>{manufacturer.trim() ? t('itemScan.uploadHint') : t('itemScan.pickMfrFirst')}</p>
                <div className="scan-drop-buttons">
                  <Button type="button" variant="ghost" className="scan-photo-btn" disabled={!manufacturer.trim()} onClick={() => photoRef.current?.click()}><Icon name="camera" size={16} /> {t('scan.takePhoto')}</Button>
                  <Button type="button" disabled={!manufacturer.trim()} onClick={() => fileRef.current?.click()}><Icon name="upload" size={16} /> {t('scan.uploadBtn')}</Button>
                </div>
              </div>
            )}
            {scanError && <div className="alert alert-error">{scanError}</div>}
          </div>
        </Modal>
      )}

      {rows && (
        <Modal title={t('itemScan.listTitle', { n: rows.length })} onClose={() => !saving && setRows(null)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setRows(null)} disabled={saving}>{t('common.cancel')}</Button>
              <Button onClick={save} loading={saving} disabled={!picked.length}><Icon name="plus" size={16} /> {t('itemScan.addN', { n: picked.length })}</Button>
            </>
          )}>
          <p className="muted">{t('itemScan.lead')}{skipped > 0 && ` ${t('itemScan.skipped', { n: skipped })}`}</p>
          {toCheck > 0 && <p className="scan-warn">{t('itemScan.check', { n: toCheck })}</p>}
          <div className="table-wrap import-preview item-scan-list">
            <table className="table">
              <thead>
                <tr><th className="item-scan-no">{t('itemScan.sno')}</th><th>{t('items.manufacturer')}</th><th>{t('itemScan.description')}</th></tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.key} className={`${r.error ? 'row-error' : ''} ${r.check ? 'item-scan-check' : ''} ${r.name.trim() ? '' : 'item-scan-off'}`}>
                    <td className="item-scan-no" data-label={t('itemScan.sno')}>{i + 1}</td>
                    <td data-label={t('items.manufacturer')}>
                      <select className="scan-item-manufacturer" value={r.manufacturer} disabled={saving}
                        onChange={(e) => set(r.key, 'manufacturer', e.target.value)}>
                        {mfrOptions(r.manufacturer).map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </td>
                    <td data-label={t('itemScan.description')}>
                      <div className="item-scan-name">
                        {cell(r, 'name', { maxLength: 200 })}
                        <Button type="button" variant="ghost" size="sm" disabled={saving || r.name.trim().length < 2} aria-expanded={splitting === r.key}
                          title={t('itemScan.splitHint')} onClick={() => setSplitting((k) => (k === r.key ? null : r.key))}>{t('itemScan.split')}</Button>
                      </div>
                      {splitting === r.key && (
                        <div className="item-scan-split">
                          <small className="muted">{t('itemScan.splitHint')}</small>
                          <div>
                            {[...r.name].map((ch, at) => (
                              <button key={at} type="button" disabled={saving || !r.name.slice(0, at).trim() || !r.name.slice(at).trim() || ch === ' '}
                                onClick={() => splitAt(r.key, at)}>{ch}</button>
                            ))}
                          </div>
                        </div>
                      )}
                      {r.error && <small className="field-error">{r.error}</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">{t('itemScan.hint')}</p>
        </Modal>
      )}
    </>
  );
}
