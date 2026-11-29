// Patient files (lab reports, scans, old records): shared by Patient & Queue (per visit) and Patient List (per patient).
// Rules (types, 5 MB limit) live in shared/attachments.js so the web app checks exactly the same thing.
import { query, insertRow } from '../config/db.js';
import { ATTACHMENT_ERRORS, MAX_ATTACHMENT_BYTES, checkAttachment, fileSize, sniffMime } from '../../../shared/attachments.js';
import { HttpError, badRequest, notFound } from './http.js';

// queue_date: the visit day of files uploaded with a queue entry (NULL for files added from Patient List)
export const ATTACH_SELECT = `
  SELECT a.id, a.queue_id, a.patient_id, a.file_type, a.category, a.file_name, a.mime_type, a.size_bytes,
         a.uploaded_at, u.name AS uploaded_by_name, qe.queue_date
    FROM patient_attachments a
    LEFT JOIN employees u ON u.id = a.uploaded_by
    LEFT JOIN queue_entries qe ON qe.id = a.queue_id`;

/** Reads a raw (non-JSON) request body, refusing anything over `max` bytes. */
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { req.destroy(); reject(new HttpError(413, `File is larger than ${fileSize(max)}`, 'FILE_TOO_LARGE')); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Checks and saves the uploaded file of `req` (?type=photo|pdf&category=&name=, body = the file, Content-Type = its mime type).
 * queueId may be null (a file of the patient, not of one visit). Returns the saved row (without the file contents).
 */
export async function saveAttachment(req, { patientId, queueId = null }) {
  const type = String(req.query.type || '');
  const category = String(req.query.category || '').trim() || null;
  const name = String(req.query.name || '').trim().slice(0, 200) || 'file';
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

  const early = checkAttachment({ type, mime, size: Number(req.headers['content-length']) || 1, category });
  if (early) throw badRequest(ATTACHMENT_ERRORS[early], 'VALIDATION');

  const data = await readRaw(req, MAX_ATTACHMENT_BYTES);
  const err = checkAttachment({ type, mime, size: data.length, category }) || (sniffMime(data) !== mime ? 'mismatch' : null);
  if (err) throw badRequest(ATTACHMENT_ERRORS[err], 'VALIDATION');

  const newId = await insertRow(query, 'patient_attachments', {
    clinic_id: req.clinicId, patient_id: patientId, queue_id: queueId, file_type: type, category,
    file_name: name, mime_type: mime, size_bytes: data.length, data, uploaded_by: req.user.id,
  });
  const [row] = await query(`${ATTACH_SELECT} WHERE a.id = ?`, [newId]);
  return row;
}

/** Sends the stored file `attId` of this clinic to the browser (opened inline). */
export async function sendAttachment(req, res, attId) {
  const [a] = await query('SELECT file_name, mime_type, data FROM patient_attachments WHERE id = ? AND clinic_id = ?', [attId, req.clinicId]);
  if (!a) throw notFound('File');
  res.setHeader('Content-Type', a.mime_type);
  res.setHeader('Content-Length', a.data.length);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.file_name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(a.data);
}

/** Deletes the file `attId` of this clinic. */
export async function deleteAttachment(req, attId) {
  const result = await query('DELETE FROM patient_attachments WHERE id = ? AND clinic_id = ?', [attId, req.clinicId]);
  if (!result.affectedRows) throw notFound('File');
}
