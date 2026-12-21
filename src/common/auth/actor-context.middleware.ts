import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import type { ActorContext } from './actor-context';
import { ActorContextService } from './actor-context.service';
import { JwtVerifier } from './jwt-verifier';
import {
  getRequestContext,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '../observability/request-context';

const DEV_ACTOR_HEADER = 'x-actor-id';
const DEV_ROLES_HEADER = 'x-actor-roles';
const BEARER_PREFIX = 'Bearer ';

function headerValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim();
}

@Injectable()
export class ActorContextMiddleware implements NestMiddleware {
  constructor(
    private readonly actorContextService: ActorContextService,
    private readonly jwtVerifier: JwtVerifier,
    private readonly configService: ConfigService,
  ) {}

  use(request: Request, _response: Response, next: NextFunction): void {
    const actor = this.resolveActor(request);
    if (actor === null) {
      next();
      return;
    }
    this.actorContextService.run(actor, () => next());
  }

  private resolveActor(request: Request): ActorContext | null {
    const requestId =
      getRequestContext(request)?.requestId ?? resolveRequestId(request.headers[REQUEST_ID_HEADER]);

    const authorization = headerValue(request.headers.authorization);
    if (authorization !== undefined && authorization.startsWith(BEARER_PREFIX)) {
      const verified = this.jwtVerifier.verify(authorization.slice(BEARER_PREFIX.length).trim());
      if (verified === null) {
        return null;
      }
      return { ...verified, authSource: 'jwt', requestId };
    }

    if (this.configService.get<string>('nodeEnv') === 'production') {
      return null;
    }

    const devActorId = headerValue(request.headers[DEV_ACTOR_HEADER]);
    if (devActorId === undefined) {
      return null;
    }
    const rolesValue = headerValue(request.headers[DEV_ROLES_HEADER]);
    const roles =
      rolesValue === undefined
        ? []
        : rolesValue
            .split(',')
            .map((role) => role.trim())
            .filter((role) => role !== '');

    return { actorId: devActorId, roles, authSource: 'dev_header', requestId };
  }
}
