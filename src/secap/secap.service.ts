import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { RequestUser, secapScope, projectScope } from '../common/access-scope';
import { UpsertSecapDto } from './dto/upsert-secap.dto';

const PROJECT_SELECT = {
  select: { id: true, name: true, code: true, district: true, block: true, village: true, department: true },
} as const;

@Injectable()
export class SecapService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(user?: RequestUser) {
    return this.prisma.secapScreening.findMany({
      where: secapScope(user),
      orderBy: { updatedAt: 'desc' },
      include: { project: PROJECT_SELECT, screenedBy: { select: { id: true, fullName: true } } },
    });
  }

  async summary(user?: RequestUser) {
    const screenings = await this.prisma.secapScreening.findMany({
      where: secapScope(user),
      select: { riskCategory: true, status: true, esmpRequired: true, fpicRequired: true },
    });
    const screenedProjectCount = screenings.length;
    const totalProjectCount = await this.prisma.project.count({ where: projectScope(user) });
    const byRisk: Record<string, number> = { LOW: 0, MODERATE: 0, SUBSTANTIAL: 0, HIGH: 0 };
    const byStatus: Record<string, number> = { SCREENED: 0, MITIGATION_IN_PROGRESS: 0, MONITORING: 0, CLOSED: 0 };
    let esmpRequired = 0, fpicRequired = 0;
    for (const s of screenings) {
      byRisk[s.riskCategory] = (byRisk[s.riskCategory] ?? 0) + 1;
      byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
      if (s.esmpRequired) esmpRequired++;
      if (s.fpicRequired) fpicRequired++;
    }
    return {
      totalProjectCount,
      screenedProjectCount,
      unscreenedProjectCount: Math.max(totalProjectCount - screenedProjectCount, 0),
      byRisk,
      byStatus,
      esmpRequired,
      fpicRequired,
    };
  }

  private async assertProjectInScope(projectId: number, user?: RequestUser) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, ...projectScope(user) } });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  async findByProject(projectId: number, user?: RequestUser) {
    await this.assertProjectInScope(projectId, user);
    return this.prisma.secapScreening.findUnique({
      where: { projectId },
      include: { project: PROJECT_SELECT, screenedBy: { select: { id: true, fullName: true } } },
    });
  }

  async upsert(projectId: number, dto: UpsertSecapDto, screenedById: number, user?: RequestUser) {
    await this.assertProjectInScope(projectId, user);
    const data = {
      riskCategory: dto.riskCategory,
      climateRiskCategory: dto.climateRiskCategory,
      status: dto.status,
      environmentalRisks: dto.environmentalRisks,
      socialRisks: dto.socialRisks,
      mitigationMeasures: dto.mitigationMeasures,
      esmpRequired: dto.esmpRequired,
      fpicRequired: dto.fpicRequired,
      monitoringRemarks: dto.monitoringRemarks,
      screeningDate: dto.screeningDate ? new Date(dto.screeningDate) : undefined,
      lastMonitoredAt: dto.lastMonitoredAt ? new Date(dto.lastMonitoredAt) : undefined,
      screenedById,
    };
    return this.prisma.secapScreening.upsert({
      where: { projectId },
      create: { projectId, ...data },
      update: data,
      include: { project: PROJECT_SELECT, screenedBy: { select: { id: true, fullName: true } } },
    });
  }
}
