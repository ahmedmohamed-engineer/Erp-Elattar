import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { ActiveUserRepository } from './repositories/active-user.repository';
import { ActiveUserService } from './services/active-user.service';

@Module({
  imports: [DatabaseModule],
  providers: [ActiveUserRepository, ActiveUserService],
  exports: [ActiveUserService],
})
export class AuthModule {}
