import { Injectable } from '@nestjs/common';
import {
  ActiveUserRepository,
  type AuthorizationRecord,
} from '../repositories/active-user.repository';

@Injectable()
export class ActiveUserService {
  constructor(private readonly activeUserRepository: ActiveUserRepository) {}

  async getAuthorization(userId: string): Promise<AuthorizationRecord | null> {
    return this.activeUserRepository.findAuthorization(userId);
  }
}
