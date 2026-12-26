import { Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import {
  DomainValidationException,
  DuplicateResourceException,
  InvalidReferenceException,
} from '../../../common/exceptions/domain-exceptions';
import type {
  AuthenticatedUserRecord,
  MarkedLoginRecord,
  RoleRecord,
  UserProfileRecord,
} from '../auth.types';

interface RoleRow extends QueryResultRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string | null;
  permissions: string[];
  created_at: Date;
  updated_at: Date;
}

interface UserRow extends QueryResultRow {
  id: string;
  username: string;
  full_name: string;
  role_id: string;
  role_code: string;
  is_active: boolean;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
  password_hash?: string;
  token_version?: number;
  permissions?: string[];
}

interface PostgresError {
  code: string;
  constraint?: string;
}

function isPostgresError(error: unknown): error is PostgresError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

function mapRole(row: RoleRow): RoleRecord {
  return {
    id: row.id,
    code: row.code,
    nameAr: row.name_ar,
    nameEn: row.name_en,
    permissions: row.permissions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapUser(row: UserRow): UserProfileRecord {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    roleId: row.role_id,
    roleCode: row.role_code,
    isActive: row.is_active,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuthenticatedUser(row: UserRow): AuthenticatedUserRecord {
  return {
    ...mapUser(row),
    passwordHash: row.password_hash ?? '',
    tokenVersion: row.token_version ?? 0,
    permissions: row.permissions ?? [],
  };
}

function mapMarkedLogin(row: UserRow): MarkedLoginRecord {
  return {
    user: mapUser(row),
    tokenVersion: row.token_version ?? 0,
  };
}

export interface NewRoleInput {
  code: string;
  nameAr: string;
  nameEn: string | null;
  permissions: string[];
}

export interface UpdateRoleInput {
  nameAr?: string;
  nameEn?: string | null;
  permissions?: string[];
}

export interface NewUserInput {
  roleId: string;
  username: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
}

export interface UpdateUserInput {
  roleId?: string;
  fullName?: string;
  isActive?: boolean;
  passwordHash?: string;
}

@Injectable()
export class AuthRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findAuthenticatedUserByUsername(username: string): Promise<AuthenticatedUserRecord | null> {
    const result = await this.databaseService.query<UserRow>(
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at,
              u.password_hash, u.token_version, r.permissions
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE lower(u.username) = lower($1)`,
      [username],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAuthenticatedUser(row);
  }

  async findAuthorizationById(userId: string): Promise<AuthenticatedUserRecord | null> {
    const result = await this.databaseService.query<UserRow>(
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at,
              u.password_hash, u.token_version, r.permissions
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.id::text = $1`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAuthenticatedUser(row);
  }

  async findUserByIdForUpdate(
    userId: string,
    client: PoolClient,
  ): Promise<AuthenticatedUserRecord | null> {
    const result = await client.query<UserRow>(
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at,
              u.password_hash, u.token_version, r.permissions
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.id::text = $1
        FOR UPDATE OF u`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapAuthenticatedUser(row);
  }

  async findUserById(userId: string): Promise<UserProfileRecord | null> {
    const result = await this.databaseService.query<UserRow>(
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.id::text = $1`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapUser(row);
  }

  async listUsers(): Promise<UserProfileRecord[]> {
    const result = await this.databaseService.query<UserRow>(
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at
         FROM users u
         JOIN roles r ON r.id = u.role_id
        ORDER BY u.created_at, u.id`,
    );
    return result.rows.map(mapUser);
  }

  async createUser(input: NewUserInput, client: PoolClient): Promise<UserProfileRecord> {
    try {
      const result = await client.query<UserRow>(
        `WITH inserted AS (
           INSERT INTO users (role_id, username, password_hash, full_name, is_active)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *
         )
         SELECT i.id, i.username, i.full_name, i.role_id, r.code AS role_code,
                i.is_active, i.last_login_at, i.created_at, i.updated_at
           FROM inserted i
           JOIN roles r ON r.id = i.role_id`,
        [input.roleId, input.username, input.passwordHash, input.fullName, input.isActive],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Failed to create user');
      }
      return mapUser(row);
    } catch (error: unknown) {
      throw this.mapWriteError(error, input.username);
    }
  }

  async updateUser(
    userId: string,
    current: AuthenticatedUserRecord,
    input: UpdateUserInput,
    nextTokenVersion: number,
    client: PoolClient,
  ): Promise<UserProfileRecord> {
    try {
      const result = await client.query<UserRow>(
        `WITH updated AS (
           UPDATE users
              SET role_id = $2,
                  full_name = $3,
                  is_active = $4,
                  password_hash = $5,
                  token_version = $6
            WHERE id::text = $1
            RETURNING *
         )
         SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
                u.is_active, u.last_login_at, u.created_at, u.updated_at
           FROM updated u
           JOIN roles r ON r.id = u.role_id`,
        [
          userId,
          input.roleId ?? current.roleId,
          input.fullName ?? current.fullName,
          input.isActive ?? current.isActive,
          input.passwordHash ?? current.passwordHash,
          nextTokenVersion,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Failed to update user');
      }
      return mapUser(row);
    } catch (error: unknown) {
      throw this.mapWriteError(error, input.roleId ?? '');
    }
  }

  async markLogin(
    userId: string,
    passwordHash: string,
    client: PoolClient,
  ): Promise<MarkedLoginRecord | null> {
    const result = await client.query<UserRow>(
      `WITH updated AS (
         UPDATE users
            SET last_login_at = now()
          WHERE id = $1
            AND is_active = true
            AND password_hash = $2
         RETURNING *
       )
       SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code,
              u.is_active, u.last_login_at, u.created_at, u.updated_at, u.token_version
         FROM updated u
         JOIN roles r ON r.id = u.role_id`,
      [userId, passwordHash],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapMarkedLogin(row);
  }

  async listRoles(): Promise<RoleRecord[]> {
    const result = await this.databaseService.query<RoleRow>(
      `SELECT id, code, name_ar, name_en, permissions, created_at, updated_at
         FROM roles
        ORDER BY created_at, id`,
    );
    return result.rows.map(mapRole);
  }

  async findRoleById(roleId: string, client?: PoolClient): Promise<RoleRecord | null> {
    const text = `SELECT id, code, name_ar, name_en, permissions, created_at, updated_at
                    FROM roles
                   WHERE id::text = $1
                   ${client === undefined ? '' : 'FOR UPDATE'}`;
    const result =
      client === undefined
        ? await this.databaseService.query<RoleRow>(text, [roleId])
        : await client.query<RoleRow>(text, [roleId]);
    const row = result.rows[0];
    return row === undefined ? null : mapRole(row);
  }

  async createRole(input: NewRoleInput, client: PoolClient): Promise<RoleRecord> {
    try {
      const result = await client.query<RoleRow>(
        `INSERT INTO roles (code, name_ar, name_en, permissions)
         VALUES ($1, $2, $3, $4)
         RETURNING id, code, name_ar, name_en, permissions, created_at, updated_at`,
        [input.code, input.nameAr, input.nameEn, input.permissions],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Failed to create role');
      }
      return mapRole(row);
    } catch (error: unknown) {
      if (isPostgresError(error) && error.code === '23505') {
        throw new DuplicateResourceException('Role', 'code', input.code);
      }
      throw this.mapWriteError(error, input.code);
    }
  }

  async updateRole(
    roleId: string,
    current: RoleRecord,
    input: UpdateRoleInput,
    client: PoolClient,
  ): Promise<RoleRecord> {
    const result = await client.query<RoleRow>(
      `UPDATE roles
          SET name_ar = $2,
              name_en = $3,
              permissions = $4
        WHERE id::text = $1
        RETURNING id, code, name_ar, name_en, permissions, created_at, updated_at`,
      [
        roleId,
        input.nameAr ?? current.nameAr,
        input.nameEn === undefined ? current.nameEn : input.nameEn,
        input.permissions ?? current.permissions,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('Failed to update role');
    }
    return mapRole(row);
  }

  private mapWriteError(error: unknown, usernameOrRoleId: string): unknown {
    if (!isPostgresError(error)) {
      return error;
    }
    if (error.code === '23505') {
      return new DuplicateResourceException('User', 'username', usernameOrRoleId);
    }
    if (error.code === '23503') {
      return new InvalidReferenceException('Referenced role does not exist');
    }
    if (error.code === '23514') {
      return new DomainValidationException('User or role data violates a database constraint');
    }
    return error;
  }
}
