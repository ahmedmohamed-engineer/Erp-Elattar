export type AuthSource = 'jwt' | 'service' | 'dev_header';

export interface ActorContext {
  actorId: string;
  tokenVersion: number;
  authSource: AuthSource;
  requestId: string;
}
