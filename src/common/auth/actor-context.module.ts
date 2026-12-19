import { Module } from '@nestjs/common';
import { ActorContextMiddleware } from './actor-context.middleware';
import { ActorContextService } from './actor-context.service';
import { ActorGuard } from './actor.guard';
import { JwtVerifier } from './jwt-verifier';

@Module({
  providers: [ActorContextService, JwtVerifier, ActorGuard, ActorContextMiddleware],
  exports: [ActorContextService, JwtVerifier, ActorGuard, ActorContextMiddleware],
})
export class ActorContextModule {}
