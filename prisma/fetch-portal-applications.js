// prisma/fetch-portal-applications.js
// Downloads every application from the live JKCIP portal report API
// (jkcip.jk.gov.in/jkcip-report) into a local JSON file that
// import-portal-applications.js then loads into the Beneficiary table.
//
// Usage:
//   node prisma/fetch-portal-applications.js [credentials.env] [out.json] [seed.json]
//
// seed.json (optional): an earlier download or the jkcip-ai mirror
// (E:/jkcip-ai/backend/data/portal-cache.json). Its records fill gaps until
// the live passes have seen every application; live data always wins.
//
// Credentials: JKCIP_PORTAL_USERNAME / JKCIP_PORTAL_PASSWORD (and optional
// JKCIP_PORTAL_BASE_URL) from the environment, or from the .env file given as
// the first argument (e.g. E:/jkcip-ai/backend/.env, which already has them).
//
// Why several passes: the portal's report endpoint only supports page/size
// (sort is ignored), and its row order is effectively random on every request,
// so one walk through the pages sees only about two-thirds of the
// applications. We walk all pages repeatedly, merging by application id. The
// rows served per pass gives the true total, so we stop once every
// application has been seen live. The file is saved after every pass, so a
// partial run is still usable. Each pass takes ~20 min (~14 ms per row
// server-side, whatever the page size).
//
// Each token is also invalidated by the next login with the same account
// (e.g. the jkcip-ai scanner), so a fresh token is fetched per request.

const fs = require('fs');
const path = require('path');

const [, , envFile, outArg, seedFile] = process.argv;
if (envFile) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && m[1].startsWith('JKCIP_PORTAL_') && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^"|"$/g, '');
    }
  }
}

const BASE_URL = process.env.JKCIP_PORTAL_BASE_URL || 'https://jkcip.jk.gov.in/jkcip-report';
const USERNAME = process.env.JKCIP_PORTAL_USERNAME;
const PASSWORD = process.env.JKCIP_PORTAL_PASSWORD;
const PAGE_SIZE = 1000;
const MAX_PASSES = 16;
const OUT = outArg || path.join(__dirname, '..', '..', 'data-import', `portal-applications-${new Date().toISOString().slice(0, 10)}.json`);

// Only the fields the import uses — the API returns 300+ per record.
const KEEP = [
  'id', 'applicant_name', 'basic_nameof_promotor', 'division_name', 'district_name', 'block_name',
  'agency_names', 'department_names', 'scheme_name', 'scheme_id', 'created_date',
  'gender', 'age', 'category', 'phh', 'ad_phh', 'mobile', 'basic_mobile',
  'village_name', 'basic_village_name', 'activity_village_name',
  'flo_latitude', 'flo_longitude',
  'is_verified_by_so', 'is_verified_by_flo', 'is_approved', 'is_approved_by_dio',
  'dio_approval_date', 'dio_rejection_status', 'dio_rejection_date', 'dio_rejection_remarks',
  'is_revert_by_so', 'is_revert_by_flo', 'is_revert_by_dio', 'is_revert_by_bo', 'is_revert_by_cio', 'is_revert_by_md',
  'is_approved_by_dio_release_subsidy', 'subsidy_release_amount', 'subsidy_release_date',
  'loan_sanction_status', 'loan_sanction_date',
];

async function token() {
  const res = await fetch(`${BASE_URL}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`token request failed: ${res.status}`);
  const { token: t } = await res.json();
  if (!t) throw new Error('token response had no token');
  return t;
}

async function page(n) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/jkcip/jkcip-report?page=${n}&size=${PAGE_SIZE}`, {
        method: 'POST', // the API requires POST for this read
        headers: { Authorization: `Bearer ${await token()}` },
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body)) throw new Error('response was not an array');
      return body;
    } catch (err) {
      if (attempt >= 4) throw new Error(`page ${n}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function main() {
  if (!USERNAME || !PASSWORD) {
    throw new Error('Set JKCIP_PORTAL_USERNAME / JKCIP_PORTAL_PASSWORD, or pass a .env file that has them');
  }
  const slimOf = (r) => {
    const slim = {};
    for (const k of KEEP) slim[k] = r[k] ?? null;
    return slim;
  };
  const seed = new Map();
  if (seedFile) {
    for (const r of JSON.parse(fs.readFileSync(seedFile, 'utf8')).records) seed.set(r.id, slimOf(r));
    console.log(`Seeded ${seed.size} records from ${seedFile}`);
  }
  const live = new Map();
  const save = () => {
    const records = [...live.values()];
    for (const [id, r] of seed) if (!live.has(id)) records.push(r);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), liveCount: live.size, records }));
    return records.length;
  };
  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    const before = live.size;
    let rowsThisPass = 0;
    for (let n = 0; ; n++) {
      const rows = await page(n);
      rowsThisPass += rows.length;
      for (const r of rows) live.set(r.id, slimOf(r));
      if (rows.length < PAGE_SIZE) break;
    }
    const saved = save();
    console.log(`${new Date().toLocaleTimeString()} pass ${pass}: portal total ${rowsThisPass}, +${live.size - before} new, seen live ${live.size}, saved ${saved} to ${OUT}`);
    if (live.size >= rowsThisPass) {
      console.log('Every application has been seen live - done.');
      return;
    }
  }
  console.log(`Stopped after ${MAX_PASSES} passes; records not seen live came from the seed file.`);
}

main().catch((e) => {
  console.error('Fetch failed:', e.message);
  process.exit(1);
});
