import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'atara:auth:public';
export const REQUIRE_ACTOR_KEY = 'atara:auth:require-actor';
export const ROLES_KEY = 'atara:auth:roles';

export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

export const RequireActor = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_ACTOR_KEY, true);

export const Roles = (...roles: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
