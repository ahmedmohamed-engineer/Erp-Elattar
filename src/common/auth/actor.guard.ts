import {
  ForbiddenException,
  Injectable,
  HttpStatus,
  Logger,
  Optional,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ActiveUserService } from '../../modules/auth/services/active-user.service';
import { redactHeaders } from '../observability/logging.redaction';
import {
  getRequestContext,
  REQUEST_ID_HEADER,
  requestPath,
  resolveRequestId,
} from '../observability/request-context';
import { RequestContextService } from '../observability/request-context.service';
import type { ActorContext } from './actor-context';
import { ActorContextService } from './actor-context.service';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY, REQUIRE_ACTOR_KEY } from './auth.decorators';
import type { Permission } from './permissions';

type AuthRejectionReason =
  'AUTHENTICATION_REQUIRED' | 'STALE_TOKEN' | 'ACTOR_INACTIVE' | 'INSUFFICIENT_PERMISSION';

interface AuthRejectionLogEntry {
  event: 'http_request';
  requestId: string;
  method: string;
  path: string;
  statusCode: 401 | 403;
  durationMs: number;
  actorId: string | null;
  authSource: string | null;
  errorCode: 'UnauthorizedException' | 'ForbiddenException';
  reason: AuthRejectionReason;
  headers: Record<string, string>;
}

@Injectable()
export class ActorGuard implements CanActivate {
  private readonly logger = new Logger('HTTP');

  constructor(
    private readonly reflector: Reflector,
    private readonly actorContextService: ActorContextService,
    private readonly activeUserService: ActiveUserService,
    @Optional() private readonly requestContextService?: RequestContextService,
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
      this.logRejection(
        context,
        HttpStatus.UNAUTHORIZED,
        'UnauthorizedException',
        'AUTHENTICATION_REQUIRED',
      );
      throw new UnauthorizedException('Authentication is required');
    }

    const authorization = await this.activeUserService.getAuthorization(actor.actorId);
    if (authorization === null || !authorization.isActive) {
      this.logRejection(
        context,
        HttpStatus.FORBIDDEN,
        'ForbiddenException',
        'ACTOR_INACTIVE',
        actor,
      );
      throw new ForbiddenException('Actor account is inactive or disabled');
    }

    if (authorization.tokenVersion !== actor.tokenVersion) {
      this.logRejection(
        context,
        HttpStatus.UNAUTHORIZED,
        'UnauthorizedException',
        'STALE_TOKEN',
        actor,
      );
      throw new UnauthorizedException('Authentication token is no longer valid');
    }

    const requiredPermissions =
      this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets) ?? [];
    if (
      requiredPermissions.length > 0 &&
      !requiredPermissions.every((permission) => authorization.permissions.includes(permission))
    ) {
      this.logRejection(
        context,
        HttpStatus.FORBIDDEN,
        'ForbiddenException',
        'INSUFFICIENT_PERMISSION',
        actor,
      );
      throw new ForbiddenException('Insufficient permission for this operation');
    }

    return true;
  }

  private logRejection(
    context: ExecutionContext,
    statusCode: 401 | 403,
    errorCode: 'UnauthorizedException' | 'ForbiddenException',
    reason: AuthRejectionReason,
    actor?: ActorContext,
  ): void {
    const storedContext = this.requestContextService?.get();
    const request = this.requestFor(context);
    const requestContext = getRequestContext(request);
    const requestId =
      storedContext?.requestId ??
      requestContext?.requestId ??
      resolveRequestId(request?.headers[REQUEST_ID_HEADER]);
    const startedAt = storedContext?.startedAt ?? requestContext?.startedAt ?? performance.now();
    const entry: AuthRejectionLogEntry = {
      event: 'http_request',
      requestId,
      method: request?.method ?? storedContext?.method ?? 'UNKNOWN',
      path: request !== undefined ? requestPath(request) : (storedContext?.path ?? '/'),
      statusCode,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      actorId: actor?.actorId ?? null,
      authSource: actor?.authSource ?? null,
      errorCode,
      reason,
      headers: redactHeaders(request?.headers),
    };
    this.logger.warn(JSON.stringify(entry));
  }

  private requestFor(context: ExecutionContext): Request | undefined {
    const switchToHttp = (
      context as {
        switchToHttp?: () => { getRequest?: <T>() => T };
      }
    ).switchToHttp;
    if (typeof switchToHttp !== 'function') {
      return undefined;
    }
    const http = switchToHttp.call(context);
    if (http === undefined || typeof http.getRequest !== 'function') {
      return undefined;
    }
    return http.getRequest<Request>();
  }
}
