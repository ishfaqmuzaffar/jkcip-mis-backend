import { Controller, Get, Post, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../common/roles.decorator';
import { PortalSyncService } from './portal-sync.service';

@Controller('portal-sync')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class PortalSyncController {
  constructor(private readonly sync: PortalSyncService) {}

  @Get('status')
  status() {
    return this.sync.status();
  }

  @Get('runs')
  runs(@Query('limit') limit?: string) {
    return this.sync.runs(limit ? Number(limit) : undefined);
  }

  @Post('run')
  run(@Req() req: any) {
    return this.sync.start('MANUAL', req.user);
  }
}
