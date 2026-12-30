import { Controller, Get, Req } from '@nestjs/common';
import { DashboardService } from './dashboard.service';

// Figures are limited to the signed-in user's tier (PMU / PIU / district).
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('stats')
  getStats(@Req() req: any) {
    return this.dashboardService.getStats(req.user);
  }

  @Get('overview')
  getOverview(@Req() req: any) {
    return this.dashboardService.getOverview(req.user);
  }

  @Get('recent-activity')
  getRecentActivity(@Req() req: any) {
    return this.dashboardService.getRecentActivity(req.user);
  }

  @Get('district-performance')
  getDistrictPerformance(@Req() req: any) {
    return this.dashboardService.getDistrictPerformance(req.user);
  }

  @Get('quota-summary')
  getQuotaSummary(@Req() req: any) {
    return this.dashboardService.getQuotaSummary(req.user);
  }

  @Get('role')
  getRoleWidgets(@Req() req: any) {
    return this.dashboardService.getRoleWidgets(req.user);
  }
}
