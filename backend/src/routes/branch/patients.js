import { Router } from '../../lib/mini-express.js';
import { query, tx, insertRow, pageSql } from '../../config/db.js';
import { env } from '../../config/env.js';
import { clinicScope, requirePermission } from '../../middleware/access.js';
import { formatPatientCode } from '../../utils/codes.js';
import { badRequest, conflict, forbidden, notFound, oneOf, paging, pick, requireFields, setClause, toId, like } from '../../utils/http.js';
import { isISODate } from '../../utils/dates.js';
import { lockStock, r4 } from '../../utils/stock.js';
import { ATTACH_SELECT, deleteAttachment, saveAttachment, sendAttachment } from '../../utils/attachments.js';
import { BLOOD_GROUPS, checkPatientRows, MAX_PATIENT_IMPORT, PATIENT_IMPORT_ERRORS } from '../../../../shared/patientImport.js';

const router = Router();
router.use(clinicScope());   // every route below is scoped to req.clinicId

/** Bulk Template / Import / Download and Delete are Super Admin only. */
function superAdminOnly(req, _res, next) {
  if (req.user.role === 'super_admin') return next();
  throw forbidden('Only Super Admin can do this');
}

const FIELDS = ['name', 'gender', 'dob', 'age_years', 'mobile', 'alt_mobile', 'email', 'address', 'city',
  'blood_group', 'occupation', 'notes', 'status'];

function clean(body) {
  const data = pick(body, FIELDS);
  oneOf(data.gender, ['M', 'F', 'O'], 'gender');
  oneOf(data.status, ['active', 'inactive'], 'status');
  if (data.dob && !isISODate(data.dob)) throw badRequest('Invalid date of birth', 'VALIDATION');
  if (data.age_years !== undefined && data.age_years !== null) {
    const age = Number(data.age_years);
    if (!Number.isInteger(age) || age < 0 || age > 130) throw badRequest('Invalid age', 'VALIDATION');
    data.age_years = age;
  }
  if (data.mobile && !/^[0-9+\-\s]{6,20}$/.test(data.mobile)) throw badRequest('Invalid mobile number', 'VALIDATION');
  return data;
}

async function getPatient(clinicId, id) {
  const [row] = await query(
    `SELECT p.*,
            (SELECT COUNT(*) FROM visits v WHERE v.patient_id = p.id AND v.clinic_id = p.clinic_id) AS visit_count,
            (SELECT MAX(v.visit_date) FROM visits v WHERE v.patient_id = p.id AND v.clinic_id = p.clinic_id) AS last_visit
       FROM patients p WHERE p.id = ? AND p.clinic_id = ?`,
    [id, clinicId],
  );
  return row;
}

