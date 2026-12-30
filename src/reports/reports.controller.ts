import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { ReportsService } from './reports.service';
import { REPORT_TYPES } from './reports.types';

// Figures are limited to the signed-in user's tier (see common/access-scope),
// same as the dashboard.
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('types')
  getTypes() {
    return REPORT_TYPES;
  }

  @Get(':type')
  generate(
    @Param('type') type: string,
    @Query('year') year: string,
    @Query('month') month: string | undefined,
    @Query('quarter') quarter: string | undefined,
    @Req() req: any,
  ) {
    return this.reportsService.generate(type, {
      year: Number(year),
      month: month ? Number(month) : undefined,
      quarter: quarter ? Number(quarter) : undefined,
    }, req.user);
  }
}
