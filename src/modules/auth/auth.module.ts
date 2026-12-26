import { Module, forwardRef } from '@nestjs/common';
import { ActorContextModule } from '../../common/auth/actor-context.module';
import { JwtIssuer } from '../../common/auth/jwt-issuer';
import { DatabaseModule } from '../../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { AuthController } from './controllers/auth.controller';
import { ActiveUserRepository } from './repositories/active-user.repository';
import { AuthRepository } from './repositories/auth.repository';
import { ActiveUserService } from './services/active-user.service';
import { AuthService } from './services/auth.service';
import { PasswordService } from './services/password.service';

@Module({
  imports: [DatabaseModule, AuditModule, forwardRef(() => ActorContextModule)],
  controllers: [AuthController],
  providers: [
    ActiveUserRepository,
    ActiveUserService,
    AuthRepository,
    AuthService,
    PasswordService,
    JwtIssuer,
  ],
  exports: [ActiveUserService],
})
export class AuthModule {}