// GET /api/patients?q=&page=&limit=&status=
router.get('/', requirePermission('patient.view'), async (req, res) => {
  const { limit, offset, page } = paging(req.query);
  const where = ['p.clinic_id = ?'];
  const params = [req.clinicId];
  if (req.query.q) {
    where.push('(p.name LIKE ? OR p.mobile LIKE ? OR p.patient_code LIKE ? OR p.alt_mobile LIKE ?)');
    params.push(...Array(4).fill(like(req.query.q)));
  }
  if (req.query.status) {
    where.push('p.status = ?');
    params.push(req.query.status);
  }
  const w = where.join(' AND ');
  // sort=code / code_desc: by Patient ID in number order (CLA-1152 before CLA-10001): the letters before the
  // last digits, then those digits as a number; default newest first
  const tail = "PATINDEX('%[^0-9]%', REVERSE(p.patient_code))";
  const byCode = (dir) => `CASE WHEN ${tail} = 0 THEN '' ELSE LEFT(p.patient_code, LEN(p.patient_code) - ${tail} + 1) END ${dir},
    TRY_CAST(CASE WHEN ${tail} = 0 THEN p.patient_code ELSE RIGHT(p.patient_code, ${tail} - 1) END AS BIGINT) ${dir}, p.patient_code ${dir}`;
  const order = req.query.sort === 'code' ? byCode('ASC') : req.query.sort === 'code_desc' ? byCode('DESC') : 'p.id DESC';
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM patients p WHERE ${w}`, params);
  const rows = await query(
    `SELECT p.id, p.patient_code, p.name, p.gender, p.age_years, p.dob, p.mobile, p.alt_mobile, p.email, p.blood_group,
            p.address, p.city, p.status, p.created_at,
            (SELECT COUNT(*) FROM patient_attachments a WHERE a.patient_id = p.id AND a.clinic_id = p.clinic_id) AS file_count
       FROM patients p WHERE ${w} ORDER BY ${order} ${pageSql}`,
    [...params, offset, limit],
  );
  res.json({ rows, total, page, limit });
});

// GET /api/patients/clinic-info – the clinic's name, address and phone for printed forms (Patient Consent Form)
router.get('/clinic-info', requirePermission('patient.view'), async (req, res) => {
  const [clinic] = await query('SELECT name, address, city, phone FROM clinics WHERE id = ?', [req.clinicId]);
  if (!clinic) throw notFound('Clinic');
  res.json(clinic);
});

// GET /api/patients/by-code?code=CLA-0120 – the patient who has exactly this Patient ID in the clinic, or null
// (Patient Bulk Update checks a typed Patient ID with it, before saving)
router.get('/by-code', requirePermission('patient.view'), async (req, res) => {
  const code = String(req.query.code || '').trim().toUpperCase();
  if (!code) return res.json({ patient: null });
  const [patient] = await query(
    `SELECT id, patient_code, name, gender, age_years, dob, mobile, alt_mobile, email, blood_group, address, city, status, created_at
       FROM patients WHERE clinic_id = ? AND patient_code = ?`,
    [req.clinicId, code],
  );
  res.json({ patient: patient || null });
});

// GET /api/patients/code-gaps – Patient Bulk Update → Missing IDs, for the clinic's Patient ID range (PATIENT_ID_RANGES
// in .env, e.g. CLA:201-2173; without one 1 … the last ID), counting only Active patients and leaving out the IDs in
// PATIENT_ID_IGNORE (e.g. the default patient CLA-101):
// - missing: numbers in the range no active patient has,
// - outside / odd: active patients whose ID is outside the range / not in the clinic format (a new ID can be generated),
// - held: numbers in the range that an inactive patient still has (missing here, but a new ID cannot use them).
const MAX_GAPS = 5000;
router.get('/code-gaps', superAdminOnly, async (req, res) => {
  const [clinic] = await query('SELECT code FROM clinics WHERE id = ?', [req.clinicId]);
  if (!clinic) throw notFound('Clinic');
  const prefix = clinic.code;
  const ignore = new Set(env.patientIdIgnore);
  const rows = (await query(
    `SELECT id, patient_code, name, mobile, status FROM patients WHERE clinic_id = ?`,
    [req.clinicId],
  )).filter((r) => !ignore.has(String(r.patient_code || '').toUpperCase()));
  const re = new RegExp(`^${prefix.replace(/[^A-Z0-9]/gi, '\\$&')}-(\\d{1,9})$`, 'i');
  const active = new Set();                  // numbers active patients have
  const any = new Set();                     // numbers any patient has (a new ID must not reuse them)
  const inFormat = [];
  const odd = [];
  let max = 0;
  let padded = 0;                            // IDs below 1000 written CLA-0230 (leading zeros) …
  let plain = 0;                             // … or CLA-230 – new IDs follow what most of them use
  for (const r of rows) {
    const isActive = r.status === 'active';
    const m = re.exec(r.patient_code || '');
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 1000) { if (m[1][0] === '0') padded += 1; else plain += 1; }
      any.add(n);
      if (!isActive) continue;
      active.add(n);
      inFormat.push({ ...r, n });
      if (n > max) max = n;
    } else if (isActive) {
      odd.push(r);
    }
  }
  const zeros = padded > plain;
  const range = env.patientIdRanges[prefix.toUpperCase()];
  const from = range ? range.from : 1;
  const to = range ? range.to : max;
  const missing = [];
  const held = [];
  let missingCount = 0;
  let lastInRange = 0;
  for (let n = from; n <= to; n += 1) {
    if (active.has(n)) { lastInRange = n; continue; }
    missingCount += 1;
    if (any.has(n)) held.push(n);
    if (missing.length < MAX_GAPS) missing.push(n);
  }
  let next = to + 1;                         // first free number after the range
  while (any.has(next)) next += 1;
  const outside = inFormat.filter((r) => r.n < from || r.n > to).sort((x, y) => x.n - y.n)
    .map(({ n, status, ...r }) => r);
  odd.sort((x, y) => String(x.patient_code).localeCompare(String(y.patient_code), undefined, { numeric: true }));
  res.json({
    prefix, pad: zeros ? 4 : 0, from, to, next, ignored: [...ignore],
    last: lastInRange ? (zeros ? formatPatientCode(prefix, lastInRange) : `${prefix}-${lastInRange}`) : null,
    missing, missingCount, held, outside, odd: odd.map(({ status, ...r }) => r),
  });
});

// GET /api/patients/export – every patient of the clinic with all registration fields (Patient List → Download)
router.get('/export', superAdminOnly, async (req, res) => {
  const rows = await query(
    `SELECT patient_code, name, age_years, gender, dob, blood_group, address, mobile, alt_mobile, email, notes, city, status, created_at
       FROM patients WHERE clinic_id = ? ORDER BY id`,
    [req.clinicId],
  );
  res.json({ rows });
});

/**
 * New Patient ID = the clinic's last Patient ID + 1 (CLA-0120 → CLA-0121), counting only IDs in the
 * clinic's own format. `floor` lets an import skip past IDs that are still to come in its file.
 * Must run inside the transaction `q`: the app lock makes two registrations wait for each other,
 * so they can never get the same ID.
 */
async function nextPatientCode(q, clinicId, clinicCode, floor = 0) {
  await q(`EXEC sp_getapplock @Resource = ?, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000`,
    [`patient-code-${clinicId}`]);
  const [{ n }] = await q(
    `SELECT MAX(TRY_CAST(SUBSTRING(patient_code, LEN(?) + 2, 20) AS INT)) AS n
       FROM patients WHERE clinic_id = ? AND patient_code LIKE ?`,
    [clinicCode, clinicId, `${clinicCode}-%`],
  );
  return formatPatientCode(clinicCode, Math.max(Number(n) || 0, floor) + 1);
}

// GET /api/patients/next-id – the Patient ID the next registration will get (shown on Patient Registration)
router.get('/next-id', requirePermission('patient.create'), async (req, res) => {
  const code = await tx(async (q) => {
    const [clinic] = await q('SELECT code FROM clinics WHERE id = ?', [req.clinicId]);
    return nextPatientCode(q, req.clinicId, clinic.code);
  });
  res.json({ patient_code: code });
});

// POST /api/patients/import { rows: [{ line, data }] } – from the CSV template (Patient Registration → Import).
// Every row is checked first; if any row is wrong nothing is saved and the problems come back per line.
// A row whose Name + Mobile is already registered in this clinic is skipped (not added twice).
router.post('/import', superAdminOnly, async (req, res) => {
  const input = req.body?.rows;
  if (!Array.isArray(input) || !input.length) throw badRequest('The file has no patient rows', 'VALIDATION');
  if (input.length > MAX_PATIENT_IMPORT) throw badRequest(`At most ${MAX_PATIENT_IMPORT} rows per file`, 'VALIDATION');
  const rows = input.map((r, i) => ({ line: Number(r?.line) || i + 2, data: r?.data && typeof r.data === 'object' ? r.data : {} }));
  const checked = checkPatientRows(rows);
  const bad = checked.filter((r) => r.errors.length);
  if (bad.length) {
    const err = badRequest(`${bad.length} row(s) need fixing – nothing was imported`, 'IMPORT_INVALID');
    err.details = bad.map((r) => ({ line: r.line, errors: r.errors.map((e) => ({ ...e, message: PATIENT_IMPORT_ERRORS[e.code] })) }));
    throw err;
  }

  const result = await tx(async (q) => {
    const [clinic] = await q('SELECT code FROM clinics WHERE id = ?', [req.clinicId]);
    // Blank-ID rows get last ID + 1, counted past any CLA-0120 style IDs in the file, so they never take one
    // that a later row of the file brings.
    const own = new RegExp(`^${clinic.code.replace(/[^A-Za-z0-9]/g, '\\$&')}-(\\d+)$`, 'i');
    const maxInFile = Math.max(0, ...checked.map((r) => Number(own.exec(r.data.patient_code || '')?.[1] || 0)));

    const created = [];
    const skipped = [];
    for (const { line, data } of checked) {
      const [dupe] = await q('SELECT TOP 1 patient_code FROM patients WITH (UPDLOCK, HOLDLOCK) WHERE clinic_id = ? AND mobile = ? AND name = ?',
        [req.clinicId, data.mobile, data.name]);
      if (dupe) { skipped.push({ line, name: data.name, patient_code: dupe.patient_code, reason: 'same' }); continue; }
      let code = data.patient_code;
      if (code) {
        const [taken] = await q('SELECT TOP 1 name FROM patients WITH (UPDLOCK, HOLDLOCK) WHERE clinic_id = ? AND patient_code = ?', [req.clinicId, code]);
        if (taken) { skipped.push({ line, name: data.name, patient_code: code, reason: 'idUsed', other: taken.name }); continue; }
      } else {
        code = await nextPatientCode(q, req.clinicId, clinic.code, maxInFile);   // last ID + 1
      }
      const { created_at: createdAt, ...fields } = data;
      await insertRow(q, 'patients', {
        ...fields, clinic_id: req.clinicId, patient_code: code, created_by: req.user.id,
        ...(createdAt ? { created_at: createdAt } : {}),
      });
      created.push(code);
    }
    return { created: created.length, first: created[0] || null, last: created[created.length - 1] || null, skipped };
  });
  res.json(result);
});

// POST /api/patients/bulk { rows: [{ id, patient_code?, name?, gender?, age_years?, dob?, mobile?, alt_mobile?, email?,
//   blood_group?, city?, address?, status? }] } – Registration → Patient Bulk Update (Super Admin only): only the fields
// sent change. Every row is checked first; if any is wrong nothing is saved and the problems come back per patient.
// A new Patient ID must be unique in the clinic; IDs may be swapped between patients in the same save.
const BULK_FIELDS = ['patient_code', 'name', 'gender', 'age_years', 'dob', 'mobile', 'alt_mobile', 'email', 'blood_group', 'city', 'address', 'status'];
const MAX_BULK = 500;
router.post('/bulk', superAdminOnly, async (req, res) => {
  const input = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!input.length) throw badRequest('Nothing to save', 'VALIDATION');
  if (input.length > MAX_BULK) throw badRequest(`At most ${MAX_BULK} patients at a time`, 'VALIDATION');
  const ids = input.map((r) => toId(r?.id, 'patient'));
  if (new Set(ids).size !== ids.length) throw badRequest('A patient is listed twice', 'VALIDATION');
  const found = await query(
    `SELECT id, patient_code, name FROM patients WHERE clinic_id = ? AND id IN (${ids.map(() => '?').join(', ')})`,
    [req.clinicId, ...ids],
  );
  const byId = new Map(found.map((p) => [p.id, p]));
  const changes = [];
  const errors = [];
  for (const [n, r] of input.entries()) {
    const p = byId.get(ids[n]);
    if (!p) { errors.push({ id: ids[n], name: `#${ids[n]}`, message: 'Patient not found' }); continue; }
    try {
      const body = pick(r, BULK_FIELDS);
      const { patient_code: rawCode, ...rest } = body;
      const data = clean(rest);
      if ('name' in data && !data.name) throw badRequest('Name is required', 'VALIDATION');
      if ('mobile' in data && !data.mobile) throw badRequest('Mobile is required', 'VALIDATION');
      if ('blood_group' in data && data.blood_group && !BLOOD_GROUPS.includes(data.blood_group)) throw badRequest('Invalid blood group', 'VALIDATION');
      if ('patient_code' in body) {
        const code = String(rawCode || '').toUpperCase();
        if (!code) throw badRequest('Patient ID is required', 'VALIDATION');
        if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code)) throw badRequest('Patient ID: letters, digits and - only (max 20)', 'VALIDATION');
        if (code !== p.patient_code) data.patient_code = code;
      }
      if (Object.keys(data).length) changes.push({ id: p.id, name: p.name, oldCode: p.patient_code, data });
    } catch (e) {
      errors.push({ id: p.id, name: p.name, message: e.message });
    }
  }

  // Patient IDs: the final ID of every patient in the clinic must stay unique
  const codeChanges = changes.filter((c) => c.data.patient_code);
  if (codeChanges.length) {
    const movedAway = new Set(codeChanges.map((c) => c.oldCode));   // IDs freed by this save
    const seen = new Map();
    for (const c of codeChanges) {
      const code = c.data.patient_code;
      if (seen.has(code)) { errors.push({ id: c.id, name: c.name, message: `Patient ID ${code} is also given to ${seen.get(code)}` }); continue; }
      seen.set(code, c.name);
    }
    const taken = await query(
      `SELECT id, patient_code, name FROM patients WHERE clinic_id = ? AND patient_code IN (${[...seen.keys()].map(() => '?').join(', ')})`,
      [req.clinicId, ...seen.keys()],
    );
    for (const t of taken) {
      if (movedAway.has(t.patient_code)) continue;   // its owner gets a new ID in this same save
      const c = codeChanges.find((x) => x.data.patient_code === t.patient_code && x.id !== t.id);
      if (c) errors.push({ id: c.id, name: c.name, message: `Patient ID ${t.patient_code} is already used by ${t.name}` });
    }
  }

  if (errors.length) {
    const err = badRequest(`${errors.length} patient(s) need fixing – nothing was saved`, 'BULK_INVALID');
    err.details = errors;
    throw err;
  }
  await tx(async (q) => {
    // New IDs go in two steps so swaps (CLA-0001 ⇄ CLA-0002) never hit the unique (clinic, Patient ID) rule
    for (const c of codeChanges) {
      await q('UPDATE patients SET patient_code = ? WHERE id = ? AND clinic_id = ?', [`~TMP-${c.id}`.slice(0, 20), c.id, req.clinicId]);
    }
    for (const c of changes) {
      const { sql, params } = setClause(c.data);
      await q(`UPDATE patients SET ${sql}, updated_at = NOW() WHERE id = ? AND clinic_id = ?`, [...params, c.id, req.clinicId]);
    }
  });
  res.json({ updated: changes.length });
});

