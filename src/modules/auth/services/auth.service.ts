import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ActorContextService } from '../../../common/auth/actor-context.service';
import { JwtIssuer } from '../../../common/auth/jwt-issuer';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import { DatabaseService } from '../../../database/database.service';
import { AuditService } from '../../audit/services/audit.service';
import type { LoginRecord, RoleRecord, UserProfileRecord } from '../auth.types';
import type { CreateRoleDto } from '../dto/create-role.dto';
import type { CreateUserDto } from '../dto/create-user.dto';
import type { LoginDto } from '../dto/login.dto';
import type { UpdateRoleDto } from '../dto/update-role.dto';
import type { UpdateUserDto } from '../dto/update-user.dto';
import { AuthRepository } from '../repositories/auth.repository';
import { PasswordService } from './password.service';

const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$FNppxCJCDkcGI_PY01S9ug$RKZYJ3iLgd8_oS7jxDaVk7Wlr0ma_nXfQxjr_qc5B0XOjN_mclECwN3p49MgaNsvC4gLT0l2PuNRFrU6bXW8Iw';

function requireNonBlank(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new DomainValidationException(`${field} must not be blank`, { field });
  }
  return trimmed;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly authRepository: AuthRepository,
    private readonly passwordService: PasswordService,
    private readonly jwtIssuer: JwtIssuer,
    private readonly auditService: AuditService,
    private readonly databaseService: DatabaseService,
    private readonly actorContextService: ActorContextService,
  ) {}

  async login(dto: LoginDto): Promise<LoginRecord> {
    const username = dto.username.trim();
    const user = await this.authRepository.findAuthenticatedUserByUsername(username);
    const passwordValid = await this.passwordService.verify(
      dto.password,
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );
    if (user === null || !passwordValid || !user.isActive) {
      throw new UnauthorizedException('Invalid username or password');
    }

    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const updated = await this.authRepository.markLogin(user.id, user.passwordHash, client);
      if (updated === null) {
        throw new UnauthorizedException('Invalid username or password');
      }
      const token = this.jwtIssuer.issue({
        userId: updated.user.id,
        tokenVersion: updated.tokenVersion,
      });
      await this.auditService.record(
        {
          entityType: 'user',
          entityId: updated.user.id,
          action: 'USER_LOGGED_IN',
          userId: updated.user.id,
          newValues: { username: updated.user.username },
        },
        client,
      );
      return {
        accessToken: token.accessToken,
        expiresIn: token.expiresIn,
        tokenType: 'Bearer',
        user: updated.user,
      };
    });
  }

  async getCurrentUser(userId: string): Promise<UserProfileRecord> {
    const user = await this.authRepository.findUserById(userId);
    if (user === null) {
      throw new EntityNotFoundException('User', userId);
    }
    return user;
  }

  async listUsers(): Promise<UserProfileRecord[]> {
    return this.authRepository.listUsers();
  }

  async createUser(dto: CreateUserDto): Promise<UserProfileRecord> {
    const username = dto.username.trim();
    const fullName = requireNonBlank(dto.fullName, 'fullName');
    const passwordHash = await this.passwordService.hash(dto.password);

    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const role = await this.authRepository.findRoleById(dto.roleId, client);
      if (role === null) {
        throw new EntityNotFoundException('Role', dto.roleId);
      }
      const user = await this.authRepository.createUser(
        {
          roleId: role.id,
          username,
          passwordHash,
          fullName,
          isActive: dto.isActive ?? true,
        },
        client,
      );
      await this.auditService.record(
        {
          entityType: 'user',
          entityId: user.id,
          action: 'USER_CREATED',
          userId: this.actorContextService.getActorId() ?? user.id,
          newValues: {
            username: user.username,
            fullName: user.fullName,
            roleId: user.roleId,
            isActive: user.isActive,
          },
        },
        client,
      );
      return user;
    });
  }

  async updateUser(userId: string, dto: UpdateUserDto): Promise<UserProfileRecord> {
    if (
      dto.roleId === undefined &&
      dto.fullName === undefined &&
      dto.isActive === undefined &&
      dto.password === undefined
    ) {
      throw new DomainValidationException('At least one user field must be provided');
    }
    const fullName =
      dto.fullName === undefined ? undefined : requireNonBlank(dto.fullName, 'fullName');
    const passwordHash =
      dto.password === undefined ? undefined : await this.passwordService.hash(dto.password);

    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const current = await this.authRepository.findUserByIdForUpdate(userId, client);
      if (current === null) {
        throw new EntityNotFoundException('User', userId);
      }
      if (dto.roleId !== undefined) {
        const role = await this.authRepository.findRoleById(dto.roleId, client);
        if (role === null) {
          throw new EntityNotFoundException('Role', dto.roleId);
        }
      }

      const securityChanged =
        passwordHash !== undefined ||
        (dto.isActive !== undefined && dto.isActive !== current.isActive);
      const updated = await this.authRepository.updateUser(
        userId,
        current,
        {
          ...(dto.roleId === undefined ? {} : { roleId: dto.roleId }),
          ...(fullName === undefined ? {} : { fullName }),
          ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
          ...(passwordHash === undefined ? {} : { passwordHash }),
        },
        current.tokenVersion + (securityChanged ? 1 : 0),
        client,
      );
      await this.auditService.record(
        {
          entityType: 'user',
          entityId: updated.id,
          action: 'USER_UPDATED',
          userId: this.actorContextService.getActorId() ?? updated.id,
          newValues: {
            fullName: updated.fullName,
            roleId: updated.roleId,
            isActive: updated.isActive,
            passwordReset: passwordHash !== undefined,
            tokenVersion: current.tokenVersion + (securityChanged ? 1 : 0),
          },
        },
        client,
      );
      return updated;
    });
  }

  async listRoles(): Promise<RoleRecord[]> {
    return this.authRepository.listRoles();
  }

  async createRole(dto: CreateRoleDto): Promise<RoleRecord> {
    const code = dto.code.trim().toLowerCase();
    const nameAr = requireNonBlank(dto.nameAr, 'nameAr');
    const nameEn = dto.nameEn === undefined || dto.nameEn.trim() === '' ? null : dto.nameEn.trim();
    const permissions = dto.permissions ?? [];

    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const role = await this.authRepository.createRole(
        { code, nameAr, nameEn, permissions },
        client,
      );
      await this.auditService.record(
        {
          entityType: 'role',
          entityId: role.id,
          action: 'ROLE_CREATED',
          userId: this.actorContextService.getActorId() ?? role.id,
          newValues: {
            code: role.code,
            nameAr: role.nameAr,
            nameEn: role.nameEn,
            permissions: role.permissions,
          },
        },
        client,
      );
      return role;
    });
  }

  async updateRole(roleId: string, dto: UpdateRoleDto): Promise<RoleRecord> {
    if (dto.nameAr === undefined && dto.nameEn === undefined && dto.permissions === undefined) {
      throw new DomainValidationException('At least one role field must be provided');
    }
    const nameAr = dto.nameAr === undefined ? undefined : requireNonBlank(dto.nameAr, 'nameAr');
    const nameEn = dto.nameEn === undefined ? undefined : dto.nameEn.trim();

    return this.databaseService.withTransaction(async (client: PoolClient) => {
      const current = await this.authRepository.findRoleById(roleId, client);
      if (current === null) {
        throw new EntityNotFoundException('Role', roleId);
      }
      const updated = await this.authRepository.updateRole(
        roleId,
        current,
        {
          ...(nameAr === undefined ? {} : { nameAr }),
          ...(nameEn === undefined ? {} : { nameEn }),
          ...(dto.permissions === undefined ? {} : { permissions: dto.permissions }),
        },
        client,
      );
      await this.auditService.record(
        {
          entityType: 'role',
          entityId: updated.id,
          action: 'ROLE_UPDATED',
          userId: this.actorContextService.getActorId() ?? updated.id,
          newValues: {
            code: updated.code,
            nameAr: updated.nameAr,
            nameEn: updated.nameEn,
            permissions: updated.permissions,
          },
        },
        client,
      );
      return updated;
    });
  }
}
