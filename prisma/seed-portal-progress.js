// prisma/seed-portal-progress.js
// Writes IndicatorYearProgress rows sourced from the JKCIP applicant portal
// (jkcip.jk.gov.in), for the 8 indicators that can be honestly derived from
// approved-application counts. Pulled via browser-driven Quick Report queries
// on 2026-07-13, national aggregate level (district/block/village = '').
//
// No project activity exists before FY2025 (Apr 2025), confirmed by querying
// the portal with End Date capped at 2025-03-31 -> "No data available".
// So FY2025's annualResult == cumulativeResult (nothing precedes it), and
// FY2026's cumulativeResult = FY2025 cumulative + FY2026 increment.
//
// Safe to run multiple times - uses upsert.
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const SOURCE = 'JKCIP Portal (jkcip.jk.gov.in) — Quick Report, approved applications';

// { code, fy2025: cumulative approved thru 31 Mar 2026, fy2026Inc: approved 1 Apr - 13 Jul 2026 }
const DATA = [
  { code: 'OP11-FPO',     fy2025: 0,     fy2026Inc: 0 },
  { code: 'OP23-WMS',     fy2025: 1777,  fy2026Inc: 233 },
  { code: 'OP24-NUR',     fy2025: 138,   fy2026Inc: 1 },
  { code: 'OP31-ENT',     fy2025: 509,   fy2026Inc: 127 },
  { code: 'OP33-SEED',    fy2025: 0,     fy2026Inc: 0 },
  { code: 'OP33-SCALE',   fy2025: 0,     fy2026Inc: 0 },
  { code: 'OP42-VUL',     fy2025: 5688,  fy2026Inc: 166 },
  { code: 'OP22-113-T',   fy2025: 30714, fy2026Inc: 4383 },
  { code: 'OP22-113-M',   fy2025: 22927, fy2026Inc: 3072 },
  { code: 'OP22-113-F',   fy2025: 7780,  fy2026Inc: 1308 },
  // Approximate: portal only exposes youth as a % at Component level (18% FY2025, 21% FY2026),
  // not an exact count like it does for gender.
  { code: 'OP22-113-Y',   fy2025: 5529,  fy2026Inc: 920, approx: true },
];

async function writeYear(indicatorId, reportYear, annualResult, cumulativeResult, approx) {
  const remarks = approx
    ? `Auto-fetched from JKCIP portal. Youth count is approximate (derived from Component-level %, not an exact figure).`
    : `Auto-fetched from JKCIP portal (exact approved-application count).`;
  await prisma.indicatorYearProgress.upsert({
    where: {
      indicatorId_reportYear_district_block_village: {
        indicatorId, reportYear, district: '', block: '', village: '',
      },
    },
    update: {
      annualResult, cumulativeResult,
      evidenceSource: SOURCE, remarks,
      lastReportedAt: new Date(),
    },
    create: {
      indicatorId, reportYear, district: '', block: '', village: '',
      annualResult, cumulativeResult,
      evidenceSource: SOURCE, remarks,
      lastReportedAt: new Date(),
    },
  });
}

async function main() {
  console.log('Writing portal-derived IndicatorYearProgress...\n');
  let written = 0;
  for (const d of DATA) {
    const indicator = await prisma.indicator.findUnique({ where: { code: d.code } });
    if (!indicator) {
      console.warn(`  ⚠ Indicator ${d.code} not found — skipping`);
      continue;
    }
    // FY2025: nothing precedes it, so annual == cumulative
    await writeYear(indicator.id, 2025, d.fy2025, d.fy2025, d.approx);
    // FY2026: cumulative = FY2025 cumulative + this year's increment
    await writeYear(indicator.id, 2026, d.fy2026Inc, d.fy2025 + d.fy2026Inc, d.approx);
    console.log(`  ✓ ${d.code}: FY2025=${d.fy2025} | FY2026 annual=${d.fy2026Inc} cumulative=${d.fy2025 + d.fy2026Inc}`);
    written += 2;
  }
  console.log(`\n🎉 Wrote ${written} IndicatorYearProgress rows.`);
}

main()
  .catch((e) => { console.error('❌ Failed:', e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