// POST /api/patients/with-id { patient_code, name, mobile, ... , force? } – Patient Bulk Update → Missing IDs (Super
// Admin only): register a new patient with a chosen Patient ID (a missing number). The ID must be free in the clinic;
// a same name + mobile match needs force: true, as in normal registration.
router.post('/with-id', superAdminOnly, async (req, res) => {
  const code = String(req.body?.patient_code || '').trim().toUpperCase();
  if (!code) throw badRequest('Patient ID is required', 'VALIDATION');
  if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code)) throw badRequest('Patient ID: letters, digits and - only (max 20)', 'VALIDATION');
  const data = clean(req.body);
  requireFields(data, ['name', 'mobile']);
  if (data.blood_group && !BLOOD_GROUPS.includes(data.blood_group)) throw badRequest('Invalid blood group', 'VALIDATION');

  if (!req.body.force) {
    const dupes = await query(
      'SELECT TOP 5 id, patient_code, name, mobile FROM patients WHERE clinic_id = ? AND mobile = ? AND name = ?',
      [req.clinicId, data.mobile, data.name],
    );
    if (dupes.length) {
      const err = conflict(`Patient already registered as ${dupes[0].patient_code}`, 'POSSIBLE_DUPLICATE');
      err.details = dupes;
      throw err;
    }
  }

  const id = await tx(async (q) => {
    const [taken] = await q('SELECT TOP 1 name FROM patients WITH (UPDLOCK, HOLDLOCK) WHERE clinic_id = ? AND patient_code = ?', [req.clinicId, code]);
    if (taken) throw conflict(`Patient ID ${code} is already used by ${taken.name}`, 'CODE_USED');
    return insertRow(q, 'patients', { ...data, clinic_id: req.clinicId, patient_code: code, created_by: req.user.id });
  });
  res.status(201).json(await getPatient(req.clinicId, id));
});

