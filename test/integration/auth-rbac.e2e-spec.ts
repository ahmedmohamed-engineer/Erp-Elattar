import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PERMISSIONS } from '../../src/common/auth/permissions';
import type { ApiResponse } from '../../src/common/http/api-response';
import { DatabaseService } from '../../src/database/database.service';
import type { LoginRecord, RoleRecord, UserProfileRecord } from '../../src/modules/auth/auth.types';
import { hashPassword } from '../../src/modules/auth/services/password.service';
import { requireRow, seedActor, type SeededActor } from '../db/fixtures';
import { createIntegrationDatabase, type IntegrationDatabase } from '../db/harness';
import { createIntegrationApp } from '../db/test-app';

const ADMIN_PASSWORD = 'AdminPassword123!';
const NEW_PASSWORD = 'ReplacementPassword123!';

interface CountRow {
  count: string;
}

interface PasswordHashRow {
  password_hash: string;
}

interface TokenVersionRow {
  token_version: number;
}

interface LastLoginRow {
  last_login_at: Date | null;
}

interface AuditRow {
  action: string;
}

function apiResponse<T>(response: { body: unknown }): ApiResponse<T> {
  return response.body as ApiResponse<T>;
}

function apiData<T>(response: { body: unknown }): T {
  const body = apiResponse<T>(response);
  if (body.data === null) {
    throw new Error('Expected API response with data');
  }
  return body.data;
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

describe('Auth and RBAC (integration)', () => {
  let app: INestApplication;
  let db: IntegrationDatabase;
  let admin: SeededActor;
  let adminPasswordHash: string;

  beforeAll(async () => {
    db = await createIntegrationDatabase();
    app = await createIntegrationApp();
    adminPasswordHash = await hashPassword(ADMIN_PASSWORD);
  });

  beforeEach(async () => {
    await db.reset();
    admin = await seedActor(db, {
      username: 'admin',
      roleCode: 'admin',
      passwordHash: adminPasswordHash,
    });
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
    await DatabaseService.closeInstance();
    if (db !== undefined) await db.close();
  });

  function server(): Server {
    return app.getHttpServer() as Server;
  }

  async function loginAs(username: string, password: string): Promise<LoginRecord> {
    const response = await request(server())
      .post('/api/v1/auth/login')
      .send({ username, password })
      .expect(201);
    return apiData<LoginRecord>(response);
  }

  it('logs in case-insensitively, rejects bad credentials uniformly, and serves /auth/me', async () => {
    const inactiveHash = await hashPassword(ADMIN_PASSWORD);
    await seedActor(db, {
      username: 'inactive-user',
      roleCode: 'cashier',
      passwordHash: inactiveHash,
      isActive: false,
    });

    const unknown = await request(server())
      .post('/api/v1/auth/login')
      .send({ username: 'does-not-exist', password: ADMIN_PASSWORD })
      .expect(401);
    expect(unknown.body).toMatchObject({ message: 'Invalid username or password' });

    const wrongPassword = await request(server())
      .post('/api/v1/auth/login')
      .send({ username: 'ADMIN', password: 'WrongPassword123!' })
      .expect(401);
    expect(wrongPassword.body).toMatchObject({ message: 'Invalid username or password' });

    const inactive = await request(server())
      .post('/api/v1/auth/login')
      .send({ username: 'inactive-user', password: ADMIN_PASSWORD })
      .expect(401);
    expect(inactive.body).toMatchObject({ message: 'Invalid username or password' });

    const login = await loginAs('ADMIN', ADMIN_PASSWORD);
    expect(login.accessToken.split('.')).toHaveLength(3);
    expect(login.tokenType).toBe('Bearer');
    expect(login.expiresIn).toBeGreaterThan(0);
    expect(login.user).toMatchObject({
      id: admin.userId,
      username: 'admin',
      roleId: admin.roleId,
      roleCode: 'admin',
      isActive: true,
    });
    expect(login.user).not.toHaveProperty('passwordHash');
    expect(login.user).not.toHaveProperty('tokenVersion');
    expect(login.user).not.toHaveProperty('permissions');

    const me = await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', bearer(login.accessToken))
      .expect(200);
    expect(apiData<UserProfileRecord>(me)).toEqual(login.user);

    const audit = await db.query<CountRow>(
      `SELECT count(*)::text AS count
         FROM audit_logs
        WHERE action = 'USER_LOGGED_IN'
          AND entity_type = 'user'
          AND entity_id = $1
          AND user_id = $2`,
      [admin.userId, admin.userId],
    );
    expect(Number(requireRow(audit.rows, 'login audit count').count)).toBe(1);

    const lastLogin = await db.query<LastLoginRow>(
      'SELECT last_login_at FROM users WHERE id = $1',
      [admin.userId],
    );
    expect(requireRow(lastLogin.rows, 'last login').last_login_at).not.toBeNull();
  });

  it('enforces DB-backed permissions, ignores actor headers, and applies role updates to existing tokens', async () => {
    const cashier = await seedActor(db, {
      username: 'cashier',
      roleCode: 'cashier',
      passwordHash: adminPasswordHash,
    });
    const adminToken = (await loginAs('admin', ADMIN_PASSWORD)).accessToken;
    const cashierToken = (await loginAs('cashier', ADMIN_PASSWORD)).accessToken;

    const forbidden = await request(server())
      .get('/api/v1/auth/users')
      .set('Authorization', bearer(cashierToken))
      .expect(403);
    expect(forbidden.body).toMatchObject({ message: 'Insufficient permission for this operation' });

    const ignoredHeaders = await request(server())
      .get('/api/v1/auth/users')
      .set('Authorization', bearer(cashierToken))
      .set('x-actor-id', admin.userId)
      .set('x-actor-roles', 'admin')
      .expect(403);
    expect(ignoredHeaders.body).toMatchObject({
      message: 'Insufficient permission for this operation',
    });

    await request(server())
      .get('/api/v1/auth/roles')
      .set('Authorization', bearer(cashierToken))
      .expect(403);

    await request(server())
      .get('/api/v1/auth/users')
      .set('x-actor-id', cashier.userId)
      .set('x-actor-roles', 'admin')
      .expect(403);

    await request(server()).get('/api/v1/auth/users').set('x-actor-roles', 'admin').expect(401);

    await request(server())
      .patch(`/api/v1/auth/roles/${cashier.roleId}`)
      .set('Authorization', bearer(adminToken))
      .send({ permissions: [PERMISSIONS.AUTH_USERS_MANAGE] })
      .expect(200);

    const afterGrant = await request(server())
      .get('/api/v1/auth/users')
      .set('Authorization', bearer(cashierToken))
      .expect(200);
    expect(apiData<UserProfileRecord[]>(afterGrant).map((user) => user.id)).toEqual(
      expect.arrayContaining([admin.userId, cashier.userId]),
    );

    await request(server())
      .patch(`/api/v1/auth/roles/${cashier.roleId}`)
      .set('Authorization', bearer(adminToken))
      .send({ permissions: [] })
      .expect(200);

    await request(server())
      .get('/api/v1/auth/users')
      .set('Authorization', bearer(cashierToken))
      .expect(403);
  });

  it('creates and updates users with hashed passwords, audit logging, and duplicate protection', async () => {
    const cashier = await seedActor(db, {
      username: 'cashier-seed',
      roleCode: 'cashier',
      passwordHash: adminPasswordHash,
    });
    const adminToken = (await loginAs('admin', ADMIN_PASSWORD)).accessToken;

    const createdResponse = await request(server())
      .post('/api/v1/auth/users')
      .set('Authorization', bearer(adminToken))
      .send({
        roleId: cashier.roleId,
        username: 'New.User',
        password: NEW_PASSWORD,
        fullName: '  New User  ',
        isActive: true,
      })
      .expect(201);
    const created = apiData<UserProfileRecord>(createdResponse);
    expect(created).toMatchObject({
      username: 'New.User',
      fullName: 'New User',
      roleId: cashier.roleId,
      roleCode: 'cashier',
      isActive: true,
    });
    expect(created).not.toHaveProperty('passwordHash');
    expect(created).not.toHaveProperty('tokenVersion');

    const storedPassword = await db.query<PasswordHashRow>(
      'SELECT password_hash FROM users WHERE id = $1',
      [created.id],
    );
    expect(requireRow(storedPassword.rows, 'stored password').password_hash).not.toBe(NEW_PASSWORD);
    expect(requireRow(storedPassword.rows, 'stored password').password_hash).toMatch(/^scrypt\$/);

    const duplicate = await request(server())
      .post('/api/v1/auth/users')
      .set('Authorization', bearer(adminToken))
      .send({
        roleId: cashier.roleId,
        username: 'new.user',
        password: NEW_PASSWORD,
        fullName: 'Duplicate User',
      })
      .expect(409);
    expect(apiResponse<never>(duplicate).error?.code).toBe('DUPLICATE_RESOURCE');

    const audit = await db.query<AuditRow>(
      `SELECT action
         FROM audit_logs
        WHERE action = 'USER_CREATED'
          AND entity_type = 'user'
          AND entity_id = $1
          AND user_id = $2`,
      [created.id, admin.userId],
    );
    expect(requireRow(audit.rows, 'user create audit').action).toBe('USER_CREATED');

    const updatedResponse = await request(server())
      .patch(`/api/v1/auth/users/${created.id}`)
      .set('Authorization', bearer(adminToken))
      .send({ fullName: '  Renamed User  ' })
      .expect(200);
    expect(apiData<UserProfileRecord>(updatedResponse).fullName).toBe('Renamed User');

    const version = await db.query<TokenVersionRow>(
      'SELECT token_version FROM users WHERE id = $1',
      [created.id],
    );
    expect(requireRow(version.rows, 'profile-only token version').token_version).toBe(1);

    await request(server())
      .patch(`/api/v1/auth/users/${created.id}`)
      .set('Authorization', bearer(adminToken))
      .send({})
      .expect(422);

    await request(server())
      .post('/api/v1/auth/users')
      .set('Authorization', bearer(adminToken))
      .send({
        roleId: cashier.roleId,
        username: 'short-password',
        password: 'short',
        fullName: 'Short Password',
      })
      .expect(400);

    const missingRole = await request(server())
      .post('/api/v1/auth/users')
      .set('Authorization', bearer(adminToken))
      .send({
        roleId: randomUUID(),
        username: 'missing-role',
        password: NEW_PASSWORD,
        fullName: 'Missing Role',
      })
      .expect(404);
    expect(apiResponse<never>(missingRole).error?.code).toBe('ENTITY_NOT_FOUND');
  });

  it('invalidates active tokens after password or activation changes and allows a fresh login', async () => {
    const target = await seedActor(db, {
      username: 'target-user',
      roleCode: 'cashier',
      passwordHash: adminPasswordHash,
    });
    const adminToken = (await loginAs('admin', ADMIN_PASSWORD)).accessToken;
    const firstToken = (await loginAs('target-user', ADMIN_PASSWORD)).accessToken;

    await request(server())
      .patch(`/api/v1/auth/users/${target.userId}`)
      .set('Authorization', bearer(adminToken))
      .send({ password: NEW_PASSWORD })
      .expect(200);

    const stale = await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', bearer(firstToken))
      .expect(401);
    expect(stale.body).toMatchObject({ message: 'Authentication token is no longer valid' });

    await request(server())
      .post('/api/v1/auth/login')
      .send({ username: 'target-user', password: ADMIN_PASSWORD })
      .expect(401);
    const secondToken = (await loginAs('target-user', NEW_PASSWORD)).accessToken;

    await request(server())
      .patch(`/api/v1/auth/users/${target.userId}`)
      .set('Authorization', bearer(adminToken))
      .send({ isActive: false })
      .expect(200);

    const inactive = await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', bearer(secondToken))
      .expect(403);
    expect(inactive.body).toMatchObject({
      message: 'Actor account is inactive or disabled',
    });
    await request(server())
      .post('/api/v1/auth/login')
      .send({ username: 'target-user', password: NEW_PASSWORD })
      .expect(401);

    await request(server())
      .patch(`/api/v1/auth/users/${target.userId}`)
      .set('Authorization', bearer(adminToken))
      .send({ isActive: true })
      .expect(200);

    const staleAfterReactivate = await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', bearer(secondToken))
      .expect(401);
    expect(staleAfterReactivate.body).toMatchObject({
      message: 'Authentication token is no longer valid',
    });

    const thirdToken = (await loginAs('target-user', NEW_PASSWORD)).accessToken;
    await request(server())
      .get('/api/v1/auth/me')
      .set('Authorization', bearer(thirdToken))
      .expect(200);

    const version = await db.query<TokenVersionRow>(
      'SELECT token_version FROM users WHERE id = $1',
      [target.userId],
    );
    expect(requireRow(version.rows, 'security token version').token_version).toBe(4);
  });

  it('validates and normalizes role management operations and audits them', async () => {
    const adminToken = (await loginAs('admin', ADMIN_PASSWORD)).accessToken;

    const createdResponse = await request(server())
      .post('/api/v1/auth/roles')
      .set('Authorization', bearer(adminToken))
      .send({
        code: 'Auditor_Team',
        nameAr: '  فريق التدقيق  ',
        nameEn: '   ',
        permissions: [PERMISSIONS.OBSERVABILITY_READ],
      })
      .expect(201);
    const created = apiData<RoleRecord>(createdResponse);
    expect(created).toMatchObject({
      code: 'auditor_team',
      nameAr: 'فريق التدقيق',
      nameEn: null,
      permissions: [PERMISSIONS.OBSERVABILITY_READ],
    });

    const roles = await request(server())
      .get('/api/v1/auth/roles')
      .set('Authorization', bearer(adminToken))
      .expect(200);
    expect(apiData<RoleRecord[]>(roles).map((role) => role.id)).toContain(created.id);

    const updatedResponse = await request(server())
      .patch(`/api/v1/auth/roles/${created.id}`)
      .set('Authorization', bearer(adminToken))
      .send({
        nameEn: '  Audit Team  ',
        permissions: [PERMISSIONS.OBSERVABILITY_READ, PERMISSIONS.AUTH_ROLES_MANAGE],
      })
      .expect(200);
    const updated = apiData<RoleRecord>(updatedResponse);
    expect(updated.nameEn).toBe('Audit Team');
    expect(updated.permissions).toEqual([
      PERMISSIONS.OBSERVABILITY_READ,
      PERMISSIONS.AUTH_ROLES_MANAGE,
    ]);

    await request(server())
      .patch(`/api/v1/auth/roles/${created.id}`)
      .set('Authorization', bearer(adminToken))
      .send({ permissions: ['not.a.permission'] })
      .expect(400);

    const emptyUpdate = await request(server())
      .patch(`/api/v1/auth/roles/${created.id}`)
      .set('Authorization', bearer(adminToken))
      .send({})
      .expect(422);
    expect(apiResponse<never>(emptyUpdate).error?.code).toBe('DOMAIN_VALIDATION_ERROR');

    const duplicate = await request(server())
      .post('/api/v1/auth/roles')
      .set('Authorization', bearer(adminToken))
      .send({ code: 'AUDITOR_TEAM', nameAr: 'Duplicate' })
      .expect(409);
    expect(apiResponse<never>(duplicate).error?.code).toBe('DUPLICATE_RESOURCE');

    await request(server())
      .patch(`/api/v1/auth/roles/${randomUUID()}`)
      .set('Authorization', bearer(adminToken))
      .send({ nameEn: 'Missing' })
      .expect(404);

    const audit = await db.query<AuditRow>(
      `SELECT action
         FROM audit_logs
        WHERE entity_type = 'role'
          AND entity_id = $1
          AND user_id = $2
          AND action IN ('ROLE_CREATED', 'ROLE_UPDATED')
        ORDER BY action`,
      [created.id, admin.userId],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['ROLE_CREATED', 'ROLE_UPDATED']);
  });
});
