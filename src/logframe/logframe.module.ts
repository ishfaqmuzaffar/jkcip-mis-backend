import { Module } from '@nestjs/common';
import { LogframeController } from './logframe.controller';
import { LogframeService } from './logframe.service';

@Module({
  controllers: [LogframeController],
  providers: [LogframeService],
  exports: [LogframeService],
})
export class LogframeModule {}
