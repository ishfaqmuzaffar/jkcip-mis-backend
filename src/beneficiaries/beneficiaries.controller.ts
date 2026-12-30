import {
  Body, Controller, Get, Param, ParseIntPipe,
  Patch, Post, Query, Req,
} from '@nestjs/common';
import { Roles } from '../common/roles.decorator';
import { UserRole } from '@prisma/client';
import { BeneficiariesService } from './beneficiaries.service';

// Every endpoint passes the signed-in user, so results and changes stay within
// the user's tier (PMU: all; PIU: its agency; district/field: its district).
@Controller('beneficiaries')
export class BeneficiariesController {
  constructor(private readonly svc: BeneficiariesService) {}

  @Get()
  findAll(
    @Req() req: any,
    @Query('district') district?: string,
    @Query('block') block?: string,
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('applicationStatus') applicationStatus?: string,
    @Query('schemeId') schemeId?: string,
    @Query('componentId') componentId?: string,
    @Query('subComponentId') subComponentId?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.svc.findAll({
      district, block, status, category, applicationStatus,
      schemeId: schemeId ? Number(schemeId) : undefined,
      componentId: componentId ? Number(componentId) : undefined,
      subComponentId: subComponentId ? Number(subComponentId) : undefined,
      search: search?.trim() || undefined,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    }, req.user);
  }

  @Get('stats')
  getStats(@Req() req: any) {
    return this.svc.getStats(req.user);
  }

  @Get('export')
  exportRegister(@Req() req: any) {
    return this.svc.exportRegister(req.user);
  }

  @Get('summary')
  getSummary(@Req() req: any) {
    return this.svc.getSummary(req.user);
  }

  // Duplicate check endpoint (call before save)
  @Post('check-duplicate')
  checkDuplicate(@Body() body: any) {
    return this.svc.checkDuplicates(body);
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.DEPARTMENT_OFFICER, UserRole.DATA_ENTRY)
  create(@Body() dto: any, @Req() req: any) {
    return this.svc.create(dto, req.user);
  }

  @Patch(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.DEPARTMENT_OFFICER)
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @Req() req: any) {
    return this.svc.update(id, dto, req.user);
  }

  @Patch(':id/status')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.DEPARTMENT_OFFICER)
  updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @Req() req: any,
  ) {
    return this.svc.updateStatus(id, status, req.user);
  }

  // Bulk import — accepts array of parsed CSV rows
  @Post('bulk-import')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.DEPARTMENT_OFFICER)
  bulkImport(@Body() body: { rows: any[] }, @Req() req: any) {
    return this.svc.bulkImport(body.rows, req.user);
  }
}
