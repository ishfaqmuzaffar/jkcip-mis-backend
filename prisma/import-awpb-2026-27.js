// prisma/import-awpb-2026-27.js
//
// Imports the real AWPB FY 2026-27 budget lines from the PMU's Detailed Table (DT_x_y)
// workbook into one consolidated AWPB + its AWPBLines.
//
// Each DT_x_y sheet is one sub-component's costed activity table:
//   col B = Roman-numeral cost section ("I. Investment Costs"), forward-filled
//   col C = lettered cost sub-section ("A. Capacity building..."), forward-filled
//   col D = activity name, col E = unit  -> a row is a real line item iff both are set
//   col F = annual physical target (quantity), col H = unit cost ('000 INR), col I = total cost ('000 INR)
//   col J = financier sharing pattern (kept in remarks)
//   cols BS/BU/BW/BY = quarterly PHYSICAL target phasing ("Quaterly Planned Budget" block is
//     mislabelled in the sheet - row 4 marks it "PHY" - it is physical, not financial)
//   cols CA..CH = quarterly FINANCIAL phasing, IFAD+Govt pair per quarter ("Quaterly Budget
//     Allocation by Financier"); q{n}Budget = (IFAD + Govt) for that quarter, in '000 INR
//
// Values are in INR '000 in the workbook; everything is scaled x1000 before storing, to match
// Scheme.budget / Beneficiary.sanctionedAmount elsewhere in the MIS (plain rupees).
//
// Sheets that don't match an existing sub-component (DT_4_1, "Project Management") get a new
// Component 4 / sub-component created for them - the RFP describes a 4-component structure,
// but only 3 were ever seeded (see prisma/seed-components.js).
//
// Safe to re-run: finds-or-creates the AWPB by (title, financialYear), replacing its lines.
// Usage: node prisma/import-awpb-2026-27.js ["C:/path/to/AWPB 2026-27.xlsx"]

const { PrismaClient } = require('@prisma/client');
const XLSX = require('xlsx');
const path = require('path');

const prisma = new PrismaClient();

const FILE = process.argv[2] || 'C:/Users/Tahir/Desktop/AWPB 2026-27.xlsx';
const FINANCIAL_YEAR = '2026-27';
const AWPB_TITLE = `AWPB FY ${FINANCIAL_YEAR}`;

// sheet name -> existing SubComponent code (from prisma/seed-components.js)
const SHEET_SUBCOMPONENT = {
  DT_1_1: 'UCFPO',
  DT_1_2: 'ANCP',
  DT_1_3: 'HCS',
  DT_2_1: 'EPS',
  DT_2_2: 'MPS',
  DT_2_3: 'ISS',
  DT_3_1: 'PAST',
  DT_3_2: 'SVC',
  DT_4_1: 'PM', // new: Project Management (Component 4, not in the original 3-component seed)
};

function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}
function str(v) {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s || null;
}
function norm(v) {
  return str(v)?.toLowerCase().replace(/\s+/g, ' ') ?? null;
}

// Column positions aren't fixed across sheets (some have 3 leading numbering/section
// columns, some have none), so every column is located by its own header text instead
// of a hardcoded letter. Headers are scanned across the first few rows since the header
// row itself also shifts (row 2 in some sheets, row 3 in others).
const HEADER_SCAN_ROWS = 6;

/** Returns the column index, or -1. Also records the row the header text was found on
 * into `foundRows` (if given), so the caller can skip the header rows themselves when
 * scanning for data - the header row's own cells ("Unit", "Detailed Cost"...) otherwise
 * look exactly like a valid, if nonsensical, zero-cost data row. */
function findCol(rows, regex, foundRows) {
  for (let r = 0; r < Math.min(HEADER_SCAN_ROWS, rows.length); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      if (row[c] && regex.test(String(row[c]))) {
        if (foundRows) foundRows.push(r);
        return c;
      }
    }
  }
  return -1;
}

/** All (IFAD, Govt) adjacent column pairs in the header area - uniquely identifies the
 * "Quarterly Budget Allocation by Financier" block (the per-line annual sharing columns
 * are labelled IFAD/JK, not IFAD/Govt, so this pattern only matches the quarterly block). */
