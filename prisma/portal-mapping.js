// prisma/portal-mapping.js
// How a JKCIP portal application becomes an MIS Beneficiary row. Shared by
// the command-line import (import-portal-applications.js) and the nightly
// portal sync in the API (src/portal-sync), so both apply the same rules.
//
// Mapping decisions:
//  - applicationStatus: REJECTED if the DIO rejected it and it was not later
//    approved; APPROVED if is_approved; REVERTED if any stage reverted it;
//    otherwise PENDING. (The portal's is_rejected_by_dio flag is always
//    false, so dio_rejection_status is used instead.)
//  - status: SUPPORTED once the DIO released the subsidy; APPROVED if
//    approved; VERIFIED once the SO or FLO verified it; else IDENTIFIED.
//  - sanctionedAmount = subsidy_release_amount (money actually released).
//  - isBpl: phh or ad_phh is "Yes" (same rule as the jkcip-ai app).
//  - isYouth: age 15-35. isWoman: gender Female.
//  - category: GENERAL/SC/ST/OBC as given; anything else (Other, Chopans/
//    Gaddis, RBA, blank...) becomes GENERAL with isGeneral=false, and the
//    portal's original value is kept in remarks.
//  - GPS: the FLO's field-verification coordinates, only if inside J&K.
//  - agency: the implementing agency (PIU); drives what PIU users can see.

const crypto = require('crypto');

const BATCH_ID = 'jkcip-portal';
const REF_PREFIX = 'JKCIP-APP-';

// Only the portal fields the mapping uses — the API returns 300+ per record.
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