/* ---------- Patient files: every report / scan of the patient (Patient List → Files, Patient History) ---------- */

// GET /api/patients/:id/attachments – all files of the patient: added here and uploaded with any visit (no file contents)
router.get('/:id/attachments', requirePermission('patient.view', 'patient.history'), async (req, res) => {
  const id = toId(req.params.id);
  const rows = await query(`${ATTACH_SELECT} WHERE a.patient_id = ? AND a.clinic_id = ? ORDER BY a.uploaded_at DESC, a.id DESC`, [id, req.clinicId]);
  res.json({ rows });
});

// POST /api/patients/:id/attachments?type=photo|pdf&category=&name=  (body: the file) – a file of the patient, not of one visit
router.post('/:id/attachments', requirePermission('patient.edit', 'vitals.record', 'bill.create'), async (req, res) => {
  const id = toId(req.params.id);
  const [p] = await query('SELECT id FROM patients WHERE id = ? AND clinic_id = ?', [id, req.clinicId]);
  if (!p) throw notFound('Patient');
  res.status(201).json(await saveAttachment(req, { patientId: id }));
});

// GET /api/patients/attachments/:attId/file – the file itself (opened in the browser)
router.get('/attachments/:attId/file', requirePermission('patient.view', 'patient.history'), async (req, res) => {
  await sendAttachment(req, res, toId(req.params.attId));
});

