// Lab Reports & Scans: Photo / PDF files uploaded with the vital signs of one queue entry,
// or (patient prop) all files of one patient – Patient List → Files, Patient History.
// Rules (types, 5 MB limit) live in shared/attachments.js so the API checks exactly the same thing.
import { useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload } from '../lib/api.js';
import { useT } from '../lib/i18n.jsx';
import { fmtDate } from '../lib/format.js';
import { ATTACHMENT_TYPES, CATEGORY_MAX, checkAttachment, fileSize } from '../../../shared/attachments.js';
import { Button, Empty, ErrorBox, Input, Loading, Select, useAsync, useToast } from './ui.jsx';
import Icon from './Icon.jsx';
import ScanEditor from './ScanEditor.jsx';
import { fitCanvas } from '../lib/docScan.js';

// Scanned pages: longest side at most 1600 px (docScan SCAN_MAX_PX), JPEG 80 % – a 10-page PDF stays well under 5 MB
const PAGE_QUALITY = 0.8;
const SCAN_SOURCE_PX = 2400;   // the photo kept for (re-)editing a page

// showHead = false: just the files, without the "Lab Reports & Scans" heading (Examine → Vital signs)
// patient = { id, name }: the patient's own files (not tied to a visit) plus every visit's files, instead of one queue entry
export default function Attachments({ entry, patient, canEdit = true, showHead = true }) {
  const { t } = useT();
  const toast = useToast();
  const fileInput = useRef(null);
  const cameraInput = useRef(null);
  const videoRef = useRef(null);
  const [stream, setStream] = useState(null);
  const [type, setType] = useState('');
  const [category, setCategory] = useState('');
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [viewing, setViewing] = useState(null);   // { url, name, isPdf } of the file open in the viewer
  const [pages, setPages] = useState([]);   // Take Photo: scanned pages waiting to be saved as one PDF
  const [merging, setMerging] = useState(false);
  const [scanning, setScanning] = useState(null);   // { src, initial, target } – photo open in the Doc Scanner editor
  const [lastFilter, setLastFilter] = useState('bw');   // the next photo starts with the filter chosen last
  const base = patient ? `/patients/${patient.id}` : `/queue/${entry.id}`;
  const fileBase = patient ? '/patients/attachments' : '/queue/attachments';
  const list = useAsync(() => api(`${base}/attachments`), [base]);

  // fileType: 'photo' | 'pdf' – defaults to the chosen Attachment Type (Take Photo saves its pages as a PDF)
  async function upload(file, fileType = type) {
    const err = checkAttachment({ type: fileType, mime: file.type, size: file.size, category });
    if (err) { toast(t(`attach.err.${err}`), 'error'); return false; }
    setUploading(true);
    try {
      await apiUpload(`${base}/attachments`, file, { query: { type: fileType, category: category.trim(), name: file.name } });
      toast(t('attach.uploaded', { name: file.name }));
      setCategory('');
      list.reload();
      return true;
    } catch (ex) {
      toast(ex.message, 'error');
      return false;
    } finally {
      setUploading(false);
    }
  }

  /* ---- Doc Scanner: every photo is cropped / straightened / cleaned (ScanEditor) before it is kept ---- */

  // target: { kind: 'page' } new PDF page · { kind: 'page', pageId } edit that page again · { kind: 'gallery', name } one photo file
  function startScan(source, w, h, target) {
    const src = fitCanvas(source, w, h, SCAN_SOURCE_PX).toDataURL('image/jpeg', 0.92);
    setScanning({ src, initial: { filter: lastFilter }, target });
  }

  function scanFile(f, target) {
    const img = new Image();
    const url = URL.createObjectURL(f);
    img.onload = () => { startScan(img, img.naturalWidth, img.naturalHeight, target); URL.revokeObjectURL(url); };
    img.onerror = () => { URL.revokeObjectURL(url); toast(t('attach.err.mismatch'), 'error'); };
    img.src = url;
  }

  function scanDone({ canvas, settings }) {
    const { target, src } = scanning;
    setScanning(null);
    setLastFilter(settings.filter);
    if (target.kind === 'gallery') {
      canvas.toBlob((blob) => {
        if (!blob) { toast(t('scan.err.load'), 'error'); return; }
        const baseName = (target.name || 'photo').replace(/\.[^.]+$/, '');
        upload(new File([blob], `scan-${baseName}.jpg`, { type: 'image/jpeg' }), 'photo');
      }, 'image/jpeg', PAGE_QUALITY);
      return;
    }
    const page = { id: target.pageId || Date.now() + Math.random(), url: canvas.toDataURL('image/jpeg', PAGE_QUALITY), w: canvas.width, h: canvas.height, src, settings };
    setPages((p) => (target.pageId ? p.map((x) => (x.id === target.pageId ? page : x)) : [...p, page]));
  }

  function editPage(pg) {
    setScanning({ src: pg.src, initial: pg.settings, target: { kind: 'page', pageId: pg.id } });
  }

  /* ---- Take Photo: several scanned pages merged into one PDF ---- */

  // phones without live camera access: each photo from the camera app becomes the next page
  function pickCameraPhoto(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) scanFile(f, { kind: 'page' });
  }

  async function savePdf() {
    if (!pages.length) return;
    setMerging(true);
    try {
      const { jsPDF } = await import('jspdf');
      let doc;
      for (const pg of pages) {
        // A4 page in the photo's own orientation, photo fitted inside a 8 mm margin
        const orient = pg.w > pg.h ? 'landscape' : 'portrait';
        if (!doc) doc = new jsPDF({ orientation: orient, unit: 'mm', format: 'a4', compress: true });
        else doc.addPage('a4', orient);
        const pw = doc.internal.pageSize.getWidth();
        const ph = doc.internal.pageSize.getHeight();
        const k = Math.min((pw - 16) / pg.w, (ph - 16) / pg.h);
        const w = pg.w * k;
        const h = pg.h * k;
        doc.addImage(pg.url, 'JPEG', (pw - w) / 2, (ph - h) / 2, w, h, undefined, 'FAST');
      }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
      const file = new File([doc.output('blob')], `photos-${stamp}.pdf`, { type: 'application/pdf' });
      if (await upload(file, 'pdf')) { setPages([]); closeCamera(); }
    } catch (ex) {
      toast(ex.message, 'error');
    } finally {
      setMerging(false);
    }
  }

  function discardPages() {
    if (pages.length && !window.confirm(t('attach.discardPages', { n: pages.length }))) return;
    setPages([]);
    closeCamera();
  }

  function pickFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    // Gallery photo → Doc Scanner first; a PDF is uploaded as it is
    if (type === 'photo' && ATTACHMENT_TYPES.photo.mimes.includes(f.type)) scanFile(f, { kind: 'gallery', name: f.name });
    else upload(f);
  }

  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) { cameraInput.current?.click(); return; }
    try {
      setStream(await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }));
    } catch {
      toast(t('attach.err.camera'), 'error');
    }
  }

  function closeCamera() {
    stream?.getTracks().forEach((tr) => tr.stop());
    setStream(null);
  }

  function capture() {
    const v = videoRef.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement('canvas');
    startScan(v, v.videoWidth, v.videoHeight, { kind: 'page' });   // camera stays open for the next page
  }

  // show the live camera in the <video>, and always release the camera when it closes or the pop-up goes away
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
    return () => stream?.getTracks().forEach((tr) => tr.stop());
  }, [stream]);

  // leaving Photo (or the pop-up) turns the camera off
  useEffect(() => { if (type !== 'photo') { setStream(null); setPages([]); } }, [type]);

  // View: the file opens inside this screen (FileViewer pop-up), not in another browser tab
  async function view(a) {
    setBusyId(a.id);
    try {
      const blob = await apiBlob(`${fileBase}/${a.id}/file`);
      setViewing({ url: URL.createObjectURL(blob), blob, name: a.file_name, isPdf: a.file_type === 'pdf' });
    } catch (ex) {
      toast(ex.message, 'error');
    } finally {
      setBusyId(null);
    }
  }

  function closeViewer() {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(null);
  }

  async function remove(a) {
    if (!window.confirm(t('attach.deleteConfirm', { name: a.file_name }))) return;
    setBusyId(a.id);
    try {
      await api(`${fileBase}/${a.id}`, { method: 'DELETE' });
      list.reload();
    } catch (ex) {
      toast(ex.message, 'error');
    } finally {
      setBusyId(null);
    }
  }

  const rows = list.data?.rows || [];
  return (
    <section className="attach">
      {showHead && (
        <header className="attach-head">
          <span className="attach-icon"><Icon name="folder" size={16} /></span>
          <div>
            <h3>{t(patient ? 'attach.patientTitle' : 'attach.title')}</h3>
            <p className="muted small">{patient ? t('attach.patientSubtitle', { name: patient.name }) : t('attach.subtitle', { name: entry.patient_name })}</p>
          </div>
        </header>
      )}

      {canEdit && (
        <div className="attach-form">
          <Select label={t('attach.type')} required value={type} onChange={(e) => setType(e.target.value)}
            placeholder={t('attach.selectType')}
            options={Object.keys(ATTACHMENT_TYPES).map((k) => ({ value: k, label: t(`attach.type.${k}`) }))} />
          <Input label={t('attach.category')} value={category} maxLength={CATEGORY_MAX}
            placeholder={t('attach.categoryHint')} onChange={(e) => setCategory(e.target.value)} />
          {type === 'photo' ? (
            <div className="attach-btns">
              <Button type="button" variant="ghost" disabled={uploading || !!stream} onClick={openCamera}>
                <Icon name="camera" size={16} /> {t('attach.takePhoto')}
              </Button>
              <Button type="button" variant="ghost" loading={uploading} onClick={() => fileInput.current?.click()}>
                <Icon name="imagePlus" size={16} /> {t('attach.gallery')}
              </Button>
            </div>
          ) : (
            <Button type="button" disabled={!type} loading={uploading} title={!type ? t('attach.chooseTypeFirst') : undefined}
              onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={16} /> {t('attach.upload')}
            </Button>
          )}
          <input ref={fileInput} type="file" hidden accept={type ? ATTACHMENT_TYPES[type].accept : undefined} onChange={pickFile} />
          {/* fallback when the browser has no live camera access (e.g. plain http on a LAN address): phones open their camera app */}
          <input ref={cameraInput} type="file" hidden accept="image/*" capture="environment" onChange={pickCameraPhoto} />
        </div>
      )}
      {canEdit && (stream || pages.length > 0) && (
        <div className="attach-camera">
          {stream && <video ref={videoRef} autoPlay playsInline muted />}
          <p className="muted small">{t('attach.pagesHint')}</p>
          {pages.length > 0 && (
            <ol className="attach-pages">
              {pages.map((pg, i) => (
                <li key={pg.id}>
                  <button type="button" className="attach-page-img" title={t('scan.editPage')} disabled={merging || uploading} onClick={() => editPage(pg)}>
                    <img src={pg.url} alt={t('attach.pageN', { n: i + 1 })} />
                  </button>
                  <span className="attach-page-no">{i + 1}</span>
                  <button type="button" className="attach-page-del" title={t('attach.removePage')} aria-label={t('attach.removePage')}
                    disabled={merging || uploading} onClick={() => setPages((p) => p.filter((x) => x.id !== pg.id))}>×</button>
                </li>
              ))}
            </ol>
          )}
          <div className="attach-btns">
            <Button type="button" variant={pages.length ? 'ghost' : 'primary'} disabled={merging || uploading}
              onClick={stream ? capture : () => cameraInput.current?.click()}>
              <Icon name="camera" size={16} /> {pages.length ? t('attach.captureNext') : t('attach.capture')}
            </Button>
            <Button type="button" disabled={!pages.length} loading={merging || uploading} onClick={savePdf}>
              <Icon name="file" size={16} /> {t('attach.savePdf', { n: pages.length })}
            </Button>
            <Button type="button" variant="ghost" disabled={merging || uploading} onClick={discardPages}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
      {canEdit && <p className="muted small attach-hint">{t('attach.limits')}</p>}

      <div className="attach-list">
        {list.loading && !list.data ? <Loading /> : <ErrorBox error={list.error} onRetry={list.reload} />}
        {list.data && !rows.length && <Empty>{t('attach.none')}</Empty>}
        {rows.length > 0 && (
          <ul>
            {rows.map((a) => (
              <li key={a.id}>
                <span className={`attach-kind kind-${a.file_type}`}><Icon name={a.file_type === 'pdf' ? 'file' : 'image'} size={16} /></span>
                <span className="attach-main">
                  <b title={a.file_name}>{a.file_name}</b>
                  <span className="muted small">
                    {[a.category, patient && (a.queue_date ? t('attach.visitOn', { date: fmtDate(a.queue_date) }) : t('attach.patientFile')), t(`attach.type.${a.file_type}`), fileSize(a.size_bytes), fmtDate(a.uploaded_at, true), a.uploaded_by_name].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="attach-actions">
                  <Button type="button" size="sm" variant="ghost" loading={busyId === a.id} onClick={() => view(a)}>
                    <Icon name="eye" size={14} /> {t('common.view')}
                  </Button>
                  {canEdit && (
                    <button type="button" className="icon-btn" title={t('attach.delete')} aria-label={t('attach.delete')}
                      disabled={busyId === a.id} onClick={() => remove(a)}>
                      <Icon name="trash" size={15} />
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {viewing && <FileViewer file={viewing} onClose={closeViewer} />}
      {scanning && (
        <ScanEditor src={scanning.src} initial={scanning.initial}
          doneLabel={scanning.target.kind === 'gallery' ? t('scan.save') : scanning.target.pageId ? t('scan.done') : t('scan.addPage')}
          onDone={scanDone} onCancel={() => setScanning(null)} />
      )}
    </section>
  );
}

/** Shows one uploaded file (PDF or photo) in a pop-up on this screen. Escape closes only the viewer, not a pop-up behind it. */
function FileViewer({ file, onClose }) {
  const { t } = useT();
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="modal-backdrop file-viewer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal file-viewer" role="dialog" aria-modal="true" aria-label={file.name}>
        <div className="modal-head">
          <h2 title={file.name}>{file.name}</h2>
          <span className="row-actions">
            <a className="btn btn-ghost btn-sm" href={file.url} download={file.name}>
              <Icon name="download" size={14} /> {t('attach.download')}
            </a>
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>×</button>
          </span>
        </div>
        {file.isPdf && !useNativePdf()
          ? <PdfPages blob={file.blob} />
          : (
            <div className="file-viewer-body">
              {file.isPdf
                ? <iframe src={file.url} title={file.name} />
                : <img src={file.url} alt={file.name} />}
            </div>
          )}
      </div>
    </div>
  );
}

/**
 * Desktop browsers show a PDF inside the page with their own viewer. Phones / tablets do not
 * (Android shows nothing, iPhone only the first page), so there the pages are drawn with pdf.js.
 */
function useNativePdf() {
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  return navigator.pdfViewerEnabled === true && !coarse;
}

const PDF_ZOOMS = [1, 1.5, 2, 3];

/** Every page of the PDF drawn one under the other (scroll), with zoom – works on any phone. */
function PdfPages({ blob }) {
  const { t } = useT();
  const box = useRef(null);
  const [state, setState] = useState({ done: 0, total: 0, error: null });
  const [zoom, setZoom] = useState(0);   // index into PDF_ZOOMS

  useEffect(() => {
    let cancelled = false;
    let doc = null;
    const holder = box.current;
    holder.replaceChildren();
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        doc = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
        if (cancelled) return;
        setState({ done: 0, total: doc.numPages, error: null });
        const scale = PDF_ZOOMS[zoom];
        const cssWidth = Math.max(280, holder.clientWidth - 16) * scale;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          if (cancelled) return;
          const vp1 = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: (cssWidth / vp1.width) * dpr });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.style.width = `${cssWidth}px`;
          canvas.setAttribute('aria-label', t('attach.pageN', { n }));
          holder.appendChild(canvas);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
          if (cancelled) return;
          setState((s) => ({ ...s, done: n }));
        }
      } catch (ex) {
        console.error('PDF viewer:', ex);
        if (!cancelled) setState((s) => ({ ...s, error: ex.message || String(ex) }));
      }
    })();
    return () => { cancelled = true; doc?.destroy(); };
  }, [blob, zoom]);

  return (
    <div className="pdf-pages-wrap">
      <div className="pdf-pages" ref={box} />
      <div className="pdf-pages-bar">
        <button type="button" className="icon-btn" disabled={zoom === 0} onClick={() => setZoom((z) => z - 1)} aria-label={t('attach.zoomOut')}>
          <Icon name="zoomOut" size={18} />
        </button>
        <span>{state.error ? t('attach.pdfError') : state.done < state.total || !state.total
          ? t('attach.pdfLoading', { done: state.done, total: state.total || '…' })
          : t('attach.pdfPages', { n: state.total })}</span>
        <button type="button" className="icon-btn" disabled={zoom === PDF_ZOOMS.length - 1} onClick={() => setZoom((z) => z + 1)} aria-label={t('attach.zoomIn')}>
          <Icon name="zoomIn" size={18} />
        </button>
      </div>
    </div>
  );
}