const slimRecord = (r) => {
  const slim = {};
  for (const k of KEEP) slim[k] = r[k] ?? null;
  return slim;
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const titleCase = (s) => (s ? String(s).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).trim() : null);
const date = (s) => {
  const d = s ? new Date(s) : null;
  return d && !isNaN(d) ? d : null;
};
const coord = (s, min, max) => {
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const REVERT_STAGES = ['so', 'flo', 'dio', 'bo', 'cio', 'md'];
const KNOWN_CATEGORIES = ['GENERAL', 'SC', 'ST', 'OBC'];

/** portal scheme_name → MIS Scheme.id; unmatched names are counted in `.unmatched`. */
async function makeSchemeResolver(prisma) {
  const schemes = await prisma.scheme.findMany({ select: { id: true, code: true, title: true } });
  const byTitle = new Map();
  for (const s of schemes) {
    const k = norm(s.title);
    byTitle.set(k, [...(byTitle.get(k) || []), s]);
  }
  const unmatched = {};
  const resolve = (r) => {
    const hits = byTitle.get(norm(r.scheme_name)) || [];
    if (hits.length === 1) return hits[0].id;
    if (hits.length > 1) {
      // "Entrepreneur managed ASC" exists under both Agriculture (ANCP) and
      // Horticulture (HCS); pick by the implementing agency.
      const hort = /horticulture/i.test(r.agency_names || '');
      const pick = hits.find((s) => (hort ? s.code.startsWith('HCS') : !s.code.startsWith('HCS')));
      return (pick || hits[0]).id;
    }
    const key = r.scheme_name || '(none)';
    unmatched[key] = (unmatched[key] || 0) + 1;
    return null;
  };
  resolve.unmatched = unmatched;
  return resolve;
}

/** One portal record → Beneficiary data (includes sourceHash for change detection). */
function mapPortalRecord(r, schemeFor) {
  const rawCategory = (r.category || '').trim();
  const category = KNOWN_CATEGORIES.includes(rawCategory.toUpperCase()) ? rawCategory.toUpperCase() : 'GENERAL';
  const age = Number.isFinite(Number(r.age)) && r.age !== null ? Math.round(Number(r.age)) : null;

  let applicationStatus = 'PENDING';
  if (r.dio_rejection_status && !r.is_approved) applicationStatus = 'REJECTED';
  else if (r.is_approved) applicationStatus = 'APPROVED';
  else if (REVERT_STAGES.some((s) => r[`is_revert_by_${s}`])) applicationStatus = 'REVERTED';

  let status = 'IDENTIFIED';
  if (r.is_approved_by_dio_release_subsidy) status = 'SUPPORTED';
  else if (r.is_approved) status = 'APPROVED';
  else if (r.is_verified_by_flo || r.is_verified_by_so) status = 'VERIFIED';

  const remarks = [`Imported from JKCIP portal, application #${r.id}.`];
  if (rawCategory && !KNOWN_CATEGORIES.includes(rawCategory.toUpperCase())) remarks.push(`Portal category: ${rawCategory}.`);
  if (applicationStatus === 'REJECTED' && r.dio_rejection_remarks) remarks.push(`DIO rejection: ${String(r.dio_rejection_remarks).trim().slice(0, 300)}`);

  const row = {
    referenceNumber: `${REF_PREFIX}${r.id}`,
    fullName: (r.applicant_name || r.basic_nameof_promotor || 'Unknown').trim(),
    gender: r.gender || null,
    age,
    phone: r.mobile || r.basic_mobile || null,
    district: titleCase(r.district_name),
    block: r.block_name ? String(r.block_name).trim() : null,
    village: r.village_name || r.basic_village_name || r.activity_village_name || null,
    latitude: coord(r.flo_latitude, 32, 37.2),
    longitude: coord(r.flo_longitude, 72.5, 80.5),
    isYouth: age !== null && age >= 15 && age <= 35,
    isWoman: r.gender === 'Female',
    isBpl: r.phh === 'Yes' || r.ad_phh === 'Yes',
    isGeneral: rawCategory.toUpperCase() === 'GENERAL',
    category,
    applicationStatus,
    status,
    sanctionedAmount: Number(r.subsidy_release_amount) || 0,
    approvedAt: r.is_approved ? date(r.dio_approval_date) : null,
    subsidyReleasedAt: r.is_approved_by_dio_release_subsidy ? date(r.subsidy_release_date) : null,
    rejectedAt: applicationStatus === 'REJECTED' ? date(r.dio_rejection_date) : null,
    remarks: remarks.join(' '),
    importBatchId: BATCH_ID,
    schemeId: schemeFor(r),
    agency: r.agency_names ? String(r.agency_names).trim() : null,
    createdAt: date(r.created_date) || new Date(),
  };
  row.sourceHash = crypto.createHash('sha1').update(JSON.stringify(row)).digest('hex');
  return row;
}

/**
 * Writes mapped rows: creates new applications, updates changed ones (by
 * sourceHash), leaves unchanged ones alone. Rows entered by hand in the MIS
 * (other referenceNumbers) are never touched. Returns counts.
 */
async function upsertPortalRows(prisma, rows, chunk = 1000) {
  const counts = { created: 0, updated: 0, unchanged: 0 };
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const existing = new Map(
      (await prisma.beneficiary.findMany({
        where: { referenceNumber: { in: part.map((r) => r.referenceNumber) } },
        select: { id: true, referenceNumber: true, sourceHash: true },
      })).map((b) => [b.referenceNumber, b]),
    );
    const toCreate = part.filter((r) => !existing.has(r.referenceNumber));
    const toUpdate = part.filter((r) => existing.has(r.referenceNumber) && existing.get(r.referenceNumber).sourceHash !== r.sourceHash);
    counts.unchanged += part.length - toCreate.length - toUpdate.length;
    if (toCreate.length) {
      counts.created += (await prisma.beneficiary.createMany({ data: toCreate, skipDuplicates: true })).count;
    }
    if (toUpdate.length) {
      await prisma.$transaction(
        toUpdate.map(({ referenceNumber, createdAt, ...data }) =>
          prisma.beneficiary.update({ where: { id: existing.get(referenceNumber).id }, data }),
        ),
      );
      counts.updated += toUpdate.length;
    }
  }
  return counts;
}

/** Scheme.achievedBeneficiaries = approved applications per scheme. */
async function refreshSchemeAchieved(prisma) {
  const schemes = await prisma.scheme.findMany({ select: { id: true } });
  const approved = await prisma.beneficiary.groupBy({
    by: ['schemeId'],
    where: { applicationStatus: 'APPROVED', schemeId: { not: null } },
    _count: { _all: true },
  });
  const approvedBy = new Map(approved.map((a) => [a.schemeId, a._count._all]));
  await prisma.$transaction(
    schemes.map((s) => prisma.scheme.update({ where: { id: s.id }, data: { achievedBeneficiaries: approvedBy.get(s.id) || 0 } })),
  );
  return schemes.length;
}

module.exports = {
  BATCH_ID, REF_PREFIX, KEEP, slimRecord, makeSchemeResolver, mapPortalRecord, upsertPortalRows, refreshSchemeAchieved,
};
