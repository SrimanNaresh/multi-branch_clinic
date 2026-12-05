// Registration → Patient Bulk Update (Super Admin): the patient list as an editable table, Patient ID included.
// Change values in as many rows as needed (across pages and searches – changes are kept until saved or discarded),
// then one Save updates them all. Changed cells are highlighted; if any row is wrong nothing is saved and that row
// shows why.
// Columns button: show / hide, move up / down and align (left / centre / right) each column; drag a heading's right
// edge to widen it (double-click the edge for its normal width). Kept on this PC (localStorage).
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useT } from '../../lib/i18n.jsx';
import { arrowMove } from '../../lib/tableKeys.js';
import { fmtDate } from '../../lib/format.js';
import { Button, Card, Empty, ErrorBox, Input, Loading, Modal, PageHeader, Pagination, SearchBox, Select, useAsync, useDebounced, useToast } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import Attachments from '../../components/Attachments.jsx';
import { BLOOD_GROUPS } from '../../../../shared/patientImport.js';

// [field, label key, input kind, normal width px, normal alignment]; Patient ID is always shown and always first
const FIELDS = [
  ['patient_code', 'field.patientId', 'code', 120, 'left'],
  ['name', 'field.name', 'text', 200, 'left'],
  ['gender', 'field.gender', 'gender', 110, 'left'],
  ['age_years', 'field.age', 'num', 80, 'right'],
  ['dob', 'field.dob', 'date', 150, 'left'],
  ['mobile', 'field.mobile', 'text', 130, 'left'],
  ['alt_mobile', 'field.altMobile', 'text', 130, 'left'],
  ['email', 'field.email', 'text', 200, 'left'],
  ['blood_group', 'field.bloodGroup', 'blood', 100, 'left'],
  ['city', 'field.city', 'text', 130, 'left'],
  ['address', 'field.address', 'text', 220, 'left'],
  ['status', 'field.status', 'status', 110, 'left'],
  ['created_at', 'patients.registeredOn', 'readonly', 120, 'left'],
  ['file_count', 'patients.files', 'files', 80, 'center'],   // folder icon: upload / view the patient's reports
];
const FIXED = 'patient_code';
const CODE_RE = /^[A-Z0-9][A-Z0-9-]{0,19}$/;   // same rule as the server
const ALIGNS = [['left', 'pbulk.alignLeft', '⇤'], ['center', 'pbulk.alignCenter', '↔'], ['right', 'pbulk.alignRight', '⇥']];
const STORE = 'sc_pbulk_cols';
const EMPTY_LAYOUT = { hidden: [], order: [], align: {}, widths: {} };
function loadLayout() {
  try { return { ...EMPTY_LAYOUT, ...(JSON.parse(localStorage.getItem(STORE)) || {}) }; } catch { return EMPTY_LAYOUT; }
}

