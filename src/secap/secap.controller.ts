import { Body, Controller, Get, Param, ParseIntPipe, Put, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { SecapService } from './secap.service';
import { UpsertSecapDto } from './dto/upsert-secap.dto';
import { Roles } from '../common/roles.decorator';

@Controller('secap')
export class SecapController {
  constructor(private readonly secapService: SecapService) {}

  @Get()
  findAll(@Req() req: any) {
    return this.secapService.findAll(req.user);
  }

  @Get('summary')
  summary(@Req() req: any) {
    return this.secapService.summary(req.user);
  }

  @Get('project/:projectId')
  findByProject(@Param('projectId', ParseIntPipe) projectId: number, @Req() req: any) {
    return this.secapService.findByProject(projectId, req.user);
  }

  // Screening is a compliance record, not routine data entry — gated like an
  // approval decision rather than ordinary DATA_ENTRY write access.
  @Put('project/:projectId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.DEPARTMENT_OFFICER)
  upsert(@Param('projectId', ParseIntPipe) projectId: number, @Body() dto: UpsertSecapDto, @Req() req: any) {
    return this.secapService.upsert(projectId, dto, req.user.userId, req.user);
  }
}
