// One-off, re-runnable import of real physical-achievement data (reported "as of 30 Sep 2026")
// against the existing FY2026-27 AWPB (id built below from financialYear lookup).
//
// Sources: Final_Physical_progress_JKCIP_PSM_filled_v2.xlsx (master, national totals, Q1/Q2 split),
// AWPB_Horticulture_PSM_filled_v2.xlsx and AWPB_Upscaling_and_start-ups_PSM_filled_v2.xlsx
// (Kashmir/Jammu regional split for HCS, UCFPO and ISS lines respectively).
//
// Matching is by activityName -> source indicator, done manually against the AWPBLine rows
// created by import-awpb-2026-27.js, cross-checked against each source's own AWPB-target
// column equalling AWPBLine.quantity. Lines are left unmapped (no update) wherever the budget
// line has no distinct physical indicator, or where units don't align (e.g. area-in-Kanal
// AWPBLine rows vs farmer-count indicators in the niche-crop section), or where a master
// indicator combines two AWPBLines that can't be safely split (e.g. the two income-
// diversification enterprise-support lines under SVC).
//
// Values are taken as reported; a blank progress cell in a source that has already-closed
// reporting quarters (Q1/Q2 FY2026-27) is treated as 0, not "no data", consistent with how
// the regional-split files report the same lines as explicit 0.

const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

// activityName -> { q1Achieved?, q2Achieved?, kashmirAchieved?, jammuAchieved? }
const MAP = {
  // ── UCFPO ──────────────────────────────────────────────────────────────
  "Exposure visit to well managed FPOs /a": { q1Achieved: 0, kashmirAchieved: 0, jammuAchieved: 0 },
  "Capacity building of FPO-DO ( sessions of 5 days and two sessions per person) /d": { q1Achieved: 54 },
  "Training in fruit tree management /e (5 per FPO for 5 days for 60 FPOs) /g": { q1Achieved: 106 },
  "FPO Business plan preparation": { q1Achieved: 0, kashmirAchieved: 0, jammuAchieved: 0 },
  "FPO-bankable sub-project preparartion /i": { q1Achieved: 0 },
  "FPO mobilization support /j": { q1Achieved: 5, q2Achieved: 27, kashmirAchieved: 17, jammuAchieved: 15 },
  "Management cost support - first three year /k": { q1Achieved: 0, q2Achieved: 0, kashmirAchieved: 0, jammuAchieved: 0 },
  "Office equipments": { q1Achieved: 0, q2Achieved: 10, kashmirAchieved: 2, jammuAchieved: 8 },
  "Matching Equity support /l": { q1Achieved: 0, q2Achieved: 2, kashmirAchieved: 0, jammuAchieved: 2 },
  "Apex Cooperative Support /m": { q1Achieved: 0 },
  "Farm mechanization and drudgey reduction": { q1Achieved: 8, q2Achieved: 13, kashmirAchieved: 12, jammuAchieved: 9 },
  "Water management support": { q1Achieved: 3, q2Achieved: 7, kashmirAchieved: 4, jammuAchieved: 6 },
  "Aggregation support": { q1Achieved: 1, q2Achieved: 8, kashmirAchieved: 4, jammuAchieved: 5 },
  "FPO managed ASC": { q1Achieved: 8, q2Achieved: 7, kashmirAchieved: 5, jammuAchieved: 10 },
  "Other emerging businesses": { q1Achieved: 0, q2Achieved: 7, kashmirAchieved: 1, jammuAchieved: 6 },

  // ── ANCP ───────────────────────────────────────────────────────────────
  "Training for Trainers - Within State /a": { q2Achieved: 920 },
  "Training for Trainers - National /b": { q1Achieved: 0, q2Achieved: 31 },
  "B. Field Staff training /c": { q1Achieved: 0, q2Achieved: 920 },
  "C. Training for Farmers /d": { q1Achieved: 0, q2Achieved: 52 },
  "D. Exposure visits to staff - National /e": { q1Achieved: 0 },
  "E. Exposure visit - International /f": { q1Achieved: 0 },
  "Saffron CoE business plan development": {},
  "CoE Tulip feasibility study": { q2Achieved: 1 },
  "Seed Village Promotion /g": { q1Achieved: 0, q2Achieved: 5 },
  "Seed Business /h": { q1Achieved: 0, q2Achieved: 0 },
  "1. Rural Credit Workshops /i": { q1Achieved: 151 },
  "I. Water Management systems": { q1Achieved: 20, q2Achieved: 40 },
  "J. Protected Cultivation": { q1Achieved: 4, q2Achieved: 4 },

  // ── HCS ────────────────────────────────────────────────────────────────
  "Training for Trainers - Within State /b": { q1Achieved: 0, q2Achieved: 500, kashmirAchieved: 500 },
  "Training for Trainers - National /c": { q1Achieved: 0, q2Achieved: 0 },
  "Field Staff training /d": { q1Achieved: 0, q2Achieved: 500, kashmirAchieved: 500 },
  "Training for Farmers /e": { q1Achieved: 40, q2Achieved: 50, kashmirAchieved: 90 },
  "Exposure visits to staff - National /f": { q1Achieved: 0, q2Achieved: 0 },
  "Nurseries - Apple and Pear": { kashmirAchieved: 0, jammuAchieved: 2 },
  "Nurseries - Walnuts": { kashmirAchieved: 0, jammuAchieved: 0 },
  "Nurseries - Stonefruits": { kashmirAchieved: 0, jammuAchieved: 0 },
  "Nurseries - Mango, Litchis, Citrus": { kashmirAchieved: 0, jammuAchieved: 2 },
  "Rural Credit Workshops /j": { q1Achieved: 0 },
  "Solar Fencing": { q1Achieved: 0, q2Achieved: 0, kashmirAchieved: 0, jammuAchieved: 0 },
  "Entrepreneur managed ASC": { q2Achieved: 13, kashmirAchieved: 7, jammuAchieved: 6 },
  "Training in fruit tree management /k": { q1Achieved: 0, q2Achieved: 17 },
  "Enterpreneur led Orchard Management Business": { q1Achieved: 0, q2Achieved: 4, kashmirAchieved: 2, jammuAchieved: 2 },
  "Water management": { q1Achieved: 96 },
  "Apple": { kashmirAchieved: 58.49, jammuAchieved: 45.5 },
  "Walnut": { kashmirAchieved: 7.75, jammuAchieved: 179 },
  "Mango": { kashmirAchieved: 0, jammuAchieved: 131 },
  "Litchis": { kashmirAchieved: 0, jammuAchieved: 27 },
  "Citrus": { kashmirAchieved: 0, jammuAchieved: 269 },
  "Kiwi": { kashmirAchieved: 0, jammuAchieved: 1 },
  "Guava": { kashmirAchieved: 0, jammuAchieved: 36 },
  "Dragonfruit": { kashmirAchieved: 0, jammuAchieved: 13 },
  "Rejuvenation": { q1Achieved: 0, q2Achieved: 36, kashmirAchieved: 36, jammuAchieved: 0 },

  // ── EPS ────────────────────────────────────────────────────────────────
  "Mini CA Stores(3 P; 1.5 F)": { q1Achieved: 0, q2Achieved: 0 },
  "Integrated pack-house": { q1Achieved: 0, q2Achieved: 0 },
  "Processing unit - Large": { q1Achieved: 0, q2Achieved: 0 },
  "Bankable proposal development": { q1Achieved: 0 },
  "Jammu/Kashmir branded kiosks": { q1Achieved: 0 },
  "Mini Grading Line": { q1Achieved: 1, q2Achieved: 4 },
  "Grading lines with washer": { q1Achieved: 2, q2Achieved: 14 },
  "Processing unit - Mini": { q1Achieved: 0, q2Achieved: 10 },
  "Agri-Tourism": { q1Achieved: 0, q2Achieved: 0 },
  "Mushroom Production /a": { q1Achieved: 5, q2Achieved: 20 },
  "Honey Production and Marketing /b": { q1Achieved: 5, q2Achieved: 8 },
  "MAP processing /c": {},
  "Other Enterprise": { q1Achieved: 0 },

  // ── MPS ────────────────────────────────────────────────────────────────
  "MSPs at state level /a": { q1Achieved: 1 },
  "Participation in trade fairs": { q1Achieved: 0 },
  "Buyer Seller Meet /b": { q1Achieved: 1 },
  "Quality control lab /c": { q1Achieved: 0 },
  "Marketing outlets": { q1Achieved: 0 },

  // ── ISS ────────────────────────────────────────────────────────────────
  "Outreach Events-Yearly Basis": { q1Achieved: 0, q2Achieved: 3, kashmirAchieved: 2, jammuAchieved: 1 },
  "Ideathons/Bootcamps-Physical": { q1Achieved: 0, q2Achieved: 12, kashmirAchieved: 6, jammuAchieved: 6 },
  "Seed Capital/ Challenge Fund": { q1Achieved: 0, q2Achieved: 31, kashmirAchieved: 18, jammuAchieved: 13 },

  // ── PAST ───────────────────────────────────────────────────────────────
  "Mult Stakeholder Platform (MSP)": { q1Achieved: 0, q2Achieved: 0 },
  "Pony Breed improvement feasibility study": { q1Achieved: 0 },

  // ── SVC ────────────────────────────────────────────────────────────────
  "A. Sheep/Goat units": { q1Achieved: 2, q2Achieved: 268 },
  "B. Milk Collection Units": { q1Achieved: 0, q2Achieved: 2 },
  "C. Processing of milk products": { q1Achieved: 0 },
  "D. Ice Boxes for Fish": { q1Achieved: 0 },
  "F. Environment Protection Fund for youth": { q1Achieved: 0, q2Achieved: 133 },
};

