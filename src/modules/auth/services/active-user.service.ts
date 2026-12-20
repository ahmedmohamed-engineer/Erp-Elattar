import { Injectable } from '@nestjs/common';
import { ActiveUserRepository } from '../repositories/active-user.repository';

@Injectable()
export class ActiveUserService {
  constructor(private readonly activeUserRepository: ActiveUserRepository) {}

  async isActive(userId: string): Promise<boolean> {
    return this.activeUserRepository.isActive(userId);
  }
}
