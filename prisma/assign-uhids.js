/**
 * Gives every beneficiary without a UHID one, in the MIS format
 * JKCIP-<year registered>-<district code>-<6 digits>, continuing from the
 * highest number already used for that prefix.
 *
 * Usage: node prisma/assign-uhids.js   (also run at the end of import-portal-applications.js)
 */
const { PrismaClient } = require('@prisma/client');

const DISTRICT_CODES = {
  Srinagar: 'SRN', Baramulla: 'BRM', Budgam: 'BDG', Anantnag: 'ANT', Kulgam: 'KLG', Pulwama: 'PLW',
  Shopian: 'SHP', Ganderbal: 'GNL', Bandipora: 'BND', Kupwara: 'KPW', Jammu: 'JMU', Samba: 'SMB',
  Kathua: 'KTH', Udhampur: 'UDH', Reasi: 'RSI', Rajouri: 'RJR', Poonch: 'PNC', Doda: 'DDA',
  Kishtwar: 'KSW', Ramban: 'RMB',
};

async function assignUhids(prisma) {
  const codeCase = Object.entries(DISTRICT_CODES).map(([d, c]) => `WHEN '${d}' THEN '${c}'`).join(' ');
  // "last" is one grouped pass over existing UHIDs (no per-row subquery).
  return prisma.$executeRawUnsafe(`
    WITH todo AS (
      SELECT id, 'JKCIP-' || extract(year FROM "createdAt")::int || '-' ||
             (CASE district ${codeCase} ELSE 'UNK' END) || '-' AS prefix
      FROM "Beneficiary" WHERE uhid IS NULL
    ),
    existing AS (
      SELECT left(uhid, length(uhid) - 6) AS prefix, max(right(uhid, 6)::int) AS last
      FROM "Beneficiary"
      WHERE uhid ~ '^JKCIP-[0-9]{4}-[A-Z]{3}-[0-9]{6}$'
      GROUP BY 1
    ),
    numbered AS (
      SELECT todo.id,
             todo.prefix || lpad((coalesce(existing.last, 0) + row_number() OVER (PARTITION BY todo.prefix ORDER BY todo.id))::text, 6, '0') AS uhid
      FROM todo LEFT JOIN existing USING (prefix)
    )
    UPDATE "Beneficiary" b SET uhid = numbered.uhid FROM numbered WHERE b.id = numbered.id`);
}

module.exports = { assignUhids };

if (require.main === module) {
  const prisma = new PrismaClient();
  const t = Date.now();
  assignUhids(prisma)
    .then((n) => console.log(`UHIDs assigned: ${n} (${((Date.now() - t) / 1000).toFixed(1)} s)`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
