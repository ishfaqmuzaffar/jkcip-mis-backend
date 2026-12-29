import { Module } from '@nestjs/common';
import { PortalSyncService } from './portal-sync.service';
import { PortalSyncController } from './portal-sync.controller';

@Module({
  providers: [PortalSyncService],
  controllers: [PortalSyncController],
})
export class PortalSyncModule {}