function findQuarterlyFinancierPairs(rows, foundRows) {
  const pairs = [];
  for (let r = 0; r < Math.min(HEADER_SCAN_ROWS, rows.length); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length - 1; c++) {
      if (norm(row[c]) === 'ifad' && norm(row[c + 1]) === 'govt') { pairs.push([c, c + 1]); if (foundRows) foundRows.push(r); }
    }
  }
  return pairs;
}

/** First (leftmost) occurrence of each Quarter-I..IV header = the physical phasing block,
 * which precedes the financier block in every sheet. */
function findPhysicalQuarterCols(rows, foundRows) {
  const want = [/^quarter-?i$/i, /^quarter-?ii$/i, /^quarter-?iii$/i, /^quarter-?iv$/i];
  return want.map((re) => findCol(rows, re, foundRows));
}

function parseSheet(ws, sheetName) {
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true });

  const headerRows = [];
  const unitCol = findCol(rows, /^unit$/i, headerRows);
  const targetCol = findCol(rows, /target 2026-27/i, headerRows);
  const unitCostCol = findCol(rows, /unit cost/i, headerRows);
  const totalCostCol = findCol(rows, /total financial/i, headerRows);
  const sharingCol = findCol(rows, /sharing pattern/i, headerRows);
  const qTargetCols = findPhysicalQuarterCols(rows, headerRows);
  const qFinancierPairs = findQuarterlyFinancierPairs(rows, headerRows); // up to 4 [ifadCol, govtCol] pairs, Q1..Q4 in order

  if (unitCol < 0 || targetCol < 0 || totalCostCol < 0) {
    console.log(`  ⚠ ${sheetName}: could not locate core columns (unit=${unitCol}, target=${targetCol}, totalCost=${totalCostCol}) - skipping`);
    return [];
  }

  // Data starts strictly after every header row found above - otherwise a header row's own
  // cells ("Unit" in the Unit column, "Detailed Cost" as a name) parse as a bogus data line.
  const dataStartRow = Math.max(...headerRows, -1) + 1;

  const lines = [];
  // Forward-filled "whatever was last seen" in every column left of Unit, for section/
  // sub-section remarks context (e.g. "I. Investment Costs", "A. Training in CSA and GAP").
  const context = new Array(unitCol).fill(null);

  for (let r = dataStartRow; r < rows.length; r++) {
    const row = rows[r] || [];
    const unit = str(row[unitCol]);
    // A real cost line always states its own name on its own row (never inherited), so the
    // name is this row's own rightmost populated cell before the Unit column.
    let nameCol = -1;
    for (let c = unitCol - 1; c >= 0; c--) {
      if (row[c] !== null && row[c] !== undefined && String(row[c]).trim() !== '') { nameCol = c; break; }
    }
    for (let c = 0; c < unitCol; c++) {
      if (row[c] !== null && row[c] !== undefined && String(row[c]).trim() !== '') context[c] = str(row[c]);
    }
    if (!unit || nameCol < 0) continue; // header / subtotal / footnote row, not a cost line

    const name = str(row[nameCol]);
    const remarksParts = context.slice(0, nameCol).filter(Boolean);
    const sharing = sharingCol >= 0 ? str(row[sharingCol]) : null;
    if (sharing) remarksParts.push(`Sharing: ${sharing}`);

    const qTargets = qTargetCols.map((c) => (c >= 0 ? num(row[c]) : 0));
    const qBudgets = [0, 1, 2, 3].map((i) => {
      const pair = qFinancierPairs[i];
      return pair ? (num(row[pair[0]]) + num(row[pair[1]])) * 1000 : 0;
    });

    lines.push({
      activityName: name,
      unit,
      quantity: num(row[targetCol]),
      unitCost: unitCostCol >= 0 ? num(row[unitCostCol]) * 1000 : 0,
      totalCost: num(row[totalCostCol]) * 1000,
      q1Target: qTargets[0], q2Target: qTargets[1], q3Target: qTargets[2], q4Target: qTargets[3],
      q1Budget: qBudgets[0], q2Budget: qBudgets[1], q3Budget: qBudgets[2], q4Budget: qBudgets[3],
      remarks: remarksParts.join(' | ') || null,
    });
  }
  return lines;
}

