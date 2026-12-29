import { Module } from '@nestjs/common';
import { AWPBController } from './awpb.controller';
import { AWPBService } from './awpb.service';

@Module({
  controllers: [AWPBController],
  providers: [AWPBService],
})
export class AWPBModule {}
