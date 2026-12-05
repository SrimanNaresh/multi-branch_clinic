import './load-env.js';

const bool = (v, dflt) => (v === undefined || v === '' ? dflt : /^(1|true|yes)$/i.test(v));

export const env = {
  port: Number(process.env.PORT || 5180),
  host: process.env.HOST || undefined,            // e.g. 127.0.0.1 behind a reverse proxy
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5180').split(',').map((s) => s.trim()),
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 1433),
    instance: process.env.DB_INSTANCE || '',          // e.g. SQLEXPRESS (then DB_PORT is ignored)
    user: process.env.DB_USER || 'sa',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'T_multi_branch',
    encrypt: bool(process.env.DB_ENCRYPT, true),
    trustServerCertificate: bool(process.env.DB_TRUST_CERT, true),
    poolSize: Number(process.env.DB_POOL_SIZE || 10),
  },
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  tz: process.env.APP_TZ || 'Asia/Kolkata',
  tzOffsetMinutes: Number(process.env.TZ_OFFSET_MINUTES || 330),   // clinic time = UTC + 5:30
  // Patient Bulk Update → Missing IDs: each clinic's Patient ID range (CLA:201-2173,CLB:1-500) and IDs not counted
  patientIdRanges: Object.fromEntries((process.env.PATIENT_ID_RANGES || '').split(',')
    .map((s) => /^\s*([A-Za-z0-9]+)\s*:\s*(\d+)\s*-\s*(\d+)\s*$/.exec(s))
    .filter(Boolean).map((m) => [m[1].toUpperCase(), { from: Number(m[2]), to: Number(m[3]) }])),
  patientIdIgnore: (process.env.PATIENT_ID_IGNORE || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
};

if (process.env.NODE_ENV === 'production' && env.jwtSecret === 'dev-only-secret') {
  throw new Error('JWT_SECRET must be set in production');
}
