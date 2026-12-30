import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { SchemesModule } from './schemes/schemes.module';
import { ProjectsModule } from './projects/projects.module';
import { BeneficiariesModule } from './beneficiaries/beneficiaries.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { RolesGuard } from './common/roles.guard';
import { LogframeModule } from './logframe/logframe.module';
import { ComponentModule } from './component/component.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { AWPBModule } from './awpb/awpb.module';
import { SurveyModule } from './survey/survey.module';
import { MprModule } from './mpr/mpr.module';
import { PortalSyncModule } from './portal-sync/portal-sync.module';
import { GisModule } from './gis/gis.module';
import { ReportsModule } from './reports/reports.module';
import { SecapModule } from './secap/secap.module';
import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AuditModule,
    AuthModule,
    UsersModule,
    DashboardModule,
    SchemesModule,
    ProjectsModule,
    BeneficiariesModule,
    ApprovalsModule,
    LogframeModule,
    ComponentModule,
    AWPBModule,
    SurveyModule,
    MprModule,
    PortalSyncModule,
    GisModule,
    ReportsModule,
    SecapModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
