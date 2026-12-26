import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ActorContextService } from '../../../common/auth/actor-context.service';
import { Public, RequirePermission } from '../../../common/auth/auth.decorators';
import { PERMISSIONS } from '../../../common/auth/permissions';
import { ApiResponseFactory, type ApiResponse } from '../../../common/http/api-response';
import type { LoginRecord, RoleRecord, UserProfileRecord } from '../auth.types';
import { CreateRoleDto } from '../dto/create-role.dto';
import { CreateUserDto } from '../dto/create-user.dto';
import { LoginDto } from '../dto/login.dto';
import { UpdateRoleDto } from '../dto/update-role.dto';
import { UpdateUserDto } from '../dto/update-user.dto';
import { AuthService } from '../services/auth.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly actorContextService: ActorContextService,
  ) {}

  @Public()
  @Post('login')
  async login(@Body() dto: LoginDto): Promise<ApiResponse<LoginRecord>> {
    const result = await this.authService.login(dto);
    return ApiResponseFactory.success<LoginRecord>(result);
  }

  @Get('me')
  async me(): Promise<ApiResponse<UserProfileRecord>> {
    const actorId = this.actorContextService.getActorId();
    if (actorId === undefined) {
      throw new Error('Authenticated actor is missing from request context');
    }
    const user = await this.authService.getCurrentUser(actorId);
    return ApiResponseFactory.success<UserProfileRecord>(user);
  }

  @Get('users')
  @RequirePermission(PERMISSIONS.AUTH_USERS_MANAGE)
  async listUsers(): Promise<ApiResponse<UserProfileRecord[]>> {
    const users = await this.authService.listUsers();
    return ApiResponseFactory.success<UserProfileRecord[]>(users);
  }

  @Post('users')
  @RequirePermission(PERMISSIONS.AUTH_USERS_MANAGE)
  async createUser(@Body() dto: CreateUserDto): Promise<ApiResponse<UserProfileRecord>> {
    const user = await this.authService.createUser(dto);
    return ApiResponseFactory.success<UserProfileRecord>(user);
  }

  @Patch('users/:userId')
  @RequirePermission(PERMISSIONS.AUTH_USERS_MANAGE)
  async updateUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: UpdateUserDto,
  ): Promise<ApiResponse<UserProfileRecord>> {
    const user = await this.authService.updateUser(userId, dto);
    return ApiResponseFactory.success<UserProfileRecord>(user);
  }

  @Get('roles')
  @RequirePermission(PERMISSIONS.AUTH_ROLES_MANAGE)
  async listRoles(): Promise<ApiResponse<RoleRecord[]>> {
    const roles = await this.authService.listRoles();
    return ApiResponseFactory.success<RoleRecord[]>(roles);
  }

  @Post('roles')
  @RequirePermission(PERMISSIONS.AUTH_ROLES_MANAGE)
  async createRole(@Body() dto: CreateRoleDto): Promise<ApiResponse<RoleRecord>> {
    const role = await this.authService.createRole(dto);
    return ApiResponseFactory.success<RoleRecord>(role);
  }

  @Patch('roles/:roleId')
  @RequirePermission(PERMISSIONS.AUTH_ROLES_MANAGE)
  async updateRole(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() dto: UpdateRoleDto,
  ): Promise<ApiResponse<RoleRecord>> {
    const role = await this.authService.updateRole(roleId, dto);
    return ApiResponseFactory.success<RoleRecord>(role);
  }
}
