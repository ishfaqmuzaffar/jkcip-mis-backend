import { Injectable } from '@nestjs/common';
import {
  AccessLevel,
  ApprovalStatus,
  BeneficiaryStatus,
  PriorityLevel,
  ProjectStatus,
  SchemeStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { RequestUser, approvalScope, beneficiaryScope, projectScope, scopeLabel } from '../common/access-scope';
import { GisService } from '../gis/gis.service';
import { AWPBService } from '../awpb/awpb.service';

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gis: GisService,
    private readonly awpb: AWPBService,
  ) {}

  // Every figure is limited to the signed-in user's tier (see common/access-scope).
  async getStats(user?: RequestUser) {
    const b = beneficiaryScope(user);
    const p = projectScope(user);
    const a = approvalScope(user);
    const [
      totalUsers,
      activeUsers,
      inactiveUsers,
      totalSchemes,
      activeSchemes,
      totalProjects,
      ongoingProjects,
      completedProjects,
      totalBeneficiaries,
      supportedBeneficiaries,
      pendingApprovals,
      approvedApprovals,
      rejectedApprovals,
      criticalApprovals,
      schemeFinancials,
      projectFinancials,
      beneficiaryFinancials,
      approvedApplications,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { status: 'ACTIVE' } }),
      this.prisma.user.count({ where: { status: 'INACTIVE' } }),
      this.prisma.scheme.count(),
      this.prisma.scheme.count({ where: { status: SchemeStatus.ACTIVE } }),
      this.prisma.project.count({ where: p }),
      this.prisma.project.count({ where: { AND: [p, { status: ProjectStatus.ONGOING }] } }),
      this.prisma.project.count({ where: { AND: [p, { status: ProjectStatus.COMPLETED }] } }),
      this.prisma.beneficiary.count({ where: b }),
      this.prisma.beneficiary.count({ where: { AND: [b, { status: BeneficiaryStatus.SUPPORTED }] } }),
      this.prisma.approval.count({ where: { AND: [a, { status: ApprovalStatus.PENDING }] } }),
      this.prisma.approval.count({ where: { AND: [a, { status: ApprovalStatus.APPROVED }] } }),
      this.prisma.approval.count({ where: { AND: [a, { status: ApprovalStatus.REJECTED }] } }),
      this.prisma.approval.count({ where: { AND: [a, { priority: PriorityLevel.CRITICAL }] } }),
      this.prisma.scheme.aggregate({
        _sum: { budget: true, utilizedBudget: true, targetBeneficiaries: true, achievedBeneficiaries: true },
      }),
      this.prisma.project.aggregate({
        where: p,
        _sum: { budget: true, utilizedBudget: true, targetCount: true, achievedCount: true, beneficiaryCount: true },
      }),
      this.prisma.beneficiary.aggregate({ where: b, _sum: { sanctionedAmount: true } }),
      this.prisma.beneficiary.count({ where: { AND: [b, { applicationStatus: 'APPROVED' }] } }),
    ]);

    return {
      totalUsers,
      activeUsers,
      inactiveUsers,
      totalSchemes,
      activeSchemes,
      totalProjects,
      ongoingProjects,
      completedProjects,
      totalBeneficiaries,
      supportedBeneficiaries,
      pendingApprovals,
      approvedApprovals,
      rejectedApprovals,
      criticalApprovals,
      finances: {
        schemeBudget: schemeFinancials._sum.budget ?? 0,
        schemeUtilizedBudget: schemeFinancials._sum.utilizedBudget ?? 0,
        projectBudget: projectFinancials._sum.budget ?? 0,
        projectUtilizedBudget: projectFinancials._sum.utilizedBudget ?? 0,
        totalSanctionedAmount: beneficiaryFinancials._sum.sanctionedAmount ?? 0,
      },
      targets: {
        schemeTargetBeneficiaries: schemeFinancials._sum.targetBeneficiaries ?? 0,
        // Approved applications within the user's scope (scheme totals are project-wide).
        schemeAchievedBeneficiaries: approvedApplications,
        projectTargetCount: projectFinancials._sum.targetCount ?? 0,
        projectAchievedCount: projectFinancials._sum.achievedCount ?? 0,
        projectBeneficiaryCount: projectFinancials._sum.beneficiaryCount ?? 0,
      },
    };
  }

  async getOverview(user?: RequestUser) {
    const b = beneficiaryScope(user);
    const p = projectScope(user);
    const a = approvalScope(user);
    const count = (rows: any[], key: string, field: string) =>
      rows.map((r) => ({ [key]: r[key], count: r._count[field] }));
    const [schemes, projects, approvals, beneficiaries, priorities] = await Promise.all([
      this.prisma.scheme.groupBy({ by: ['status'], _count: { status: true } }),
      this.prisma.project.groupBy({ by: ['status'], where: p, _count: { status: true } }),
      this.prisma.approval.groupBy({ by: ['status'], where: a, _count: { status: true } }),
      this.prisma.beneficiary.groupBy({ by: ['status'], where: b, _count: { status: true } }),
      this.prisma.project.groupBy({ by: ['priority'], where: p, _count: { priority: true } }),
    ]);
    return {
      schemesByStatus: count(schemes, 'status', 'status'),
      projectsByStatus: count(projects, 'status', 'status'),
      approvalsByStatus: count(approvals, 'status', 'status'),
      beneficiariesByStatus: count(beneficiaries, 'status', 'status'),
      projectPriorityMix: count(priorities, 'priority', 'priority'),
    };
  }

  async getRecentActivity(user?: RequestUser) {
    const [schemes, projects, beneficiaries, approvals] = await Promise.all([
      this.prisma.scheme.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: { id: true, title: true, code: true, status: true, department: true, createdAt: true },
      }),
      this.prisma.project.findMany({
        where: projectScope(user),
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: { id: true, name: true, code: true, status: true, department: true, district: true, createdAt: true },
      }),
      this.prisma.beneficiary.findMany({
        where: beneficiaryScope(user),
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, fullName: true, referenceNumber: true, status: true, district: true,
          isYouth: true, isWoman: true, isBpl: true, createdAt: true,
        },
      }),
      this.prisma.approval.findMany({
        where: approvalScope(user),
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: { id: true, title: true, referenceNo: true, status: true, department: true, createdAt: true },
      }),
    ]);
    return { schemes, projects, beneficiaries, approvals };
  }

  // Aggregated in the database: loading every beneficiary row to count them
  // took the whole register (80,000+ rows) into memory on each call.
  async getDistrictPerformance(user?: RequestUser) {
    const [projectRows, beneficiaryRows] = await Promise.all([
      this.prisma.project.findMany({
        where: projectScope(user),
        select: {
          district: true, budget: true, utilizedBudget: true, targetCount: true,
          achievedCount: true, beneficiaryCount: true, status: true,
        },
      }),
      this.prisma.beneficiary.groupBy({
        by: ['district', 'isYouth', 'isWoman', 'isBpl', 'isGeneral'],
        where: beneficiaryScope(user),
        _count: { _all: true },
        _sum: { sanctionedAmount: true },
      }),
    ]);

    const districtMap = new Map<string, any>();
    const bucketFor = (district: string | null) => {
      const key = district || 'Unknown';
      if (!districtMap.has(key)) districtMap.set(key, this.createDistrictBucket(key));
      return districtMap.get(key);
    };

    for (const row of projectRows) {
      const bucket = bucketFor(row.district);
      bucket.totalProjects += 1;
      bucket.totalBudget += row.budget;
      bucket.utilizedBudget += row.utilizedBudget;
      bucket.targetCount += row.targetCount;
      bucket.achievedCount += row.achievedCount;
      bucket.projectBeneficiaries += row.beneficiaryCount;
      if (row.status === ProjectStatus.ONGOING) bucket.ongoingProjects += 1;
      if (row.status === ProjectStatus.COMPLETED) bucket.completedProjects += 1;
    }

    for (const row of beneficiaryRows) {
      const bucket = bucketFor(row.district);
      const n = row._count._all;
      bucket.totalBeneficiaries += n;
      bucket.sanctionedAmount += row._sum.sanctionedAmount ?? 0;
      if (row.isYouth) bucket.youth += n;
      if (row.isWoman) bucket.women += n;
      if (row.isBpl) bucket.bpl += n;
      if (row.isGeneral) bucket.general += n;
    }

    return Array.from(districtMap.values())
      .map((item) => ({
        ...item,
        utilizationPercent: this.toPercent(item.utilizedBudget, item.totalBudget),
        achievementPercent: this.toPercent(item.achievedCount, item.targetCount),
      }))
      .sort((a, b) => b.totalBeneficiaries - a.totalBeneficiaries || a.district.localeCompare(b.district));
  }

  async getQuotaSummary(user?: RequestUser) {
    const b = beneficiaryScope(user);
    const [total, youth, women, bpl, general] = await Promise.all([
      this.prisma.beneficiary.count({ where: b }),
      this.prisma.beneficiary.count({ where: { AND: [b, { isYouth: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [b, { isWoman: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [b, { isBpl: true }] } }),
      this.prisma.beneficiary.count({ where: { AND: [b, { isGeneral: true }] } }),
    ]);

    return {
      totalBeneficiaries: total,
      youth: { count: youth, percent: this.toPercent(youth, total) },
      women: { count: women, percent: this.toPercent(women, total) },
      bpl: { count: bpl, percent: this.toPercent(bpl, total) },
      general: { count: general, percent: this.toPercent(general, total) },
    };
  }

  // ── Role/tier-specific widgets ────────────────────────────────────────────
  // Everyone gets AWPB status and their pending-approvals queue (both already
  // scoped). FIELD users additionally see their own recent entries and data-quality
  // gaps instead of the project-wide duplicate/GPS summary, which is PIU/DISTRICT/PMU-level
  // oversight they can't act on.
  async getRoleWidgets(user?: RequestUser) {
    const tier = user?.accessLevel ?? AccessLevel.PMU;

    const [awpb, pendingApprovals] = await Promise.all([
      this.awpb.getSummary(user),
      this.prisma.approval.findMany({
        where: { AND: [approvalScope(user), { status: ApprovalStatus.PENDING }] },
        orderBy: [{ priority: 'desc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
        take: 5,
        select: {
          id: true, title: true, referenceNo: true, department: true,
          priority: true, dueDate: true, createdAt: true,
        },
      }),
    ]);

    const [dataQuality, duplicates] = tier === AccessLevel.FIELD
      ? [null, null]
      : await Promise.all([this.gis.gpsQuality(user!, {}), this.gis.duplicateSummary(user!, {})]);

    let myEntries: {
      last7Days: number; last30Days: number; missingGps: number; missingPhone: number;
      recent: { id: number; fullName: string; uhid: string | null; referenceNumber: string; applicationStatus: string; createdAt: Date; district: string | null; village: string | null }[];
    } | null = null;

    if (user && tier === AccessLevel.FIELD) {
      const mine = { createdById: user.userId };
      const since = (days: number) => new Date(Date.now() - days * 86400000);
      const [last7Days, last30Days, missingGps, missingPhone, recent] = await Promise.all([
        this.prisma.beneficiary.count({ where: { AND: [mine, { createdAt: { gte: since(7) } }] } }),
        this.prisma.beneficiary.count({ where: { AND: [mine, { createdAt: { gte: since(30) } }] } }),
        this.prisma.beneficiary.count({ where: { AND: [mine, { OR: [{ latitude: null }, { longitude: null }] }] } }),
        this.prisma.beneficiary.count({ where: { AND: [mine, { phone: null }] } }),
        this.prisma.beneficiary.findMany({
          where: mine,
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true, fullName: true, uhid: true, referenceNumber: true,
            applicationStatus: true, createdAt: true, district: true, village: true,
          },
        }),
      ]);
      myEntries = { last7Days, last30Days, missingGps, missingPhone, recent };
    }

    return {
      accessLevel: tier,
      scopeLabel: scopeLabel(user),
      awpb,
      pendingApprovals,
      dataQuality,
      duplicates,
      myEntries,
    };
  }

  private createDistrictBucket(district: string) {
    return {
      district,
      totalProjects: 0,
      ongoingProjects: 0,
      completedProjects: 0,
      totalBudget: 0,
      utilizedBudget: 0,
      targetCount: 0,
      achievedCount: 0,
      projectBeneficiaries: 0,
      totalBeneficiaries: 0,
      youth: 0,
      women: 0,
      bpl: 0,
      general: 0,
      sanctionedAmount: 0,
    };
  }

  private toPercent(value: number, total: number) {
    if (!total) {
      return 0;
    }
    return Number(((value / total) * 100).toFixed(2));
  }
}