// DELETE /api/patients/attachments/:attId
router.delete('/attachments/:attId', requirePermission('patient.edit', 'vitals.record', 'bill.create'), async (req, res) => {
  await deleteAttachment(req, toId(req.params.attId));
  res.json({ ok: true });
});

router.get('/:id', requirePermission('patient.view'), async (req, res) => {
  const row = await getPatient(req.clinicId, toId(req.params.id));
  if (!row) throw notFound('Patient');
  res.json(row);
});

// Only Admin / Super Admin (patient.create) can register patients.
// Body may include force: true to register despite a same name + mobile match.
router.post('/', requirePermission('patient.create'), async (req, res) => {
  const data = clean(req.body);
  requireFields(data, ['name', 'mobile']);

  if (!req.body.force) {
    const dupes = await query(
      'SELECT TOP 5 id, patient_code, name, mobile FROM patients WHERE clinic_id = ? AND mobile = ? AND name = ?',
      [req.clinicId, data.mobile, data.name],
    );
    if (dupes.length) {
      const err = conflict(`Patient already registered as ${dupes[0].patient_code}`, 'POSSIBLE_DUPLICATE');
      err.details = dupes;
      throw err;
    }
  }

  const id = await tx(async (q) => {
    const [clinic] = await q('SELECT code FROM clinics WHERE id = ?', [req.clinicId]);
    const code = await nextPatientCode(q, req.clinicId, clinic.code);   // last Patient ID + 1
    return insertRow(q, 'patients', {
      ...data, clinic_id: req.clinicId, patient_code: code, created_by: req.user.id,
    });
  });
  res.status(201).json(await getPatient(req.clinicId, id));
});

