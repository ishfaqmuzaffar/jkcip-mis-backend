import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

// One shared PrismaClient (and connection pool) for the whole app. Modules
// must not list PrismaService in their own providers, or each gets its own pool.
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