async function main() {
  console.log(`Reading ${FILE} ...`);
  const wb = XLSX.readFile(path.resolve(FILE));

  const pm = await prisma.component.upsert({
    where: { code: 'COMP-4' },
    update: {},
    create: {
      code: 'COMP-4', name: 'Project Management',
      description: 'PMU/PIU coordination, M&E and project management costs not tied to a farmer-facing component.',
      color: '#64748b', sortOrder: 4, active: true,
    },
  });
  const pmSub = await prisma.subComponent.upsert({
    where: { code: 'PM' },
    update: { componentId: pm.id },
    create: { code: 'PM', name: 'Project Management', description: 'PMU/PIU operating and management costs.', sortOrder: 1, componentId: pm.id },
  });
  console.log(`  Component 4 / PM sub-component ready (${pm.id}/${pmSub.id})`);

  const subComponents = await prisma.subComponent.findMany({ select: { id: true, code: true, componentId: true } });
  const byCode = new Map(subComponents.map((s) => [s.code, s]));

  let allLines = [];
  for (const [sheetName, subCode] of Object.entries(SHEET_SUBCOMPONENT)) {
    const ws = wb.Sheets[sheetName];
    if (!ws) { console.log(`  ⚠ sheet ${sheetName} not found, skipping`); continue; }
    const sub = byCode.get(subCode);
    if (!sub) { console.log(`  ⚠ sub-component ${subCode} not found, skipping ${sheetName}`); continue; }
    const lines = parseSheet(ws, sheetName).map((l) => ({ ...l, componentId: sub.componentId, subComponentId: sub.id }));
    console.log(`  ${sheetName} (${subCode}): ${lines.length} cost lines, total ₹${lines.reduce((a, l) => a + l.totalCost, 0).toLocaleString('en-IN')}`);
    allLines = allLines.concat(lines);
  }

  const admin = await prisma.user.findFirst({ where: { email: 'admin@jkcip.com' } });

  let awpb = await prisma.aWPB.findFirst({ where: { title: AWPB_TITLE, financialYear: FINANCIAL_YEAR } });
  if (!awpb) {
    awpb = await prisma.aWPB.create({
      data: { title: AWPB_TITLE, financialYear: FINANCIAL_YEAR, status: 'DRAFT', createdById: admin?.id },
    });
    await prisma.aWPBHistory.create({
      data: { awpbId: awpb.id, action: 'CREATED', toStatus: 'DRAFT', userId: admin?.id, comments: `Imported from ${path.basename(FILE)} (${allLines.length} cost lines across ${Object.keys(SHEET_SUBCOMPONENT).length} sub-components)` },
    });
    console.log(`Created AWPB #${awpb.id}`);
  } else {
    console.log(`Re-using AWPB #${awpb.id}, replacing its lines`);
  }

  await prisma.aWPBLine.deleteMany({ where: { awpbId: awpb.id } });
  await prisma.aWPBLine.createMany({
    data: allLines.map((l, i) => ({ ...l, awpbId: awpb.id, sortOrder: i })),
  });

  const totals = await prisma.aWPBLine.aggregate({
    where: { awpbId: awpb.id },
    _sum: { q1Budget: true, q2Budget: true, q3Budget: true, q4Budget: true, totalCost: true },
  });
  await prisma.aWPB.update({
    where: { id: awpb.id },
    data: {
      q1Budget: totals._sum.q1Budget || 0,
      q2Budget: totals._sum.q2Budget || 0,
      q3Budget: totals._sum.q3Budget || 0,
      q4Budget: totals._sum.q4Budget || 0,
      totalBudget: totals._sum.totalCost || 0,
    },
  });

  console.log(`\n✅ AWPB #${awpb.id} "${AWPB_TITLE}": ${allLines.length} lines, total budget ₹${(totals._sum.totalCost || 0).toLocaleString('en-IN')}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