router.put('/:id', requirePermission('patient.edit'), async (req, res) => {
  const id = toId(req.params.id);
  const { sql, params } = setClause(clean(req.body));
  const r = await query(`UPDATE patients SET ${sql}, updated_at = NOW() WHERE id = ? AND clinic_id = ?`, [...params, id, req.clinicId]);
  if (!r.affectedRows) throw notFound('Patient');
  res.json(await getPatient(req.clinicId, id));
});

// DELETE /api/patients/:id – Super Admin only. Removes the patient and everything linked to them, in one
// transaction: queue tokens, vitals, attachments, visits, prescriptions, comparative study, bills (+ lines)
// and pharmacy issues (+ lines). Medicines issued to the patient are put back into stock (logged as a return).
router.delete('/:id', async (req, res) => {
  if (req.user.role !== 'super_admin') throw forbidden('Only Super Admin can delete patients');
  const id = toId(req.params.id);
  const clinicId = req.clinicId;
  const result = await tx(async (q) => {
    const [p] = await q('SELECT id, patient_code FROM patients WITH (UPDLOCK, ROWLOCK) WHERE id = ? AND clinic_id = ?', [id, clinicId]);
    if (!p) throw notFound('Patient');

    const ids = async (sql, params) => (await q(sql, params)).map((r) => r.id);
    const visitIds = await ids('SELECT id FROM visits WHERE patient_id = ? AND clinic_id = ?', [id, clinicId]);
    const queueIds = await ids('SELECT id FROM queue_entries WHERE patient_id = ? AND clinic_id = ?', [id, clinicId]);
    const issueIds = await ids(
      `SELECT id FROM pharmacy_issues WHERE clinic_id = ? AND (patient_id = ?${visitIds.length ? ' OR visit_id IN (?)' : ''})`,
      visitIds.length ? [clinicId, id, visitIds] : [clinicId, id],
    );
    const billIds = await ids(
      `SELECT id FROM bills WHERE clinic_id = ? AND (patient_id = ?${visitIds.length ? ' OR visit_id IN (?)' : ''})`,
      visitIds.length ? [clinicId, id, visitIds] : [clinicId, id],
    );

    // Put issued medicines back into stock (items locked in id order, same as dispensing)
    let restored = 0;
    if (issueIds.length) {
      const lines = await q(
        'SELECT item_id, SUM(qty) AS qty FROM pharmacy_issue_items WHERE issue_id IN (?) GROUP BY item_id ORDER BY item_id', [issueIds],
      );
      if (lines.length) {
        await lockStock(q, clinicId);
        for (const l of lines) {
          const [it] = await q('SELECT id, stock_qty FROM items WITH (UPDLOCK, ROWLOCK) WHERE id = ?', [l.item_id]);
          if (!it) continue;
          const balance = r4(Number(it.stock_qty) + Number(l.qty));
          await q('UPDATE items SET stock_qty = ?, updated_at = NOW() WHERE id = ?', [balance, it.id]);
          await insertRow(q, 'stock_movements', {
            clinic_id: clinicId, item_id: it.id, qty_change: l.qty, balance_after: balance,
            reason: 'return', ref_type: 'patient_delete', ref_id: id,
            note: `Patient ${p.patient_code} deleted`, created_by: req.user.id,
          });
          restored += 1;
        }
      }
      await q('DELETE FROM pharmacy_issue_items WHERE issue_id IN (?)', [issueIds]);
      await q('DELETE FROM pharmacy_issues WHERE id IN (?)', [issueIds]);
    }
    if (billIds.length) {
      await q('DELETE FROM bill_items WHERE bill_id IN (?)', [billIds]);
      await q('DELETE FROM bills WHERE id IN (?)', [billIds]);
    }
    if (visitIds.length) {
      await q('DELETE FROM prescriptions WHERE visit_id IN (?)', [visitIds]);
      await q('DELETE FROM comparative_study WHERE visit_id IN (?)', [visitIds]);
    }
    await q('DELETE FROM comparative_study WHERE patient_id = ? AND clinic_id = ?', [id, clinicId]);
    await q(`DELETE FROM patient_vitals WHERE patient_id = ?${queueIds.length ? ' OR queue_id IN (?)' : ''}`, queueIds.length ? [id, queueIds] : [id]);
    await q(`DELETE FROM patient_attachments WHERE patient_id = ?${queueIds.length ? ' OR queue_id IN (?)' : ''}`, queueIds.length ? [id, queueIds] : [id]);
    if (visitIds.length) await q('DELETE FROM visits WHERE id IN (?)', [visitIds]);
    if (queueIds.length) await q('DELETE FROM queue_entries WHERE id IN (?)', [queueIds]);
    await q('DELETE FROM patients WHERE id = ? AND clinic_id = ?', [id, clinicId]);

    return {
      patient_code: p.patient_code, visits: visitIds.length, queue: queueIds.length,
      bills: billIds.length, pharmacy_issues: issueIds.length, stock_items_restored: restored,
    };
  });
  res.json({ ok: true, ...result });
});

export default router;
