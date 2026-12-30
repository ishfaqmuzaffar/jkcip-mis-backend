import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { BeneficiariesModule } from '../beneficiaries/beneficiaries.module';
import { ComponentModule } from '../component/component.module';
import { AWPBModule } from '../awpb/awpb.module';
import { LogframeModule } from '../logframe/logframe.module';

@Module({
  imports: [BeneficiariesModule, ComponentModule, AWPBModule, LogframeModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
