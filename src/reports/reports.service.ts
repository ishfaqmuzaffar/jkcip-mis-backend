import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { BeneficiariesService } from '../beneficiaries/beneficiaries.service';
import { ComponentService } from '../component/component.service';
import { AWPBService } from '../awpb/awpb.service';
import { LogframeService } from '../logframe/logframe.service';
import {
  RequestUser, beneficiaryScope, projectScope, scopeLabel,
} from '../common/access-scope';
import { ReportQuery, ReportResult, ReportSection, ReportTable, REPORT_TYPES } from './reports.types';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

interface Range { start: Date; end: Date }

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly beneficiaries: BeneficiariesService,
    private readonly components: ComponentService,
    private readonly awpb: AWPBService,
    private readonly logframe: LogframeService,
  ) {}

  async generate(reportType: string, query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const meta = REPORT_TYPES.find((r) => r.id === reportType);
    if (!meta) throw new BadRequestException(`Unknown report type: ${reportType}`);
    if (!query.year || Number.isNaN(query.year)) throw new BadRequestException('year is required');

    switch (reportType) {
      case 'mpr': return this.monthlyProgressReport(query, user);
      case 'qpr': return this.quarterlyProgressReport(query, user);
      case 'annual': return this.annualProgressReport(query, user);
      case 'logframe': return this.logframeReport(query, user);
      case 'outreach': return this.outreachReport(query, user);
      case 'awpb_financial': return this.awpbFinancialReport(query, user);
      case 'component_progress': return this.componentProgressReport(query, user);
      default: throw new BadRequestException(`Unknown report type: ${reportType}`);
    }
  }

  // ── Period helpers ─────────────────────────────────────────────────────────

  private monthRange(year: number, month: number): Range {
    return { start: new Date(Date.UTC(year, month - 1, 1)), end: new Date(Date.UTC(year, month, 1)) };
  }

  /** Indian FY: FY "fyStartYear" runs 1 Apr fyStartYear – 31 Mar (fyStartYear+1). */
  private fyRange(fyStartYear: number): Range {
    return { start: new Date(Date.UTC(fyStartYear, 3, 1)), end: new Date(Date.UTC(fyStartYear + 1, 3, 1)) };
  }

  /** Q1 = Apr–Jun, Q2 = Jul–Sep, Q3 = Oct–Dec, Q4 = Jan–Mar (next calendar year). */
  private quarterRange(fyStartYear: number, quarter: number): Range {
    const startMonthOffsets = [3, 6, 9, 0];
    const qYear = quarter === 4 ? fyStartYear + 1 : fyStartYear;
    const startMonth = startMonthOffsets[(quarter - 1 + 4) % 4];
    return { start: new Date(Date.UTC(qYear, startMonth, 1)), end: new Date(Date.UTC(qYear, startMonth + 3, 1)) };
  }

  private fyLabel(fyStartYear: number): string {
    return `${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`;
  }

  private fmtDate(d: Date): string {
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  private pct(value: number, total: number): number {
    if (!total) return 0;
    return Number(((value / total) * 100).toFixed(1));
  }

  // ── Report 1: Monthly Progress Report ───────────────────────────────────────

  private async monthlyProgressReport(query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const month = query.month ?? new Date().getMonth() + 1;
    const range = this.monthRange(query.year, month);
    const periodLabel = `${MONTH_NAMES[month - 1]} ${query.year}`;

    const [flow, cumulative, byDistrict, byScheme] = await Promise.all([
      this.flowSummary(user, range),
      this.cumulativeAsOf(user, range.end),
      this.districtFlowBreakdown(user, range),
      this.schemeFlowBreakdown(user, range),
    ]);

    const sections: ReportSection[] = [
      this.flowKpiSection(`Application Flow — ${periodLabel}`, flow),
      this.cumulativeKpiSection(`Cumulative to Date (as of ${this.fmtDate(range.end)})`, cumulative),
      this.districtFlowTable(`District-wise Progress — ${periodLabel}`, byDistrict),
      {
        title: `Scheme-wise New Registrations — ${periodLabel}`,
        table: {
          title: `Scheme-wise New Registrations — ${periodLabel}`,
          columns: ['Scheme', 'Code', 'New Applications', 'Approved'],
          rows: byScheme.map((r) => [r.schemeTitle, r.schemeCode, r.newApplications, r.approved]),
        },
      },
    ];

    return this.wrap('mpr', periodLabel, user, sections);
  }

  // ── Report 2: Quarterly Progress Report ─────────────────────────────────────

  private async quarterlyProgressReport(query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const quarter = query.quarter ?? 1;
    const fy = this.fyRange(query.year);
    const range = this.quarterRange(query.year, quarter);
    const periodLabel = `Q${quarter} FY ${this.fyLabel(query.year)} (${this.fmtDate(range.start)} – ${this.fmtDate(new Date(range.end.getTime() - 86400000))})`;

    const [flow, fyToDate, byDistrict, disaggregation, awpbRows] = await Promise.all([
      this.flowSummary(user, range),
      this.flowSummary(user, { start: fy.start, end: range.end }),
      this.districtFlowBreakdown(user, range),
      this.disaggregationTable(user, range),
      this.awpb.findAll({ financialYear: this.fyLabel(query.year) }, user),
    ]);

    const sections: ReportSection[] = [
      this.flowKpiSection(`Quarter Flow — ${periodLabel}`, flow),
      this.flowKpiSection(`Financial-Year-to-Date (FY ${this.fyLabel(query.year)}, up to end of Q${quarter})`, fyToDate),
      this.districtFlowTable(`District-wise Progress — ${periodLabel}`, byDistrict),
      disaggregation,
      {
        title: `AWPB Budget — FY ${this.fyLabel(query.year)}`,
        table: {
          title: `AWPB Budget — FY ${this.fyLabel(query.year)}`,
          columns: ['Title', 'District/Department', 'Status', `Q${quarter} Budget (₹)`, 'Total Budget (₹)'],
          rows: (awpbRows as any[]).map((a) => [
            a.title, a.district || a.department || '—', a.status,
            [a.q1Budget, a.q2Budget, a.q3Budget, a.q4Budget][quarter - 1], a.totalBudget,
          ]),
        },
      },
    ];

    return this.wrap('qpr', periodLabel, user, sections);
  }

  // ── Report 3: Annual Progress Report ────────────────────────────────────────

  private async annualProgressReport(query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const range = this.fyRange(query.year);
    const periodLabel = `FY ${this.fyLabel(query.year)}`;

    const [flow, cumulative, byDistrict, componentRows, awpbRows] = await Promise.all([
      this.flowSummary(user, range),
      this.cumulativeAsOf(user, range.end),
      this.districtFlowBreakdown(user, range),
      this.componentBreakdown(user, range),
      this.awpb.findAll({ financialYear: this.fyLabel(query.year) }, user),
    ]);

    const sections: ReportSection[] = [
      this.flowKpiSection(`Annual Flow — ${periodLabel}`, flow),
      this.cumulativeKpiSection(`Cumulative Project-to-Date (as of ${this.fmtDate(range.end)})`, cumulative),
      this.districtFlowTable(`District-wise Annual Progress — ${periodLabel}`, byDistrict),
      {
        title: `Component-wise Progress — ${periodLabel}`,
        table: {
          title: `Component-wise Progress — ${periodLabel}`,
          columns: ['Component', 'Schemes', 'New Applications', 'Approved', 'Approval %'],
          rows: componentRows.map((c) => [c.component, c.schemes, c.newApplications, c.approved, this.pct(c.approved, c.newApplications)]),
        },
      },
      {
        title: `AWPB Summary — FY ${this.fyLabel(query.year)}`,
        table: {
          title: `AWPB Summary — FY ${this.fyLabel(query.year)}`,
          columns: ['Title', 'District/Department', 'Status', 'Total Budget (₹)'],
          rows: (awpbRows as any[]).map((a) => [a.title, a.district || a.department || '—', a.status, a.totalBudget]),
        },
      },
    ];

    return this.wrap('annual', periodLabel, user, sections);
  }

  // ── Report 4: Logframe & IFAD Core Indicators (RIMS) ────────────────────────
  // Project-wide: the logframe tracks IFAD results, not a user's local tier.

  private async logframeReport(query: ReportQuery, _user?: RequestUser): Promise<ReportResult> {
    const year = query.year;
    const periodLabel = `Reporting Year ${year}`;
    const [summary, indicators] = await Promise.all([
      this.logframe.getDashboardSummary(year),
      this.logframe.getIndicators({ year }),
    ]);

    const sections: ReportSection[] = [
      {
        title: `Indicator Achievement Summary — ${periodLabel}`,
        kpis: [
          { label: 'Total Indicators', value: summary.totalIndicators, format: 'number' },
          { label: 'Active Indicators', value: summary.activeIndicators, format: 'number' },
          { label: 'With Data This Year', value: summary.indicatorsWithData, format: 'number' },
          { label: 'Achieved (≥ target)', value: summary.achievedIndicators, format: 'number' },
          { label: 'Achievement Rate', value: summary.achievementRate, format: 'percent' },
        ],
      },
      {
        title: `By Logframe Level — ${periodLabel}`,
        table: {
          title: `By Logframe Level — ${periodLabel}`,
          columns: ['Level', 'Indicators', 'Annual Target', 'Annual Result', 'Achievement %'],
          rows: summary.byLevel.map((l: any) => [l.level, l.indicators, l.totals.annualTarget, l.totals.annualResult, l.totals.annualAchievementPercent]),
        },
      },
      {
        title: `Indicator Detail — ${periodLabel}`,
        table: {
          title: `Indicator Detail — ${periodLabel}`,
          columns: ['Code', 'Indicator', 'Unit', 'Baseline', 'Mid Target', 'End Target', `${year} Target`, `${year} Result`, 'Achievement %'],
          rows: indicators.map((i: any) => {
            const p = i.latestProgress;
            return [i.code, i.name, i.unit ?? '—', i.baseline ?? '—', i.midTarget ?? '—', i.endTarget ?? '—',
              p?.annualTarget ?? '—', p?.annualResult ?? '—', i.progressPercent];
          }),
        },
      },
    ];

    return this.wrap('logframe', periodLabel, _user, sections);
  }

  // ── Report 5: Outreach, Gender & Targeting ──────────────────────────────────
  // A demographic-reach snapshot, not a period flow — there is no official
  // month/quarter target list (OR-1 targets) loaded in the MIS to compare against.

  private async outreachReport(_query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const periodLabel = 'Cumulative to Date';
    const { totals: T, byDistrict, byCategory } = await this.beneficiaries.getStats(user);

    const sections: ReportSection[] = [
      {
        title: 'Outreach Summary',
        kpis: [
          { label: 'Total Applications', value: T.total, format: 'number' },
          { label: 'Approved', value: T.approved, format: 'number' },
          { label: 'Women', value: this.pct(T.women, T.total), format: 'percent' },
          { label: 'Youth', value: this.pct(T.youth, T.total), format: 'percent' },
          { label: 'BPL / Priority Household', value: this.pct(T.bpl, T.total), format: 'percent' },
          { label: 'ST (Indigenous proxy)', value: this.pct(T.st, T.total), format: 'percent' },
        ],
      },
      {
        title: 'District-wise Outreach',
        table: {
          title: 'District-wise Outreach',
          columns: ['District', 'Total', 'Approved', 'Women', 'Youth', 'BPL', 'SC', 'ST', 'OBC', 'Approval %'],
          rows: byDistrict.map((d: any) => [d.district, d.total, d.approved, d.women, d.youth, d.bpl, d.sc, d.st, d.obc, this.pct(d.approved, d.total)]),
        },
      },
      {
        title: 'Category-wise Targeting',
        table: {
          title: 'Category-wise Targeting',
          columns: ['Category', 'Total', 'Approved', 'Pending', 'Reverted', 'Rejected', 'Approval %'],
          rows: byCategory.map((c: any) => [c.category, c.total, c.approved, c.pending, c.reverted, c.rejected, this.pct(c.approved, c.total)]),
        },
      },
    ];

    return this.wrap('outreach', periodLabel, user, sections);
  }

  // ── Report 6: AWPB & Financial Progress ─────────────────────────────────────

  private async awpbFinancialReport(query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const fyLabel = this.fyLabel(query.year);
    const periodLabel = `FY ${fyLabel}`;

    const [awpbRows, schemeAgg, projectAgg] = await Promise.all([
      this.awpb.findAll({ financialYear: fyLabel }, user),
      this.prisma.scheme.aggregate({ _sum: { budget: true, utilizedBudget: true } }),
      this.prisma.project.aggregate({ where: projectScope(user), _sum: { budget: true, utilizedBudget: true } }),
    ]);

    const rows = awpbRows as any[];
    const approvedBudget = rows.filter((a) => a.status === 'DAP_APPROVED').reduce((s, a) => s + a.totalBudget, 0);
    const pendingCount = rows.filter((a) => !['DAP_APPROVED', 'REJECTED'].includes(a.status)).length;

    const schemeBudget = schemeAgg._sum.budget ?? 0;
    const schemeUtilized = schemeAgg._sum.utilizedBudget ?? 0;
    const projectBudget = projectAgg._sum.budget ?? 0;
    const projectUtilized = projectAgg._sum.utilizedBudget ?? 0;

    const districtRows = await this.prisma.project.groupBy({
      by: ['district'], where: projectScope(user),
      _sum: { budget: true, utilizedBudget: true, targetCount: true, achievedCount: true },
    });

    const sections: ReportSection[] = [
      {
        title: `AWPB & Financial Summary — ${periodLabel}`,
        kpis: [
          { label: 'Total AWPBs', value: rows.length, format: 'number' },
          { label: 'Pending Approval', value: pendingCount, format: 'number' },
          { label: 'DAP-Approved Budget (₹)', value: approvedBudget, format: 'currency' },
          { label: 'Scheme Budget Utilization', value: this.pct(schemeUtilized, schemeBudget), format: 'percent' },
          { label: 'Project Budget Utilization', value: this.pct(projectUtilized, projectBudget), format: 'percent' },
        ],
      },
      {
        title: `AWPB List — ${periodLabel}`,
        table: {
          title: `AWPB List — ${periodLabel}`,
          columns: ['Title', 'District/Department', 'Status', 'Q1 (₹)', 'Q2 (₹)', 'Q3 (₹)', 'Q4 (₹)', 'Total (₹)'],
          rows: rows.map((a) => [a.title, a.district || a.department || '—', a.status, a.q1Budget, a.q2Budget, a.q3Budget, a.q4Budget, a.totalBudget]),
        },
      },
      {
        title: 'Project Budget Utilization by District',
        table: {
          title: 'Project Budget Utilization by District',
          columns: ['District', 'Budget (₹)', 'Utilized (₹)', 'Utilization %', 'Target', 'Achieved', 'Achievement %'],
          rows: districtRows.map((d) => [
            d.district || 'Unknown', d._sum.budget ?? 0, d._sum.utilizedBudget ?? 0,
            this.pct(d._sum.utilizedBudget ?? 0, d._sum.budget ?? 0),
            d._sum.targetCount ?? 0, d._sum.achievedCount ?? 0,
            this.pct(d._sum.achievedCount ?? 0, d._sum.targetCount ?? 0),
          ]),
        },
      },
    ];

    return this.wrap('awpb_financial', periodLabel, user, sections);
  }

  // ── Report 7: Component & Scheme Progress ───────────────────────────────────

  private async componentProgressReport(_query: ReportQuery, user?: RequestUser): Promise<ReportResult> {
    const periodLabel = 'Cumulative to Date';
    const [components, schemeTotals] = await Promise.all([
      this.components.findAll(),
      this.prisma.beneficiary.groupBy({
        by: ['schemeId'], where: beneficiaryScope(user),
        _count: { _all: true },
        _sum: { sanctionedAmount: true },
      }),
    ]);
    const approvedTotals = await this.prisma.beneficiary.groupBy({
      by: ['schemeId'], where: { AND: [beneficiaryScope(user), { applicationStatus: 'APPROVED' }] },
      _count: { _all: true },
    });
    const totalBySchemeId = new Map(schemeTotals.map((r) => [r.schemeId, r._count._all]));
    const sanctionedBySchemeId = new Map(schemeTotals.map((r) => [r.schemeId, r._sum.sanctionedAmount ?? 0]));
    const approvedBySchemeId = new Map(approvedTotals.map((r) => [r.schemeId, r._count._all]));

    const rows: (string | number)[][] = [];
    let totalApplications = 0;
    let totalApproved = 0;
    for (const comp of components as any[]) {
      for (const sub of comp.subComponents ?? []) {
        for (const scheme of sub.schemes ?? []) {
          const total = totalBySchemeId.get(scheme.id) ?? 0;
          const approved = approvedBySchemeId.get(scheme.id) ?? 0;
          const sanctioned = sanctionedBySchemeId.get(scheme.id) ?? 0;
          totalApplications += total;
          totalApproved += approved;
          rows.push([comp.name, sub.name, scheme.title, scheme.code, scheme.status, total, approved, this.pct(approved, total), sanctioned]);
        }
      }
    }

    const sections: ReportSection[] = [
      {
        title: 'Component & Scheme Progress Summary',
        kpis: [
          { label: 'Components', value: components.length, format: 'number' },
          { label: 'Sub-components', value: (components as any[]).reduce((s, c) => s + (c.subComponents?.length ?? 0), 0), format: 'number' },
          { label: 'Schemes', value: rows.length, format: 'number' },
          { label: 'Total Applications', value: totalApplications, format: 'number' },
          { label: 'Overall Approval Rate', value: this.pct(totalApproved, totalApplications), format: 'percent' },
        ],
      },
      {
        title: 'Component → Sub-component → Scheme',
        table: {
          title: 'Component → Sub-component → Scheme',
          columns: ['Component', 'Sub-component', 'Scheme', 'Code', 'Status', 'Total Applications', 'Approved', 'Approval %', 'Sanctioned (₹)'],
          rows,
        },
      },
    ];

    return this.wrap('component_progress', periodLabel, user, sections);
  }

  // ── Shared data builders ────────────────────────────────────────────────────

  private async flowSummary(user: RequestUser | undefined, range: Range) {
    const scope = beneficiaryScope(user);
    const [newApplications, approved, rejected, subsidy] = await Promise.all([
      this.prisma.beneficiary.count({ where: { AND: [scope, { createdAt: { gte: range.start, lt: range.end } }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, { approvedAt: { gte: range.start, lt: range.end } }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, { rejectedAt: { gte: range.start, lt: range.end } }] } }),
      this.prisma.beneficiary.aggregate({
        where: { AND: [scope, { subsidyReleasedAt: { gte: range.start, lt: range.end } }] },
        _count: { _all: true },
        _sum: { sanctionedAmount: true },
      }),
    ]);
    return {
      newApplications, approved, rejected,
      subsidyReleasedCount: subsidy._count._all,
      subsidyReleasedAmount: subsidy._sum.sanctionedAmount ?? 0,
    };
  }

  private async cumulativeAsOf(user: RequestUser | undefined, asOf: Date) {
    const scope = beneficiaryScope(user);
    const [total, approved, subsidy] = await Promise.all([
      this.prisma.beneficiary.count({ where: { AND: [scope, { createdAt: { lt: asOf } }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, { approvedAt: { lt: asOf } }] } }),
      this.prisma.beneficiary.aggregate({
        where: { AND: [scope, { subsidyReleasedAt: { lt: asOf } }] },
        _sum: { sanctionedAmount: true },
      }),
    ]);
    return { total, approved, subsidyAmount: subsidy._sum.sanctionedAmount ?? 0 };
  }

  private async districtFlowBreakdown(user: RequestUser | undefined, range: Range) {
    const scope = beneficiaryScope(user);
    const inRange = (field: string) => ({ [field]: { gte: range.start, lt: range.end } });
    const [created, approved, rejected, subsidy] = await Promise.all([
      this.prisma.beneficiary.groupBy({ by: ['district'], where: { AND: [scope, inRange('createdAt')] }, _count: { _all: true } }),
      this.prisma.beneficiary.groupBy({ by: ['district'], where: { AND: [scope, inRange('approvedAt')] }, _count: { _all: true } }),
      this.prisma.beneficiary.groupBy({ by: ['district'], where: { AND: [scope, inRange('rejectedAt')] }, _count: { _all: true } }),
      this.prisma.beneficiary.groupBy({ by: ['district'], where: { AND: [scope, inRange('subsidyReleasedAt')] }, _count: { _all: true }, _sum: { sanctionedAmount: true } }),
    ]);
    const map = new Map<string, any>();
    const bucket = (d: string | null) => {
      const key = d || 'Unknown';
      if (!map.has(key)) map.set(key, { district: key, newApplications: 0, approved: 0, rejected: 0, subsidyReleased: 0, subsidyAmount: 0 });
      return map.get(key);
    };
    created.forEach((r) => { bucket(r.district).newApplications = r._count._all; });
    approved.forEach((r) => { bucket(r.district).approved = r._count._all; });
    rejected.forEach((r) => { bucket(r.district).rejected = r._count._all; });
    subsidy.forEach((r) => { const b = bucket(r.district); b.subsidyReleased = r._count._all; b.subsidyAmount = r._sum.sanctionedAmount ?? 0; });
    return Array.from(map.values()).sort((a, b) => b.newApplications - a.newApplications || a.district.localeCompare(b.district));
  }

  private async schemeFlowBreakdown(user: RequestUser | undefined, range: Range) {
    const scope = beneficiaryScope(user);
    const [created, approved] = await Promise.all([
      this.prisma.beneficiary.groupBy({ by: ['schemeId'], where: { AND: [scope, { createdAt: { gte: range.start, lt: range.end } }] }, _count: { _all: true } }),
      this.prisma.beneficiary.groupBy({ by: ['schemeId'], where: { AND: [scope, { approvedAt: { gte: range.start, lt: range.end } }] }, _count: { _all: true } }),
    ]);
    const schemeIds = Array.from(new Set([...created, ...approved].map((r) => r.schemeId).filter((id): id is number => id != null)));
    const schemes = schemeIds.length
      ? await this.prisma.scheme.findMany({ where: { id: { in: schemeIds } }, select: { id: true, title: true, code: true } })
      : [];
    const schemeById = new Map(schemes.map((s) => [s.id, s]));
    const approvedById = new Map(approved.map((r) => [r.schemeId, r._count._all]));
    return created
      .filter((r) => r.schemeId != null)
      .map((r) => {
        const scheme = schemeById.get(r.schemeId as number);
        return {
          schemeTitle: scheme?.title ?? 'Unassigned', schemeCode: scheme?.code ?? '—',
          newApplications: r._count._all, approved: approvedById.get(r.schemeId) ?? 0,
        };
      })
      .sort((a, b) => b.newApplications - a.newApplications);
  }

  private async disaggregationTable(user: RequestUser | undefined, range: Range): Promise<ReportSection> {
    const scope = beneficiaryScope(user);
    const inRange = { createdAt: { gte: range.start, lt: range.end } };
    const [women, youth, bpl, sc, st, obc, general, total] = await Promise.all([
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { isWoman: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { isYouth: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { isBpl: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { category: 'SC' }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { category: 'ST' }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { category: 'OBC' }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange, { category: 'GENERAL' }] } }),
      this.prisma.beneficiary.count({ where: { AND: [scope, inRange] } }),
    ]);
    return {
      title: 'Gender & Category Disaggregation (new applications this quarter)',
      table: {
        title: 'Gender & Category Disaggregation',
        columns: ['Category', 'Count', '% of New Applications'],
        rows: [
          ['Women', women, this.pct(women, total)],
          ['Youth', youth, this.pct(youth, total)],
          ['BPL / Priority Household', bpl, this.pct(bpl, total)],
          ['SC', sc, this.pct(sc, total)],
          ['ST', st, this.pct(st, total)],
          ['OBC', obc, this.pct(obc, total)],
          ['General', general, this.pct(general, total)],
        ],
      },
    };
  }

  private async componentBreakdown(user: RequestUser | undefined, range: Range) {
    const components = await this.components.findAll();
    const scope = beneficiaryScope(user);
    const created = await this.prisma.beneficiary.groupBy({
      by: ['schemeId'], where: { AND: [scope, { createdAt: { gte: range.start, lt: range.end } }] }, _count: { _all: true },
    });
    const approved = await this.prisma.beneficiary.groupBy({
      by: ['schemeId'], where: { AND: [scope, { approvedAt: { gte: range.start, lt: range.end } }] }, _count: { _all: true },
    });
    const newBySchemeId = new Map(created.map((r) => [r.schemeId, r._count._all]));
    const approvedBySchemeId = new Map(approved.map((r) => [r.schemeId, r._count._all]));

    return (components as any[]).map((comp) => {
      let schemes = 0, newApplications = 0, approvedCount = 0;
      for (const sub of comp.subComponents ?? []) {
        for (const scheme of sub.schemes ?? []) {
          schemes += 1;
          newApplications += newBySchemeId.get(scheme.id) ?? 0;
          approvedCount += approvedBySchemeId.get(scheme.id) ?? 0;
        }
      }
      return { component: comp.name, schemes, newApplications, approved: approvedCount };
    });
  }

  // ── Section builders ─────────────────────────────────────────────────────────

  private flowKpiSection(title: string, flow: { newApplications: number; approved: number; rejected: number; subsidyReleasedCount: number; subsidyReleasedAmount: number }): ReportSection {
    return {
      title,
      kpis: [
        { label: 'New Applications', value: flow.newApplications, format: 'number' },
        { label: 'Approved', value: flow.approved, format: 'number' },
        { label: 'Rejected', value: flow.rejected, format: 'number' },
        { label: 'Subsidy Released', value: flow.subsidyReleasedCount, format: 'number' },
        { label: 'Subsidy Released (₹)', value: flow.subsidyReleasedAmount, format: 'currency' },
      ],
    };
  }

  private cumulativeKpiSection(title: string, cumulative: { total: number; approved: number; subsidyAmount: number }): ReportSection {
    return {
      title,
      kpis: [
        { label: 'Cumulative Applications', value: cumulative.total, format: 'number' },
        { label: 'Cumulative Approved', value: cumulative.approved, format: 'number' },
        { label: 'Cumulative Subsidy Released (₹)', value: cumulative.subsidyAmount, format: 'currency' },
      ],
    };
  }

  private districtFlowTable(title: string, rows: any[]): ReportSection {
    const table: ReportTable = {
      title,
      columns: ['District', 'New Applications', 'Approved', 'Rejected', 'Subsidy Released', 'Subsidy Amount (₹)'],
      rows: rows.map((r) => [r.district, r.newApplications, r.approved, r.rejected, r.subsidyReleased, r.subsidyAmount]),
    };
    return { title, table };
  }

  private wrap(reportType: string, periodLabel: string, user: RequestUser | undefined, sections: ReportSection[]): ReportResult {
    const meta = REPORT_TYPES.find((r) => r.id === reportType)!;
    return {
      reportType,
      title: meta.title,
      periodLabel,
      scopeLabel: scopeLabel(user),
      generatedAt: new Date().toISOString(),
      sections,
    };
  }
}
