import { UnauthorizedException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { ActorContextService } from '../../../common/auth/actor-context.service';
import type { JwtIssuer } from '../../../common/auth/jwt-issuer';
import {
  DomainValidationException,
  EntityNotFoundException,
} from '../../../common/exceptions/domain-exceptions';
import type { DatabaseService } from '../../../database/database.service';
import type { AuditService } from '../../audit/services/audit.service';
import type { AuthenticatedUserRecord, RoleRecord, UserProfileRecord } from '../auth.types';
import type { AuthRepository } from '../repositories/auth.repository';
import { AuthService } from './auth.service';
import type { PasswordService } from './password.service';

const NOW = new Date('2026-01-01T00:00:00.000Z');

type Mocked<T> = { [K in keyof T]: jest.Mock };

const AUTH_USER: AuthenticatedUserRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'Admin',
  fullName: 'Admin User',
  roleId: '22222222-2222-4222-8222-222222222222',
  roleCode: 'admin',
  isActive: true,
  lastLoginAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  passwordHash: 'stored-password-hash',
  tokenVersion: 2,
  permissions: ['auth.users.manage', 'auth.roles.manage'],
};

const PROFILE: UserProfileRecord = {
  id: AUTH_USER.id,
  username: AUTH_USER.username,
  fullName: AUTH_USER.fullName,
  roleId: AUTH_USER.roleId,
  roleCode: AUTH_USER.roleCode,
  isActive: AUTH_USER.isActive,
  lastLoginAt: AUTH_USER.lastLoginAt,
  createdAt: AUTH_USER.createdAt,
  updatedAt: AUTH_USER.updatedAt,
};

const ROLE: RoleRecord = {
  id: AUTH_USER.roleId,
  code: 'admin',
  nameAr: 'مدير النظام',
  nameEn: 'Administrator',
  permissions: ['auth.users.manage', 'auth.roles.manage'],
  createdAt: NOW,
  updatedAt: NOW,
};

function createSubject(actorId: string | undefined = AUTH_USER.id) {
  const repository: Mocked<AuthRepository> = {
    findAuthenticatedUserByUsername: jest.fn(),
    findAuthorizationById: jest.fn(),
    markLogin: jest.fn(),
    findUserById: jest.fn(),
    listUsers: jest.fn(),
    findUserByIdForUpdate: jest.fn(),
    findRoleById: jest.fn(),
    createUser: jest.fn(),
    updateUser: jest.fn(),
    listRoles: jest.fn(),
    createRole: jest.fn(),
    updateRole: jest.fn(),
  };
  const passwordService: Mocked<PasswordService> = {
    hash: jest.fn(),
    verify: jest.fn(),
  };
  const jwtIssuer: Mocked<JwtIssuer> = { issue: jest.fn() };
  const auditService: Mocked<AuditService> = {
    record: jest.fn().mockResolvedValue(undefined),
  };
  const client = { query: jest.fn() } as unknown as PoolClient;
  const databaseService: Mocked<DatabaseService> = {
    withTransaction: jest.fn(async (work: (client: PoolClient) => Promise<unknown>) =>
      work(client),
    ),
  } as unknown as Mocked<DatabaseService>;
  const actorContextService: Mocked<ActorContextService> = {
    getActorId: jest.fn(() => actorId),
  } as unknown as Mocked<ActorContextService>;

  const service = new AuthService(
    repository as unknown as AuthRepository,
    passwordService,
    jwtIssuer as unknown as JwtIssuer,
    auditService as unknown as AuditService,
    databaseService as unknown as DatabaseService,
    actorContextService as unknown as ActorContextService,
  );

  return {
    service,
    repository,
    passwordService,
    jwtIssuer,
    auditService,
    databaseService,
    actorContextService,
    client,
  };
}