async function main() {
  const awpb = await prisma.aWPB.findFirst({ where: { financialYear: "2026-27" } });
  if (!awpb) throw new Error("FY2026-27 AWPB not found — run import-awpb-2026-27.js first");

  await prisma.aWPB.update({
    where: { id: awpb.id },
    data: { physicalAsOfDate: new Date("2026-09-30") },
  });

  const lines = await prisma.aWPBLine.findMany({ where: { awpbId: awpb.id } });
  const byName = new Map();
  for (const l of lines) {
    // A few activityName strings repeat across subcomponents (e.g. "Others", generic admin
    // lines); only apply the mapping where the name is unique within this AWPB, to avoid
    // writing the same achievement figure onto more than one unrelated line.
    byName.set(l.activityName, (byName.get(l.activityName) || []).concat(l));
  }

  let updated = 0, skippedAmbiguous = 0, notFound = 0;
  for (const [name, data] of Object.entries(MAP)) {
    const matches = byName.get(name);
    if (!matches || matches.length === 0) {
      console.log(`NOT FOUND: ${name}`);
      notFound++;
      continue;
    }
    if (matches.length > 1) {
      console.log(`AMBIGUOUS (${matches.length} lines share this name), skipping: ${name}`);
      skippedAmbiguous++;
      continue;
    }
    if (Object.keys(data).length === 0) continue; // nothing to write
    await prisma.aWPBLine.update({ where: { id: matches[0].id }, data });
    updated++;
  }

  console.log(`\nUpdated ${updated} lines, ${skippedAmbiguous} skipped (ambiguous name), ${notFound} not found.`);
  console.log(`Mapped out of ${lines.length} total lines in AWPB #${awpb.id}.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
