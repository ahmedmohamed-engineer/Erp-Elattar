export type AuthSource = 'jwt' | 'service' | 'dev_header';

export interface ActorContext {
  actorId: string;
  roles: readonly string[];
  authSource: AuthSource;
  requestId: string;
}
