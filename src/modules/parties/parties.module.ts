import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PartiesRepository } from './repositories/parties.repository';
import { PartiesService } from './services/parties.service';

@Module({
  imports: [DatabaseModule],
  providers: [PartiesService, PartiesRepository],
  exports: [PartiesService],
})
export class PartiesModule {}