describe('AuthService', () => {
  describe('login', () => {
    it('verifies credentials, uses the token version returned by markLogin, issues a token, and audits', async () => {
      const subject = createSubject();
      const markedUser = { ...PROFILE, lastLoginAt: NOW };
      subject.repository.findAuthenticatedUserByUsername.mockResolvedValue(AUTH_USER);
      subject.passwordService.verify.mockResolvedValue(true);
      subject.repository.markLogin.mockResolvedValue({ user: markedUser, tokenVersion: 5 });
      subject.jwtIssuer.issue.mockReturnValue({ accessToken: 'signed-token', expiresIn: 3600 });

      const result = await subject.service.login({ username: '  admin  ', password: 'secret' });

      expect(subject.repository.findAuthenticatedUserByUsername).toHaveBeenCalledWith('admin');
      expect(subject.passwordService.verify).toHaveBeenCalledWith('secret', AUTH_USER.passwordHash);
      expect(subject.repository.markLogin).toHaveBeenCalledWith(
        AUTH_USER.id,
        AUTH_USER.passwordHash,
        subject.client,
      );
      expect(subject.jwtIssuer.issue).toHaveBeenCalledWith({
        userId: AUTH_USER.id,
        tokenVersion: 5,
      });
      expect(subject.auditService.record).toHaveBeenCalledWith(
        {
          entityType: 'user',
          entityId: AUTH_USER.id,
          action: 'USER_LOGGED_IN',
          userId: AUTH_USER.id,
          newValues: { username: AUTH_USER.username },
        },
        subject.client,
      );
      expect(result).toEqual({
        accessToken: 'signed-token',
        expiresIn: 3600,
        tokenType: 'Bearer',
        user: markedUser,
      });
      expect(result.user).not.toHaveProperty('tokenVersion');
      expect(result.user).not.toHaveProperty('passwordHash');
    });

    it('verifies against a dummy hash for unknown users and rejects without a transaction', async () => {
      const subject = createSubject();
      subject.repository.findAuthenticatedUserByUsername.mockResolvedValue(null);
      subject.passwordService.verify.mockResolvedValue(false);

      await expect(
        subject.service.login({ username: 'missing', password: 'wrong' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(subject.passwordService.verify).toHaveBeenCalledWith(
        'wrong',
        expect.stringMatching(/^scrypt\$/),
      );
      expect(subject.databaseService.withTransaction).not.toHaveBeenCalled();
      expect(subject.jwtIssuer.issue).not.toHaveBeenCalled();
      expect(subject.auditService.record).not.toHaveBeenCalled();
    });

    it('rejects wrong passwords and inactive users without starting a login transaction', async () => {
      const wrongPassword = createSubject();
      wrongPassword.repository.findAuthenticatedUserByUsername.mockResolvedValue(AUTH_USER);
      wrongPassword.passwordService.verify.mockResolvedValue(false);
      await expect(
        wrongPassword.service.login({ username: AUTH_USER.username, password: 'wrong' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(wrongPassword.databaseService.withTransaction).not.toHaveBeenCalled();

      const inactive = createSubject();
      inactive.repository.findAuthenticatedUserByUsername.mockResolvedValue({
        ...AUTH_USER,
        isActive: false,
      });
      inactive.passwordService.verify.mockResolvedValue(true);
      await expect(
        inactive.service.login({ username: AUTH_USER.username, password: 'secret' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(inactive.databaseService.withTransaction).not.toHaveBeenCalled();
    });

    it('rejects when markLogin cannot update an active user with the verified password hash', async () => {
      const subject = createSubject();
      subject.repository.findAuthenticatedUserByUsername.mockResolvedValue(AUTH_USER);
      subject.passwordService.verify.mockResolvedValue(true);
      subject.repository.markLogin.mockResolvedValue(null);

      await expect(
        subject.service.login({ username: AUTH_USER.username, password: 'secret' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(subject.jwtIssuer.issue).not.toHaveBeenCalled();
      expect(subject.auditService.record).not.toHaveBeenCalled();
    });
  });

  describe('users', () => {
    it('returns the current profile and throws not found for a missing user', async () => {
      const subject = createSubject();
      subject.repository.findUserById.mockResolvedValueOnce(PROFILE);
      await expect(subject.service.getCurrentUser(PROFILE.id)).resolves.toEqual(PROFILE);

      subject.repository.findUserById.mockResolvedValueOnce(null);
      await expect(subject.service.getCurrentUser('missing')).rejects.toBeInstanceOf(
        EntityNotFoundException,
      );
    });

    it('trims input, hashes passwords, and audits user creation with the actor id', async () => {
      const subject = createSubject();
      subject.repository.findRoleById.mockResolvedValue(ROLE);
      subject.passwordService.hash.mockResolvedValue('new-password-hash');
      subject.repository.createUser.mockResolvedValue(PROFILE);

      const result = await subject.service.createUser({
        roleId: ROLE.id,
        username: '  new-user  ',
        password: 'long-enough-password',
        fullName: '  New User  ',
        isActive: false,
      });

      expect(subject.passwordService.hash).toHaveBeenCalledWith('long-enough-password');
      expect(subject.repository.findRoleById).toHaveBeenCalledWith(ROLE.id, subject.client);
      expect(subject.repository.createUser).toHaveBeenCalledWith(
        {
          roleId: ROLE.id,
          username: 'new-user',
          passwordHash: 'new-password-hash',
          fullName: 'New User',
          isActive: false,
        },
        subject.client,
      );
      expect(subject.auditService.record).toHaveBeenCalledWith(
        {
          entityType: 'user',
          entityId: PROFILE.id,
          action: 'USER_CREATED',
          userId: AUTH_USER.id,
          newValues: {
            username: PROFILE.username,
            fullName: PROFILE.fullName,
            roleId: PROFILE.roleId,
            isActive: PROFILE.isActive,
          },
        },
        subject.client,
      );
      expect(result).toEqual(PROFILE);
    });

    it('rejects user creation for a missing role, blank full name, or blank update payload', async () => {
      const subject = createSubject();
      await expect(
        subject.service.createUser({
          roleId: ROLE.id,
          username: 'new-user',
          password: 'long-enough-password',
          fullName: '   ',
        }),
      ).rejects.toBeInstanceOf(DomainValidationException);
      expect(subject.databaseService.withTransaction).not.toHaveBeenCalled();

      subject.repository.findRoleById.mockResolvedValue(null);
      await expect(
        subject.service.createUser({
          roleId: ROLE.id,
          username: 'new-user',
          password: 'long-enough-password',
          fullName: 'New User',
        }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(subject.repository.createUser).not.toHaveBeenCalled();

      await expect(subject.service.updateUser(PROFILE.id, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(subject.repository.findUserByIdForUpdate).not.toHaveBeenCalled();
    });

    it('does not bump token version for profile-only changes', async () => {
      const subject = createSubject();
      subject.repository.findUserByIdForUpdate.mockResolvedValue(AUTH_USER);
      subject.repository.updateUser.mockResolvedValue({ ...PROFILE, fullName: 'Updated User' });

      const result = await subject.service.updateUser(PROFILE.id, { fullName: '  Updated User ' });

      expect(subject.passwordService.hash).not.toHaveBeenCalled();
      expect(subject.repository.updateUser).toHaveBeenCalledWith(
        PROFILE.id,
        AUTH_USER,
        { fullName: 'Updated User' },
        AUTH_USER.tokenVersion,
        subject.client,
      );
      expect(subject.auditService.record).toHaveBeenCalledWith(
        {
          entityType: 'user',
          entityId: PROFILE.id,
          action: 'USER_UPDATED',
          userId: AUTH_USER.id,
          newValues: {
            fullName: 'Updated User',
            roleId: AUTH_USER.roleId,
            isActive: true,
            passwordReset: false,
            tokenVersion: AUTH_USER.tokenVersion,
          },
        },
        subject.client,
      );
      expect(result.fullName).toBe('Updated User');
    });

    it('bumps token version for password or active-state changes', async () => {
      const passwordChange = createSubject();
      passwordChange.repository.findUserByIdForUpdate.mockResolvedValue(AUTH_USER);
      passwordChange.passwordService.hash.mockResolvedValue('replacement-hash');
      passwordChange.repository.updateUser.mockResolvedValue(PROFILE);

      await passwordChange.service.updateUser(PROFILE.id, { password: 'new-password-123' });

      expect(passwordChange.repository.updateUser).toHaveBeenCalledWith(
        PROFILE.id,
        AUTH_USER,
        { passwordHash: 'replacement-hash' },
        AUTH_USER.tokenVersion + 1,
        passwordChange.client,
      );
      expect(passwordChange.auditService.record).toHaveBeenCalledWith(
        {
          entityType: 'user',
          entityId: PROFILE.id,
          action: 'USER_UPDATED',
          userId: AUTH_USER.id,
          newValues: {
            fullName: PROFILE.fullName,
            roleId: PROFILE.roleId,
            isActive: PROFILE.isActive,
            passwordReset: true,
            tokenVersion: AUTH_USER.tokenVersion + 1,
          },
        },
        passwordChange.client,
      );

      const activeChange = createSubject();
      activeChange.repository.findUserByIdForUpdate.mockResolvedValue(AUTH_USER);
      activeChange.repository.updateUser.mockResolvedValue({ ...PROFILE, isActive: false });
      await activeChange.service.updateUser(PROFILE.id, { isActive: false });
      expect(activeChange.repository.updateUser).toHaveBeenCalledWith(
        PROFILE.id,
        AUTH_USER,
        { isActive: false },
        AUTH_USER.tokenVersion + 1,
        activeChange.client,
      );

      const sameActive = createSubject();
      sameActive.repository.findUserByIdForUpdate.mockResolvedValue(AUTH_USER);
      sameActive.repository.updateUser.mockResolvedValue(PROFILE);
      await sameActive.service.updateUser(PROFILE.id, { isActive: true });
      expect(sameActive.repository.updateUser).toHaveBeenCalledWith(
        PROFILE.id,
        AUTH_USER,
        { isActive: true },
        AUTH_USER.tokenVersion,
        sameActive.client,
      );
    });

    it('rejects updates for missing users or roles', async () => {
      const missingUser = createSubject();
      missingUser.repository.findUserByIdForUpdate.mockResolvedValue(null);
      await expect(
        missingUser.service.updateUser(PROFILE.id, { fullName: 'Updated' }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(missingUser.repository.updateUser).not.toHaveBeenCalled();

      const missingRole = createSubject();
      missingRole.repository.findUserByIdForUpdate.mockResolvedValue(AUTH_USER);
      missingRole.repository.findRoleById.mockResolvedValue(null);
      await expect(
        missingRole.service.updateUser(PROFILE.id, { roleId: ROLE.id }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(missingRole.repository.updateUser).not.toHaveBeenCalled();
    });
  });

  describe('roles', () => {
    it('normalizes role input and audits create and update operations', async () => {
      const subject = createSubject();
      subject.repository.createRole.mockResolvedValue({ ...ROLE, code: 'custom_role' });
      await subject.service.createRole({
        code: ' Custom_Role ',
        nameAr: '  Arabic Name  ',
        nameEn: '   ',
        permissions: ['catalog.write'],
      });
      expect(subject.repository.createRole).toHaveBeenCalledWith(
        {
          code: 'custom_role',
          nameAr: 'Arabic Name',
          nameEn: null,
          permissions: ['catalog.write'],
        },
        subject.client,
      );
      expect(subject.auditService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'role',
          action: 'ROLE_CREATED',
          userId: AUTH_USER.id,
        }),
        subject.client,
      );

      subject.repository.findRoleById.mockResolvedValue(ROLE);
      subject.repository.updateRole.mockResolvedValue({
        ...ROLE,
        nameEn: 'Updated Role',
        permissions: ['observability.read'],
      });
      await subject.service.updateRole(ROLE.id, {
        nameEn: ' Updated Role ',
        permissions: ['observability.read'],
      });
      expect(subject.repository.updateRole).toHaveBeenCalledWith(
        ROLE.id,
        ROLE,
        { nameEn: 'Updated Role', permissions: ['observability.read'] },
        subject.client,
      );
      expect(subject.auditService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'role',
          action: 'ROLE_UPDATED',
          userId: AUTH_USER.id,
        }),
        subject.client,
      );
    });

    it('rejects blank role updates and updates for missing roles', async () => {
      const subject = createSubject();
      await expect(subject.service.updateRole(ROLE.id, {})).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      await expect(subject.service.updateRole(ROLE.id, { nameAr: '   ' })).rejects.toBeInstanceOf(
        DomainValidationException,
      );
      expect(subject.databaseService.withTransaction).not.toHaveBeenCalled();

      subject.repository.findRoleById.mockResolvedValue(null);
      await expect(
        subject.service.updateRole(ROLE.id, { nameEn: 'Missing' }),
      ).rejects.toBeInstanceOf(EntityNotFoundException);
      expect(subject.repository.updateRole).not.toHaveBeenCalled();
    });

    it('delegates list operations to the repository', async () => {
      const subject = createSubject();
      subject.repository.listUsers.mockResolvedValue([PROFILE]);
      subject.repository.listRoles.mockResolvedValue([ROLE]);
      await expect(subject.service.listUsers()).resolves.toEqual([PROFILE]);
      await expect(subject.service.listRoles()).resolves.toEqual([ROLE]);
    });
  });
});
