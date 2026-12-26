export interface RoleRecord {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  permissions: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface UserProfileRecord {
  id: string;
  username: string;
  fullName: string;
  roleId: string;
  roleCode: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthenticatedUserRecord extends UserProfileRecord {
  passwordHash: string;
  tokenVersion: number;
  permissions: string[];
}

export interface MarkedLoginRecord {
  user: UserProfileRecord;
  tokenVersion: number;
}

export interface LoginRecord {
  accessToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  user: UserProfileRecord;
}
