import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { GisModule } from '../gis/gis.module';
import { AWPBModule } from '../awpb/awpb.module';

@Module({
  imports: [GisModule, AWPBModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}