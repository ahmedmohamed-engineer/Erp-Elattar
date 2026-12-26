import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions';

export const IS_PUBLIC_KEY = 'atara:auth:public';
export const REQUIRE_ACTOR_KEY = 'atara:auth:require-actor';
export const PERMISSIONS_KEY = 'atara:auth:permissions';

export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

export const RequireActor = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_ACTOR_KEY, true);

export const RequirePermission = (...permissions: Permission[]): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSIONS_KEY, permissions);
