// prisma/import-official-logframe.js
// Loads the official yearly targets and results from the IFAD logframe
// workbook (Project-2000003933-Logframe*.xlsx, sheet "Logframe") into
// IndicatorYearProgress, at national level (district/block/village = '').
//
// Usage:  node prisma/import-official-logframe.js <logframe.xlsx>
//
// The official logframe is the source of truth for reported results. Earlier
// national-level rows (estimates derived from portal application counts) are
// deleted first, so only the official figures remain. District/block-level
// rows are not touched. Safe to run again with an updated workbook.
//
// Workbook layout: column B = indicator / disaggregation label, C/D/E =
// baseline / mid-term / end target, then 3 columns per project year starting
// at column J (Year 1 = 2024): Year Target, Year Result, Cumulative.
// "NA" and blanks are stored as null.

const XLSX = require('xlsx');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const FIRST_YEAR = 2024;
const FIRST_YEAR_COL = 9; // column J

// [row index in the sheet (0-based), label the row must start with, MIS indicator code]
const MAP = [
  [5, 'Males - Males', 'OR-1-M'], [6, 'Females - Females', 'OR-1-F'], [7, 'Young - Young people', 'OR-1-Y'],
  [8, 'Indigenous people', 'OR-1-I'], [9, 'Total number of persons receiving services', 'OR-1-T'],
  [10, 'Male - Percentage', 'OR-1-MP'], [11, 'Female - Percentage', 'OR-1-FP'], [12, 'Young - Percentage', 'OR-1-YP'],
  [14, 'Household members - Number of people', 'OR-1B-HM'], [16, 'Women-headed households', 'OR-1A-WH'],
  [17, 'Non-women-headed households', 'OR-1A-NH'], [18, 'Households - Households', 'OR-1A-TH'],
  [20, 'Households - Percentage', 'GL-1'], [22, 'Household - Percentage', 'GL-2'], [24, 'Households - Percentage', 'GL-3'],
  [26, 'Saffron Kg/ha', 'DO-SAFF-P'], [27, 'Kashmiri Chilli Kg/ha', 'DO-CHIL-P'], [28, 'Apple (MT/Ha)', 'DO-APPL-P'],
  [29, 'Walnut (MT/Ha)', 'DO-WALN-P'], [30, 'Mango (MT/Ha)', 'DO-MANG-P'], [31, 'Citrus (MT/Ha)', 'DO-CITR-P'],
  [32, 'Stone fruits(MT/Ha)', 'DO-STON-P'],
  [34, 'Saffron (percentage)', 'DO-SAFF-A'], [35, 'Vegetables (percentage)', 'DO-VEGE-A'],
  [36, 'Kashmiri Chilli (percentage)', 'DO-CHIL-A'], [37, 'Apple (percentage)', 'DO-APPL-A'],
  [38, 'Stone fruits (percentage)', 'DO-STON-A'], [39, 'Mango (percentage)', 'DO-MANG-A'], [40, 'Citrus (percentage)', 'DO-CITR-A'],
  [42, 'Males - Males', 'OC1-221-M'], [43, 'Females - Females', 'OC1-221-F'], [44, 'Indigenous people', 'OC1-221-I'],
  [45, 'Young - Young people', 'OC1-221-Y'], [46, 'Total number of persons with new jobs', 'OC1-221-T'],
  [47, 'Persons with disabilities', 'OC1-221-D'],
  [49, 'Number of POs', 'OC1-224-PO'], [50, 'Total number of POs members', 'OC1-224-TM'],
  [51, 'Males POs members', 'OC1-224-MM'], [52, 'Females POs members', 'OC1-224-FM'], [53, 'Young POs members', 'OC1-224-YM'],
  [55, 'Percentage of rural POs', 'OC1-225'],
  [57, 'Number - Number', 'OP11-FPO'], [59, 'Total number of persons', 'OP11-214'],
  [61, 'Total number of household members', 'OC2-322-HM'], [62, 'Households - Percentage', 'OC2-322-PCT'],
  [63, 'Households - Households', 'OC2-322-HH'], [65, 'Hectares of land', 'OC2-NICHE'], [67, 'Hectares of land', 'OC2-HORT'],
  [69, 'Farmers - Number', 'OP21-GAP'],
  [71, 'Males - Males', 'OP22-113-M'], [72, 'Females - Females', 'OP22-113-F'], [73, 'Young - Young people', 'OP22-113-Y'],
  [74, 'Total rural producers', 'OP22-113-T'], [76, 'Hectares of land', 'OP22-314'],
  [78, 'Water systems - Number', 'OP23-WMS'], [80, 'Nurseries - Number', 'OP24-NUR'],
  [82, 'Farmers - Percentage', 'OC3-FGP'], [84, 'Percentage of enterprises', 'OC3-222'],
  [86, 'Enterprises - Percentage', 'OC3-MKT-PCT'], [88, 'Start-ups - Percentage', 'OC3-YUTH'],
  [90, 'Enterprises - Number', 'OP31-ENT'],
  [92, 'Males - Males', 'OP31-212-M'], [93, 'Females - Females', 'OP31-212-F'], [94, 'Young - Young people', 'OP31-212-Y'],
  [95, 'Persons trained in IGAs or BM (total)', 'OP31-212-T'],
  [97, 'MSP - Number', 'OP32-MSP'], [99, 'Meets - Number', 'OP32-BSM'],
  [101, 'Start-ups - Number', 'OP33-SEED'], [103, 'Start-ups - Number', 'OP33-SCALE'],
  [105, 'Percentage - Percentage', 'OC4-WOOL'], [107, 'Percentage - Percentage', 'OC4-LIV'],
  [109, 'Percentage - Percentage', 'OC4-YUTH'], [111, 'Percentage - Percentage', 'OP41-WOOL'],
  [113, 'Number - Number', 'OP42-VUL'], [115, 'Number - Number', 'OP42-CLUB'],
  [117, 'Household members - Number of people', 'OC5-SF21-HM'], [118, 'Indigenous households', 'OC5-SF21-IH'],
  [119, 'Women-headed households', 'OC5-SF21-WH'], [120, 'Households - Percentage', 'OC5-SF21-PCT'],
  [121, 'Households - Households', 'OC5-SF21-TH'],
  [123, 'Household members - Number of people', 'OC5-SF22-HM'], [124, 'Indigenous households', 'OC5-SF22-IH'],
  [125, 'Women-headed households', 'OC5-SF22-WH'], [126, 'Households - Percentage', 'OC5-SF22-PCT'],
  [127, 'Households - Households', 'OC5-SF22-TH'],
  [129, 'Studies - Number', 'OP51-STU'], [131, 'Workshops - Number', 'OP51-WRK'], [133, 'Positions in place', 'OP52-STAFF'],
];

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || /^n\/?a$/i.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: node prisma/import-official-logframe.js <logframe.xlsx>');
  const wb = XLSX.readFile(file);
  const ws = wb.Sheets.Logframe;
  if (!ws) throw new Error('Workbook has no "Logframe" sheet');
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: true, defval: '' });

  // Year columns from the header row ("Project Yr 1 (2024)" ...), checked against the expected layout.
  const header = rows[2] || [];
  const years = [];
  for (let c = FIRST_YEAR_COL; c < header.length; c += 3) {
    const m = clean(header[c]).match(/\((\d{4})\)/);
    if (!m) break;
    years.push({ year: Number(m[1]), col: c });
  }
  if (!years.length || years[0].year !== FIRST_YEAR) throw new Error(`Unexpected year header: "${clean(header[FIRST_YEAR_COL])}"`);

  const indicators = new Map((await prisma.indicator.findMany({ select: { id: true, code: true } })).map((i) => [i.code, i.id]));
  const source = `Official JKCIP logframe (${require('path').basename(file)})`;

  // Validate every mapping before writing anything.
  for (const [r, label, code] of MAP) {
    const got = clean(rows[r]?.[1]);
    if (!got.toLowerCase().startsWith(label.toLowerCase())) {
      throw new Error(`Row ${r + 1}: expected "${label}…" for ${code}, found "${got}". Has the workbook layout changed?`);
    }
    if (!indicators.has(code)) throw new Error(`Indicator ${code} not found in the MIS`);
  }

  const writes = [];
  const baselineFixes = [];
  for (const [r, , code] of MAP) {
    const row = rows[r];
    const indicatorId = indicators.get(code);
    const baseline = num(row[2]);
    if (baseline !== null) baselineFixes.push({ code, baseline });
    for (const { year, col } of years) {
      const annualTarget = num(row[col]);
      const annualResult = num(row[col + 1]);
      const cumulativeResult = num(row[col + 2]);
      if (annualTarget === null && annualResult === null && cumulativeResult === null) continue;
      writes.push({ indicatorId, code, reportYear: year, annualTarget, annualResult, cumulativeResult });
    }
  }

  await prisma.$transaction(async (tx) => {
    // Remove earlier national-level figures (estimates); official figures replace them.
    const removed = await tx.indicatorYearProgress.deleteMany({ where: { district: '', block: '', village: '' } });
    console.log(`Removed ${removed.count} earlier national-level rows`);
    for (const w of writes) {
      await tx.indicatorYearProgress.create({
        data: {
          indicatorId: w.indicatorId, reportYear: w.reportYear,
          annualTarget: w.annualTarget, annualResult: w.annualResult, cumulativeResult: w.cumulativeResult,
          district: '', block: '', village: '',
          evidenceSource: source, lastReportedAt: new Date(),
        },
      });
    }
    for (const f of baselineFixes) {
      await tx.indicator.update({ where: { id: indicators.get(f.code) }, data: { baseline: f.baseline } });
    }
  });

  const byYear = {};
  for (const w of writes) byYear[w.reportYear] = (byYear[w.reportYear] || 0) + 1;
  console.log(`✅ Loaded ${writes.length} official year rows for ${new Set(writes.map((w) => w.code)).size} indicators:`, byYear);
  console.log(`   Baselines set from the workbook: ${baselineFixes.length}`);
}

main()
  .catch((e) => {
    console.error('❌', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
