// Columns button for the editable bulk grids (Patient Bulk Update, Item Bulk Update): show / hide, move up / down and
// align (left / centre / right) each column; drag a heading's right edge to widen it (double-click the edge for its
// normal width). Kept on this PC (localStorage), one key per grid.
import { useEffect, useRef, useState } from 'react';
import { useT } from '../lib/i18n.jsx';
import { Button } from './ui.jsx';
import Icon from './Icon.jsx';

const ALIGNS = [['left', 'pbulk.alignLeft', '⇤'], ['center', 'pbulk.alignCenter', '↔'], ['right', 'pbulk.alignRight', '⇥']];
const EMPTY_LAYOUT = { hidden: [], order: [], align: {}, widths: {} };

/**
 * Column layout of one grid. `fields`: [key, label key, input kind, normal width px, normal alignment];
 * `fixed`: keys always shown, always first, in that order (e.g. Item Code, Item Name); `store`: localStorage key.
 */
export function useColumnLayout(fields, fixed, store) {
  const [layout, setLayoutState] = useState(() => {
    try { return { ...EMPTY_LAYOUT, ...(JSON.parse(localStorage.getItem(store)) || {}) }; } catch { return EMPTY_LAYOUT; }
  });
  const setLayout = (fn) => setLayoutState((prev) => {
    const next = fn(prev);
    try { localStorage.setItem(store, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  // every column in its order: fixed first, then the saved order (unknown keys dropped), then new columns
  const byKey = Object.fromEntries(fields.map((f) => [f[0], f]));
  const isFixed = (k) => fixed.includes(k);
  const rest = [
    ...layout.order.filter((k) => byKey[k] && !isFixed(k)),
    ...fields.map((f) => f[0]).filter((k) => !isFixed(k) && !layout.order.includes(k)),
  ];
  const all = [...fixed, ...rest].map((k) => byKey[k]);
  const hidden = new Set(layout.hidden.filter((k) => !isFixed(k)));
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

  return { all, visible, hidden, fixed, isFixed, widthOf, alignOf, toggle, move, setAlign, resetWidth, reset, startResize };
}

/** The Columns button and its menu */
export function ColumnsButton({ cols }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const firstMovable = cols.fixed.length;

  return (
    <span className="ips-cols" ref={box}>
      <Button size="sm" variant="ghost" className={open ? 'on' : ''} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="grip" size={15} /> {t('ips.columns')}
      </Button>
      {open && (
        <div className="ips-cols-menu pbulk-cols-menu" role="dialog" aria-label={t('ips.columns')}>
          <p className="muted">{t('pbulk.columnsHint')}</p>
          <div className="pbulk-cols-list">
            {cols.all.map((f, i) => {
              const [key, label] = f;
              const fixed = cols.isFixed(key);
              return (
                <div key={key} className={`pbulk-cols-row ${cols.hidden.has(key) ? 'off' : ''}`}>
                  <label className="ips-cols-item">
                    <input type="checkbox" checked={!cols.hidden.has(key)} disabled={fixed} onChange={() => cols.toggle(key)} />
                    {t(label)}
                  </label>
                  <span className="pbulk-cols-btns">
                    <button type="button" className="icon-btn" disabled={fixed || i <= firstMovable} title={t('pbulk.moveUp')} aria-label={`${t(label)} – ${t('pbulk.moveUp')}`}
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
  );
}

/** <colgroup> + the heading cells' resize handle, shared by both grids */
export function ColGroup({ cols }) {
  return <colgroup>{cols.visible.map((f) => <col key={f[0]} style={{ width: cols.widthOf(f) }} />)}</colgroup>;
}
export function ResizeHandle({ cols, f }) {
  const { t } = useT();
  return (
    <span className="col-resize" title={t('ips.dragWiden')} aria-hidden="true"
      onPointerDown={(e) => cols.startResize(e, f)} onDoubleClick={() => cols.resetWidth(f[0])} />
  );
}
