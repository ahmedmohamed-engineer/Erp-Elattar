import { IsBoolean, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;

export class CreateUserDto {
  @IsUUID()
  roleId!: string;

  @IsString()
  @Matches(USERNAME_PATTERN, {
    message: 'username must be 3-64 characters of letters, digits, dot, underscore or dash',
  })
  username!: string;

  @IsString()
  @Length(12, 128)
  password!: string;

  @IsString()
  @Length(1, 200)
  fullName!: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
