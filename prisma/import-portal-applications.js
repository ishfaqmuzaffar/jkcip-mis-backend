// prisma/import-portal-applications.js
// Loads JKCIP portal applications (from fetch-portal-applications.js, or the
// jkcip-ai mirror E:/jkcip-ai/backend/data/portal-cache.json, same shape)
// into the Beneficiary table, assigns UHIDs, then refreshes
// Scheme.achievedBeneficiaries. The API's nightly portal sync does the same
// thing straight from the portal; this script is for loading a saved file.
//
// Usage:  node prisma/import-portal-applications.js <file.json>
//
// Safe to run again with a newer file: rows are matched on referenceNumber
// (JKCIP-APP-<portal id>); new ones are created, changed ones updated,
// unchanged ones skipped. Rows entered by hand in the MIS are never touched.
// The mapping rules are in portal-mapping.js.

const fs = require('fs');
const { PrismaClient } = require('@prisma/client');
const { assignUhids } = require('./assign-uhids');
const { makeSchemeResolver, mapPortalRecord, upsertPortalRows, refreshSchemeAchieved } = require('./portal-mapping');
const prisma = new PrismaClient();

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: node prisma/import-portal-applications.js <file.json>');
  const { records } = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log(`Read ${records.length} applications from ${file}`);

  const schemeFor = await makeSchemeResolver(prisma);
  const rows = records.map((r) => mapPortalRecord(r, schemeFor));
  const counts = await upsertPortalRows(prisma, rows);
  console.log(`  UHIDs assigned: ${await assignUhids(prisma)}`);
  await refreshSchemeAchieved(prisma);

  const count = (f) => rows.filter(f).length;
  console.log(`\n✅ Portal import complete: ${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged`);
  console.log(`   Approved ${count((r) => r.applicationStatus === 'APPROVED')} | Pending ${count((r) => r.applicationStatus === 'PENDING')} | Reverted ${count((r) => r.applicationStatus === 'REVERTED')} | Rejected ${count((r) => r.applicationStatus === 'REJECTED')}`);
  console.log(`   Subsidy released ${count((r) => r.status === 'SUPPORTED')} (Rs ${rows.reduce((a, r) => a + r.sanctionedAmount, 0).toLocaleString('en-IN')})`);
  console.log(`   Women ${count((r) => r.isWoman)} | Youth ${count((r) => r.isYouth)} | PHH/BPL ${count((r) => r.isBpl)} | with GPS ${count((r) => r.latitude !== null)}`);
  if (Object.keys(schemeFor.unmatched).length) console.log('⚠  No MIS scheme for:', schemeFor.unmatched);
}

main()
  .catch((e) => {
    console.error('❌ Import failed:', e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
