import { Module } from '@nestjs/common';
import { SecapService } from './secap.service';
import { SecapController } from './secap.controller';

@Module({
  controllers: [SecapController],
  providers: [SecapService],
})
export class SecapModule {}
