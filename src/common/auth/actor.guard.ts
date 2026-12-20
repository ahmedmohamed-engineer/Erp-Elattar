import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ActiveUserService } from '../../modules/auth/services/active-user.service';
import { ActorContextService } from './actor-context.service';
import { IS_PUBLIC_KEY, REQUIRE_ACTOR_KEY, ROLES_KEY } from './auth.decorators';

@Injectable()
export class ActorGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly actorContextService: ActorContextService,
    private readonly activeUserService: ActiveUserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) === true;
    const requireActor =
      this.reflector.getAllAndOverride<boolean>(REQUIRE_ACTOR_KEY, targets) === true;

    if (isPublic && !requireActor) {
      return true;
    }

    const actor = this.actorContextService.get();
    if (actor === undefined) {
      throw new UnauthorizedException('Authentication is required');
    }

    if (!(await this.activeUserService.isActive(actor.actorId))) {
      throw new ForbiddenException('Actor account is inactive or disabled');
    }

    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, targets) ?? [];
    if (requiredRoles.length > 0 && !requiredRoles.some((role) => actor.roles.includes(role))) {
      throw new ForbiddenException('Insufficient role for this operation');
    }

    return true;
  }
}
