// Doc Scanner editor: step 1 – drag the 4 corners onto the page edges; step 2 – the straightened page,
// Rotate and a filter (Original / Enhanced / Grayscale / B&W document). Done hands back the finished canvas.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../lib/i18n.jsx';
import { FULL_CORNERS, SCAN_FILTERS, applyFilter, defaultCorners, fitCanvas, rotateCanvas, warpPage } from '../lib/docScan.js';
import { Button } from './ui.jsx';
import Icon from './Icon.jsx';

const WORK_MAX_PX = 2400;   // the photo is worked on at most this size (corners, cutting out the page)

/**
 * src: image URL (data: / blob:) of the photo
 * initial: { corners, filter, rotation } to continue an earlier edit (tap a page thumbnail)
 * onDone({ canvas, settings }) / onCancel()
 */
export default function ScanEditor({ src, initial, doneLabel, onDone, onCancel }) {
  const { t } = useT();
  const [work, setWork] = useState(null);   // the photo as a canvas
  const [error, setError] = useState(null);
  const [step, setStep] = useState('crop');
  const [corners, setCorners] = useState(initial?.corners || defaultCorners());
  const [filter, setFilter] = useState(initial?.filter || 'bw');
  const [rotation, setRotation] = useState(initial?.rotation || 0);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(null);       // straightened page (before rotation / filter)
  const [preview, setPreview] = useState(null); // finished canvas shown in step 2
  const shown = useRef(null);
  const previewBox = useRef(null);

  // load the photo
  useEffect(() => {
    const img = new Image();
    img.onload = () => setWork(fitCanvas(img, img.naturalWidth, img.naturalHeight, WORK_MAX_PX));
    img.onerror = () => setError(t('scan.err.load'));
    img.src = src;
  }, [src]);

  // Escape: back from step 2, else cancel – only this editor reacts (it sits above other pop-ups)
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      if (step === 'enhance') setStep('crop'); else onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [step, onCancel]);

  // draw the photo for step 1
  useEffect(() => {
    if (!work || step !== 'crop' || !shown.current) return;
    const c = shown.current;
    c.width = work.width;
    c.height = work.height;
    c.getContext('2d').drawImage(work, 0, 0);
  }, [work, step]);

  // step 2: rotate + filter the cut-out page (in a timeout so "Processing…" shows first)
  useEffect(() => {
    if (step !== 'enhance' || !page) return undefined;
    setBusy(true);
    const id = setTimeout(() => {
      try {
        setPreview(applyFilter(rotateCanvas(page, rotation), filter));
      } catch (ex) {
        setError(ex.message);
      } finally {
        setBusy(false);
      }
    }, 30);
    return () => clearTimeout(id);
  }, [step, page, rotation, filter]);

  useEffect(() => {
    const box = previewBox.current;
    if (!box) return;
    box.replaceChildren();
    if (preview) box.appendChild(preview);
  }, [preview]);

  function next() {
    setBusy(true);
    setTimeout(() => {
      try {
        setPage(warpPage(work, corners));
        setStep('enhance');
      } catch (ex) {
        setError(ex.message);
      } finally {
        setBusy(false);
      }
    }, 30);
  }

  function done() {
    if (!preview) return;
    onDone({ canvas: preview, settings: { corners, filter, rotation } });
  }

  return (
    <div className="modal-backdrop scan-backdrop">
      <div className="modal scan-editor" role="dialog" aria-modal="true" aria-label={t('scan.title')}>
        <div className="modal-head">
          <h2>{step === 'crop' ? t('scan.cropTitle') : t('scan.enhanceTitle')}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={t('common.close')}>×</button>
        </div>

        <div className="scan-body">
          {error && <p className="scan-error">{error}</p>}
          {!work && !error && <p className="muted">{t('scan.loading')}</p>}
          {work && step === 'crop' && (
            <CornerStage canvasRef={shown} w={work.width} h={work.height} corners={corners} onChange={setCorners} />
          )}
          {step === 'enhance' && <div className="scan-preview" ref={previewBox} />}
          {busy && <div className="scan-busy">{t('scan.processing')}</div>}
        </div>

        {step === 'crop' ? (
          <div className="scan-foot">
            <p className="muted small scan-hint">{t('scan.cropHint')}</p>
            <div className="scan-actions">
              <Button type="button" variant="ghost" size="sm" onClick={() => setCorners(FULL_CORNERS)}>
                <Icon name="crop" size={14} /> {t('scan.fullPage')}
              </Button>
              <span className="scan-spacer" />
              <Button type="button" variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
              <Button type="button" disabled={!work || busy} onClick={next}>{t('scan.next')} →</Button>
            </div>
          </div>
        ) : (
          <div className="scan-foot">
            <div className="scan-filters" role="radiogroup" aria-label={t('scan.filter')}>
              {SCAN_FILTERS.map((f) => (
                <button key={f} type="button" role="radio" aria-checked={filter === f}
                  className={`scan-filter ${filter === f ? 'active' : ''}`} disabled={busy} onClick={() => setFilter(f)}>
                  {t(`scan.filter.${f}`)}
                </button>
              ))}
            </div>
            <div className="scan-actions">
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRotation((r) => r - 1)} title={t('scan.rotateLeft')}>
                <Icon name="rotateLeft" size={14} /> {t('scan.rotateLeft')}
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRotation((r) => r + 1)} title={t('scan.rotateRight')}>
                <Icon name="rotateRight" size={14} /> {t('scan.rotateRight')}
              </Button>
              <span className="scan-spacer" />
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setStep('crop')}>← {t('scan.back')}</Button>
              <Button type="button" disabled={busy || !preview} onClick={done}>
                <Icon name="check" size={16} /> {doneLabel || t('scan.done')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The photo with a 4-corner frame; each corner is dragged with mouse or finger. */
function CornerStage({ canvasRef, w, h, corners, onChange }) {
  const svg = useRef(null);
  const [drag, setDrag] = useState(null);   // index of the corner being moved
  const r = Math.max(w, h) * 0.022;
  const pts = useMemo(() => corners.map(([x, y]) => [x * w, y * h]), [corners, w, h]);

  function toUnit(e) {
    const box = svg.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    return [x, y];
  }

  function down(i, e) {
    e.preventDefault();
    svg.current.setPointerCapture(e.pointerId);
    setDrag(i);
  }

  function move(e) {
    if (drag === null) return;
    const p = toUnit(e);
    onChange(corners.map((c, i) => (i === drag ? p : c)));
  }

  return (
    <div className="scan-stage" style={{ aspectRatio: `${w} / ${h}` }}>
      <canvas ref={canvasRef} />
      <svg ref={svg} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        onPointerMove={move} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
        <path className="scan-shade" fillRule="evenodd"
          d={`M0 0H${w}V${h}H0Z M${pts.map((p) => p.join(' ')).join(' L')} Z`} />
        <polygon className="scan-frame" points={pts.map((p) => p.join(',')).join(' ')} style={{ strokeWidth: r * 0.28 }} />
        {pts.map(([x, y], i) => (
          <g key={i} className={`scan-handle ${drag === i ? 'dragging' : ''}`} onPointerDown={(e) => down(i, e)}>
            <circle cx={x} cy={y} r={r * 2.4} className="scan-hit" />
            <circle cx={x} cy={y} r={r} style={{ strokeWidth: r * 0.3 }} />
          </g>
        ))}
      </svg>
    </div>
  );
}