/** Column layout of this grid: order, hidden, alignment and width per column, kept on this PC */
function useColumnLayout() {
  const [layout, setLayoutState] = useState(loadLayout);
  const setLayout = (fn) => setLayoutState((prev) => {
    const next = fn(prev);
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  // every column in its order: saved order first (unknown keys dropped), new columns after; Patient ID always first
  const byKey = Object.fromEntries(FIELDS.map((f) => [f[0], f]));
  const rest = [...layout.order.filter((k) => byKey[k] && k !== FIXED), ...FIELDS.map((f) => f[0]).filter((k) => k !== FIXED && !layout.order.includes(k))];
  const all = [FIXED, ...rest].map((k) => byKey[k]);
  const hidden = new Set(layout.hidden.filter((k) => k !== FIXED));
  const visible = all.filter((f) => !hidden.has(f[0]));
  const widthOf = (f) => Number(layout.widths[f[0]]) || f[3];
  const alignOf = (f) => layout.align[f[0]] || f[4];

  const toggle = (key) => setLayout((l) => ({
    ...l, hidden: l.hidden.includes(key) ? l.hidden.filter((k) => k !== key) : [...l.hidden, key],
  }));
  const move = (key, dir) => setLayout((l) => {
    const order = rest.slice();
    const i = order.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return l;
    [order[i], order[j]] = [order[j], order[i]];
    return { ...l, order };
  });
  const setAlign = (key, align) => setLayout((l) => ({ ...l, align: { ...l.align, [key]: align } }));
  const setWidth = (key, w) => setLayout((l) => ({ ...l, widths: { ...l.widths, [key]: w } }));
  const resetWidth = (key) => setLayout((l) => { const widths = { ...l.widths }; delete widths[key]; return { ...l, widths }; });
  const reset = () => setLayout(() => EMPTY_LAYOUT);

  /** Drag a heading's right edge: the column follows the pointer (the grid scrolls sideways when wider than the screen) */
  function startResize(e, f) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const w0 = widthOf(f);
    const onMove = (ev) => setWidth(f[0], Math.max(50, Math.min(600, Math.round(w0 + ev.clientX - startX))));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('col-resizing');
    };
    document.body.classList.add('col-resizing');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  return { all, visible, hidden, widthOf, alignOf, toggle, move, setAlign, resetWidth, reset, startResize };
}
const asText = (v, kind) => {
  if (v == null) return '';
  if (kind === 'date') return String(v).slice(0, 10);
  return String(v);
};

export default function PatientBulk() {
  const { t } = useT();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [edits, setEdits] = useState({});         // { patientId: { field: value } } – only what differs from the saved patient
  const [originals, setOriginals] = useState({}); // { patientId: patient } for every edited patient (for messages)
  const [rowErrors, setRowErrors] = useState({}); // { patientId: message } from the last Save
  const [saving, setSaving] = useState(false);
  // Patient ID checks, done when the user leaves the cell: { patientId: { message, patient? } }; a row here blocks Save
  const [codeErrors, setCodeErrors] = useState({});
  const [dupe, setDupe] = useState(null);
  const [files, setFiles] = useState(null);       // patient whose Files pop-up is open         // { row, code, patient } – the pop-up for an ID another patient has
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const cols = useColumnLayout();
  const [colsOpen, setColsOpen] = useState(false);
  const colsBox = useRef(null);
  useEffect(() => {
    if (!colsOpen) return undefined;
    const close = (e) => { if (!colsBox.current?.contains(e.target)) setColsOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setColsOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [colsOpen]);
  const dq = useDebounced(q);
  const [sort, setSort] = useState('code');       // Patient ID ascending; click the heading for descending
  const list = useAsync(() => api('/patients', { query: { q: dq, page, limit: 50, sort } }), [dq, page, sort]);
  const changedCount = Object.keys(edits).length;
  const [gaps, setGaps] = useState(null);          // GET /patients/code-gaps – missing numbers + patients with odd IDs
  const [gapsOpen, setGapsOpen] = useState(false);
  const [fillMode, setFillMode] = useState('gap'); // 'gap' = lowest missing number first, 'next' = after the range
  const [newPatient, setNewPatient] = useState(null); // { code, range } – a missing ID clicked: register a patient with it

  async function loadGaps() {
    try {
      const g = await api('/patients/code-gaps');
      setGaps(g);
      return g;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    }
  }

  /**
   * Generate a free Patient ID (clinic format, e.g. CLA-0105) for each patient in `rows` and put it in the grid as
   * a change (saved with Save changes). Numbers already typed for other rows of this save are skipped.
   */
  async function generateIds(rows) {
    const g = gaps || await loadGaps();
    if (!g) return;
    const re = new RegExp(`^${g.prefix.replace(/[^A-Z0-9]/gi, '\\$&')}-(\\d{1,9})$`, 'i');
    const taken = new Set();
    for (const [id, f] of Object.entries(editsRef.current)) {
      if (rows.some((r) => r.id === Number(id))) continue;
      const m = re.exec(f.patient_code || '');
      if (m) taken.add(Number(m[1]));
    }
    for (const n of g.held) taken.add(n);   // an inactive patient still has it
    const missing = g.missing.filter((n) => !taken.has(n));
    let next = g.next;
    const pad = (n) => fmtCode(g, n);
    for (const r of rows) {
      let n;
      if (fillMode === 'gap' && missing.length) n = missing.shift();
      else { while (taken.has(next)) next += 1; n = next; next += 1; }
      taken.add(n);
      setValue(r, 'patient_code', 'code', pad(n));
      setCodeError(r.id, null);
    }
    toast(t('pbulk.generated', { n: rows.length }));
  }

  const valueOf = (p, field, kind) => (edits[p.id] && field in edits[p.id] ? edits[p.id][field] : asText(p[field], kind));
  function setValue(p, field, kind, raw) {
    const value = kind === 'code' ? raw.toUpperCase() : raw;
    setEdits((all) => {
      const row = { ...(all[p.id] || {}) };
      if (value === asText(p[field], kind)) delete row[field]; else row[field] = value;
      const next = { ...all };
      if (Object.keys(row).length) next[p.id] = row; else delete next[p.id];
      return next;
    });
    setOriginals((o) => (o[p.id] ? o : { ...o, [p.id]: p }));
    if (field === 'patient_code') setCodeError(p.id, null);
    setRowErrors((e) => {
      if (!e[p.id]) return e;
      const next = { ...e };
      delete next[p.id];
      return next;
    });
  }

  function setCodeError(id, err) {
    setCodeErrors((all) => {
      if (!err && !all[id]) return all;
      const next = { ...all };
      if (err) next[id] = err; else delete next[id];
      return next;
    });
  }

  /**
   * Check the Patient ID typed for row p (when the user leaves the cell): format, not given to another row of
   * this save, and not used by another patient of the clinic – then the pop-up shows that patient.
   * An ID whose owner gets a new ID in this same save is free (a swap).
   */
  async function checkCode(p) {
    const code = editsRef.current[p.id]?.patient_code;
    if (code === undefined) return setCodeError(p.id, null);
    if (!code) return setCodeError(p.id, { message: t('pbulk.codeRequired') });
    if (!CODE_RE.test(code)) return setCodeError(p.id, { message: t('pbulk.codeFormat') });
    const twin = Object.entries(editsRef.current).find(([id, f]) => Number(id) !== p.id && f.patient_code === code);
    if (twin) return setCodeError(p.id, { message: t('pbulk.codeInSave', { code, name: originals[twin[0]]?.name || `#${twin[0]}` }) });
    try {
      const { patient } = await api('/patients/by-code', { query: { code } });
      if (editsRef.current[p.id]?.patient_code !== code) return undefined;   // changed again while checking
      const ownerNew = patient && editsRef.current[patient.id]?.patient_code;
      if (!patient || patient.id === p.id || (ownerNew && ownerNew !== patient.patient_code)) return setCodeError(p.id, null);
      setCodeError(p.id, { message: t('pbulk.codeUsed', { code, name: patient.name }), patient, code });
      setDupe({ row: p, code, patient });
    } catch (err) {
      toast(err.message, 'error');
    }
    return undefined;
  }

  function discard() {
    setEdits({});
    setOriginals({});
    setRowErrors({});
    setCodeErrors({});
  }

  async function save() {
    if (Object.keys(codeErrors).length) { toast(t('pbulk.fixIds'), 'error'); return; }
    setSaving(true);
    try {
      const rows = Object.entries(edits).map(([id, f]) => ({ id: Number(id), ...f }));
      const r = await api('/patients/bulk', { method: 'POST', body: { rows } });
      toast(t('pbulk.saved', { n: r.updated }));
      discard();
      list.reload();
    } catch (err) {
      if (err.code === 'BULK_INVALID' && Array.isArray(err.details)) {
        setRowErrors(Object.fromEntries(err.details.map((d) => [d.id, d.message])));
      }
      toast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  const errorList = Object.entries(rowErrors);
  const codeErrorList = Object.entries(codeErrors);

  function cell(p, f, label, kind, align) {
    if (kind === 'readonly') return <span className="muted">{fmtDate(p[f])}</span>;
    if (kind === 'files') {
      return (
        <button type="button" className="icon-btn files-btn" title={t('attach.patientTitle')}
          aria-label={`${p.patient_code} – ${t('attach.patientTitle')}`} onClick={() => setFiles(p)}>
          <Icon name="folder" size={18} />
          {p.file_count > 0 && <span className="files-count">{p.file_count}</span>}
        </button>
      );
    }
    const value = valueOf(p, f, kind);
    const changed = edits[p.id] && f in edits[p.id];
    const bad = kind === 'code' && codeErrors[p.id];
    const props = {
      'aria-label': `${p.patient_code} – ${t(label)}`,
      className: `bulk-${f} ${changed ? 'bulk-cell-changed' : ''} ${bad ? 'bulk-cell-error' : ''}`,
      title: bad ? bad.message : undefined,
      style: { textAlign: align },
      value,
      onChange: (e) => setValue(p, f, kind, e.target.value),
    };
    if (kind === 'gender') {
      return (
        <select {...props}>
          <option value="">—</option>
          {['M', 'F', 'O'].map((g) => <option key={g} value={g}>{t(`gender.${g}`)}</option>)}
        </select>
      );
    }
    if (kind === 'blood') {
      return (
        <select {...props}>
          <option value="">—</option>
          {BLOOD_GROUPS.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
      );
    }
    if (kind === 'status') {
      return (
        <select {...props}>
          <option value="active">{t('status.active')}</option>
          <option value="inactive">{t('status.inactive')}</option>
        </select>
      );
    }
    if (kind === 'num') return <input {...props} type="number" min="0" max="130" step="1" inputMode="numeric" />;
    if (kind === 'date') return <input {...props} type="date" />;
    if (kind === 'code') return <input {...props} type="text" maxLength={20} aria-invalid={bad ? true : undefined} onBlur={() => checkCode(p)} />;
    return <input {...props} type="text" />;
  }

  return (
    <>
      <PageHeader compact title={t('menu.patientBulkUpdate')} subtitle={t('pbulk.subtitle')}
        actions={(
          <>
            <span className="ips-cols" ref={colsBox}>
              <Button size="sm" variant="ghost" className={colsOpen ? 'on' : ''} aria-expanded={colsOpen} onClick={() => setColsOpen((o) => !o)}>
                <Icon name="grip" size={15} /> {t('ips.columns')}
              </Button>
              {colsOpen && (
                <div className="ips-cols-menu pbulk-cols-menu" role="dialog" aria-label={t('ips.columns')}>
                  <p className="muted">{t('pbulk.columnsHint')}</p>
                  <div className="pbulk-cols-list">
                    {cols.all.map((f, i) => {
                      const [key, label] = f;
                      const fixed = key === FIXED;
                      return (
                        <div key={key} className={`pbulk-cols-row ${cols.hidden.has(key) ? 'off' : ''}`}>
                          <label className="ips-cols-item">
                            <input type="checkbox" checked={!cols.hidden.has(key)} disabled={fixed} onChange={() => cols.toggle(key)} />
                            {t(label)}
                          </label>
                          <span className="pbulk-cols-btns">
                            <button type="button" className="icon-btn" disabled={fixed || i <= 1} title={t('pbulk.moveUp')} aria-label={`${t(label)} – ${t('pbulk.moveUp')}`}
                              onClick={() => cols.move(key, -1)}>↑</button>
                            <button type="button" className="icon-btn" disabled={fixed || i === cols.all.length - 1} title={t('pbulk.moveDown')} aria-label={`${t(label)} – ${t('pbulk.moveDown')}`}
                              onClick={() => cols.move(key, 1)}>↓</button>
                          </span>
                          <span className="pbulk-cols-btns pbulk-align" role="group" aria-label={`${t(label)} – ${t('pbulk.align')}`}>
                            {ALIGNS.map(([a, aLabel, sym]) => (
                              <button key={a} type="button" className={`icon-btn ${cols.alignOf(f) === a ? 'on' : ''}`} title={t(aLabel)}
                                aria-label={`${t(label)} – ${t(aLabel)}`} aria-pressed={cols.alignOf(f) === a} onClick={() => cols.setAlign(key, a)}>{sym}</button>
                            ))}
                          </span>
                          <span className="pbulk-cols-w muted">{cols.widthOf(f)} px</span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="ips-cols-actions">
                    <Button size="sm" variant="ghost" onClick={cols.reset}>{t('pbulk.resetLayout')}</Button>
                  </div>
                </div>
              )}
            </span>
            {changedCount > 0 && (
              <Button size="sm" variant="ghost" onClick={discard} disabled={saving}>{t('bulk.discard')}</Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => { setGapsOpen(true); loadGaps(); }}>
              <Icon name="search" size={15} /> {t('pbulk.missingIds')}
            </Button>
            <Button size="sm" onClick={save} loading={saving} disabled={!changedCount || codeErrorList.length > 0}>
              <Icon name="check" size={15} /> {changedCount ? t('pbulk.saveN', { n: changedCount }) : t('bulk.save')}
            </Button>
          </>
        )} />
      <Card className="crud-compact">
        <div className="toolbar">
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder={t('patients.searchHint')} />
          {changedCount > 0 && <span className="bulk-pending">{t('pbulk.pending', { n: changedCount })}</span>}
          {list.data && (
            <span className="pbulk-top-pager">
              <Pagination page={list.data.page} limit={list.data.limit} total={list.data.total} onPage={setPage} />
            </span>
          )}
        </div>
        {codeErrorList.length > 0 && (
          <div className="alert alert-error">
            {codeErrorList.map(([id, e]) => (
              <div key={id}>
                <b>{originals[id] ? `${originals[id].patient_code} – ${originals[id].name}` : `#${id}`}</b>: {e.message}{' '}
                {originals[id] && (
                  <Button size="sm" variant="ghost" onClick={() => generateIds([originals[id]])}>{t('pbulk.generateId')}</Button>
                )}
                {e.patient && (
                  <Button size="sm" variant="ghost" onClick={() => setDupe({ row: originals[id], code: e.code, patient: e.patient })}>
                    {t('pbulk.showPatient')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {errorList.length > 0 && (
          <div className="alert alert-error">
            {errorList.map(([id, msg]) => (
              <div key={id}><b>{originals[id] ? `${originals[id].patient_code} – ${originals[id].name}` : `#${id}`}</b>: {msg}</div>
            ))}
          </div>
        )}
        {list.loading && !list.data ? <Loading /> : <ErrorBox error={list.error} onRetry={list.reload} />}
        {list.data && (list.data.rows.length ? (
          <>
            <div className="table-wrap po-lines bulk-grid patient-bulk">
              <table className="table" style={{ width: cols.visible.reduce((s, f) => s + cols.widthOf(f), 0) }}>
                <colgroup>
                  {cols.visible.map((f) => <col key={f[0]} style={{ width: cols.widthOf(f) }} />)}
                </colgroup>
                <thead>
                  <tr>
                    {cols.visible.map((f) => (
                      <th key={f[0]} style={{ textAlign: cols.alignOf(f) }}>
                        {f[0] === FIXED ? (
                          <button type="button" className="th-sort" title={t('pbulk.sortHint')}
                            onClick={() => { setSort((o) => (o === 'code' ? 'code_desc' : 'code')); setPage(1); }}>
                            {t(f[1])} <span aria-hidden="true">{sort === 'code' ? '▲' : '▼'}</span>
                            <span className="sr-only">{sort === 'code' ? t('pbulk.sortAsc') : t('pbulk.sortDesc')}</span>
                          </button>
                        ) : t(f[1])}
                        <span className="col-resize" title={t('ips.dragWiden')} aria-hidden="true"
                          onPointerDown={(e) => cols.startResize(e, f)} onDoubleClick={() => cols.resetWidth(f[0])} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody onKeyDown={arrowMove}>
                  {list.data.rows.map((p) => (
                    <tr key={p.id} className={`${edits[p.id] ? 'bulk-changed' : ''} ${rowErrors[p.id] ? 'bulk-error' : ''}`}
                      title={rowErrors[p.id] || undefined}>
                      {cols.visible.map((f) => (
                        <td key={f[0]} style={{ textAlign: cols.alignOf(f) }}>{cell(p, f[0], f[1], f[2], cols.alignOf(f))}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={list.data.page} limit={list.data.limit} total={list.data.total} onPage={setPage} />
          </>
        ) : <Empty>{t('common.noRecords')}</Empty>)}
      </Card>
      {files && (
        <Modal title={`${t('attach.patientTitle')} – ${files.patient_code}`} onClose={() => { setFiles(null); list.reload(); }}>
          <Attachments patient={{ id: files.id, name: files.name }} canEdit />
        </Modal>
      )}
      {gapsOpen && (
        <MissingIdsModal gaps={gaps} edits={edits} fillMode={fillMode} onFillMode={setFillMode}
          onRefresh={loadGaps} onGenerate={generateIds} onPick={(code, range) => setNewPatient({ code, range })}
          onClose={() => setGapsOpen(false)} />
      )}
      {newPatient && (
        <NewWithIdModal code={newPatient.code} range={newPatient.range} onClose={() => setNewPatient(null)}
          onCreated={() => { setNewPatient(null); loadGaps(); list.reload(); }} />
      )}
      {dupe && (
        <DuplicateIdModal dupe={dupe} onClose={() => setDupe(null)}
          onUndo={() => {
            setValue(dupe.row, 'patient_code', 'code', dupe.row.patient_code);
            setDupe(null);
          }}
          onUpdated={() => {
            setDupe(null);
            list.reload();
            checkCode(dupe.row);   // the typed ID may be free now
          }} />
      )}
    </>
  );
}

// the details of the patient who already has the typed Patient ID, editable; Update saves that patient now
const EDIT_FIELDS = ['patient_code', 'name', 'gender', 'age_years', 'dob', 'mobile', 'alt_mobile', 'blood_group', 'city', 'address', 'status'];
function DuplicateIdModal({ dupe, onClose, onUndo, onUpdated }) {
  const { t } = useT();
  const toast = useToast();
  const { patient, row, code } = dupe;
  const start = Object.fromEntries(EDIT_FIELDS.map((f) => [f, asText(patient[f], f === 'dob' ? 'date' : 'text')]));
  const [v, setV] = useState(start);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const bind = (f, upper) => ({
    value: v[f],
    onChange: (e) => { const val = upper ? e.target.value.toUpperCase() : e.target.value; setV((o) => ({ ...o, [f]: val })); setError(null); },
  });
  const changed = EDIT_FIELDS.filter((f) => v[f] !== start[f]);

  async function update() {
    if (!changed.length) { setError(t('pbulk.nothingChanged')); return; }
    if (v.patient_code && !CODE_RE.test(v.patient_code)) { setError(t('pbulk.codeFormat')); return; }
    setSaving(true);
    try {
      await api('/patients/bulk', { method: 'POST', body: { rows: [{ id: patient.id, ...Object.fromEntries(changed.map((f) => [f, v[f]])) }] } });
      toast(t('pbulk.ownerUpdated', { code: v.patient_code, name: v.name }));
      onUpdated();
    } catch (err) {
      setError(err.code === 'BULK_INVALID' && err.details?.length ? err.details.map((d) => d.message).join(' · ') : err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal wide title={t('pbulk.dupeTitle', { code })} onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onUndo} disabled={saving}>{t('pbulk.undoMine', { code: row.patient_code })}</Button>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.close')}</Button>
          <Button onClick={update} loading={saving} disabled={!changed.length}><Icon name="check" size={15} /> {t('pbulk.updatePatient')}</Button>
        </>
      )}>
      <div className="alert alert-error">
        {t('pbulk.dupeMsg', { code, name: patient.name, mine: `${row.patient_code} – ${row.name}` })}
      </div>
      <p className="muted pbulk-dupe-hint">{t('pbulk.dupeHint')}</p>
      <div className="form-grid cols-4">
        <Input label={t('field.patientId')} required maxLength={20} {...bind('patient_code', true)} />
        <Input label={t('field.name')} required {...bind('name')} />
        <Select label={t('field.gender')} placeholder="—" options={['M', 'F', 'O'].map((g) => ({ value: g, label: t(`gender.${g}`) }))} {...bind('gender')} />
        <Input label={t('field.age')} type="number" min="0" max="130" {...bind('age_years')} />
        <Input label={t('field.dob')} type="date" {...bind('dob')} />
        <Input label={t('field.mobile')} required {...bind('mobile')} />
        <Input label={t('field.altMobile')} {...bind('alt_mobile')} />
        <Select label={t('field.bloodGroup')} placeholder="—" options={BLOOD_GROUPS.map((b) => ({ value: b, label: b }))} {...bind('blood_group')} />
        <Input label={t('field.city')} {...bind('city')} />
        <Input label={t('field.address')} {...bind('address')} />
        <Select label={t('field.status')} options={[{ value: 'active', label: t('status.active') }, { value: 'inactive', label: t('status.inactive') }]} {...bind('status')} />
        <Input label={t('patients.registeredOn')} value={fmtDate(patient.created_at)} readOnly disabled />
      </div>
      {error && <div className="alert alert-error pbulk-dupe-error">{error}</div>}
    </Modal>
  );
}

// Missing IDs → click a number: register a new patient with that Patient ID (saved at once). For a range chip the
// first number is filled in; the ID can be changed to any other free number.
const NEW_FIELDS = ['patient_code', 'name', 'gender', 'age_years', 'dob', 'mobile', 'alt_mobile', 'email', 'blood_group', 'city', 'address'];
function NewWithIdModal({ code, range, onClose, onCreated }) {
  const { t } = useT();
  const toast = useToast();
  const [v, setV] = useState(() => ({ ...Object.fromEntries(NEW_FIELDS.map((f) => [f, ''])), patient_code: code }));
  const [error, setError] = useState(null);
  const [dupes, setDupes] = useState(null);   // same name + mobile already registered → Register anyway
  const [saving, setSaving] = useState(false);
  const bind = (f, upper) => ({
    value: v[f],
    onChange: (e) => { const val = upper ? e.target.value.toUpperCase() : e.target.value; setV((o) => ({ ...o, [f]: val })); setError(null); setDupes(null); },
  });

  async function create(force) {
    if (!CODE_RE.test(v.patient_code)) { setError(t('pbulk.codeFormat')); return; }
    if (!v.name.trim() || !v.mobile.trim()) { setError(t('pbulk.nameMobileRequired')); return; }
    setSaving(true);
    try {
      const body = Object.fromEntries(Object.entries(v).filter(([, val]) => String(val).trim() !== '').map(([k, val]) => [k, String(val).trim()]));
      const p = await api('/patients/with-id', { method: 'POST', body: { ...body, ...(force ? { force: true } : {}) } });
      toast(t('pbulk.newCreated', { code: p.patient_code, name: p.name }));
      onCreated(p);
    } catch (err) {
      if (err.code === 'POSSIBLE_DUPLICATE') setDupes(err.details || []);
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal wide title={t('pbulk.newTitle', { code: v.patient_code || code })} onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          {dupes && <Button variant="ghost" onClick={() => create(true)} loading={saving}>{t('pbulk.registerAnyway')}</Button>}
          <Button onClick={() => create(false)} loading={saving}><Icon name="check" size={15} /> {t('pbulk.newSave')}</Button>
        </>
      )}>
      <p className="muted pbulk-dupe-hint">{range ? t('pbulk.newRangeHint', { range }) : t('pbulk.newHint')}</p>
      <form className="form-grid cols-4" onSubmit={(e) => { e.preventDefault(); create(false); }}>
        <Input label={t('field.patientId')} required maxLength={20} {...bind('patient_code', true)} />
        <Input label={t('field.name')} required autoFocus {...bind('name')} />
        <Select label={t('field.gender')} placeholder="—" options={['M', 'F', 'O'].map((g) => ({ value: g, label: t(`gender.${g}`) }))} {...bind('gender')} />
        <Input label={t('field.age')} type="number" min="0" max="130" {...bind('age_years')} />
        <Input label={t('field.dob')} type="date" {...bind('dob')} />
        <Input label={t('field.mobile')} required {...bind('mobile')} />
        <Input label={t('field.altMobile')} {...bind('alt_mobile')} />
        <Input label={t('field.email')} type="email" {...bind('email')} />
        <Select label={t('field.bloodGroup')} placeholder="—" options={BLOOD_GROUPS.map((b) => ({ value: b, label: b }))} {...bind('blood_group')} />
        <Input label={t('field.city')} {...bind('city')} />
        <Input label={t('field.address')} {...bind('address')} />
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
      {error && <div className="alert alert-error pbulk-dupe-error">{error}</div>}
    </Modal>
  );
}

// a Patient ID number in the clinic's style (CLA-230, or CLA-0230 when the clinic's IDs have leading zeros)
const fmtCode = (g, n) => `${g.prefix}-${String(n).padStart(g.pad || 0, '0')}`;

// "1, 2, 3, 7, 9, 10" → [[1, 3], [7, 7], [9, 10]]
function toRanges(nums) {
  const out = [];
  for (const n of nums) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]);
  }
  return out;
}

// Missing IDs pop-up, for the clinic's Patient ID range (set on the server, e.g. CLA-201 … CLA-2173) and Active
// patients only: the numbers no active patient has, and the active patients whose ID is outside the range or not in
// the clinic format – Generate ID puts a free ID in the grid for them (kept only when Save changes is pressed).
function MissingIdsModal({ gaps, edits, fillMode, onFillMode, onRefresh, onGenerate, onPick, onClose }) {
  const { t } = useT();
  const fix = gaps ? [
    ...gaps.outside.map((p) => ({ ...p, why: t('pbulk.whyOutside') })),
    ...gaps.odd.map((p) => ({ ...p, why: t('pbulk.whyFormat') })),
  ] : [];
  const pending = fix.filter((p) => !edits[p.id]?.patient_code);
  const held = new Set(gaps?.held || []);
  const ranges = gaps ? toRanges(gaps.missing) : [];

  return (
    <Modal wide title={t('pbulk.missingTitle')} onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" onClick={onRefresh}>{t('pbulk.recheck')}</Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      )}>
      {!gaps ? <Loading /> : (
        <>
          <div className="pbulk-gap-summary">
            <span>{t('pbulk.rangeShown')}: <b>{fmtCode(gaps, gaps.from)} – {fmtCode(gaps, gaps.to)}</b></span>
            <span>{t('pbulk.lastId')}: <b>{gaps.last || '—'}</b></span>
            <span>{t('pbulk.missingCount')}: <b>{gaps.missingCount}</b></span>
            <span>{t('pbulk.fixCount')}: <b>{fix.length}</b></span>
          </div>
          <p className="muted pbulk-dupe-hint">
            {t('pbulk.activeOnly')}
            {gaps.ignored.length > 0 && <> {t('pbulk.notCounted', { codes: gaps.ignored.join(', ') })}</>}
          </p>
          <h4 className="pbulk-gap-h">{t('pbulk.missingNumbers')}</h4>
          <p className="muted pbulk-dupe-hint">{t('pbulk.pickHint')}</p>
          {ranges.length ? (
            <div className="pbulk-gap-chips">
              {ranges.map(([a, b]) => (
                <button key={a} type="button" className="pbulk-gap-chip" title={t('pbulk.newWithIdHint', { code: fmtCode(gaps, a) })}
                  onClick={() => onPick(fmtCode(gaps, a), b > a ? `${fmtCode(gaps, a)} – ${fmtCode(gaps, b)}` : null)}>
                  {a === b ? fmtCode(gaps, a) : `${fmtCode(gaps, a)} – ${fmtCode(gaps, b)}`}{b > a && <small> ({b - a + 1})</small>}
                </button>
              ))}
              {gaps.missingCount > gaps.missing.length && <span className="muted">{t('pbulk.moreMissing', { n: gaps.missingCount - gaps.missing.length })}</span>}
            </div>
          ) : <p className="muted">{t('pbulk.noMissing')}</p>}
          {held.size > 0 && (
            <p className="muted pbulk-dupe-hint">{t('pbulk.heldInactive', { n: held.size, codes: [...held].slice(0, 10).map((n) => fmtCode(gaps, n)).join(', ') + (held.size > 10 ? ' …' : '') })}</p>
          )}

          <h4 className="pbulk-gap-h">{t('pbulk.generateTitle')}</h4>
          <div className="pbulk-gap-mode" role="radiogroup">
            <label><input type="radio" checked={fillMode === 'gap'} onChange={() => onFillMode('gap')} /> {t('pbulk.modeGap')}</label>
            <label><input type="radio" checked={fillMode === 'next'} onChange={() => onFillMode('next')} /> {t('pbulk.modeNext', { code: fmtCode(gaps, gaps.next) })}</label>
          </div>
          <p className="muted pbulk-dupe-hint">{t('pbulk.generateHint')}</p>
          {fix.length ? (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>{t('pbulk.currentId')}</th><th>{t('field.name')}</th><th>{t('field.mobile')}</th><th>{t('pbulk.why')}</th><th>{t('pbulk.newId')}</th><th /></tr>
                  </thead>
                  <tbody>
                    {fix.map((p) => (
                      <tr key={p.id}>
                        <td><code>{p.patient_code || '—'}</code></td>
                        <td>{p.name}</td>
                        <td>{p.mobile}</td>
                        <td className="muted">{p.why}</td>
                        <td>{edits[p.id]?.patient_code ? <b className="pbulk-gap-new">{edits[p.id].patient_code}</b> : <span className="muted">—</span>}</td>
                        <td style={{ textAlign: 'right' }}>
                          <Button size="sm" variant="ghost" onClick={() => onGenerate([p])}>{t('pbulk.generateId')}</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pending.length > 0 && (
                <div className="pbulk-gap-all">
                  <Button size="sm" onClick={() => onGenerate(pending)}>{t('pbulk.generateAll', { n: pending.length })}</Button>
                </div>
              )}
            </>
          ) : <p className="muted">{t('pbulk.noOdd')}</p>}
        </>
      )}
    </Modal>
  );
}
