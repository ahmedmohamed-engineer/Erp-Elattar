import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { PartyType } from '../parties.types';

export const PARTY_TYPES: readonly PartyType[] = ['CUSTOMER', 'SUPPLIER', 'BOTH'];
export const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/;

export class CreatePartyDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,32}$/, {
    message: 'code must be 1-32 characters of letters, digits, underscore or dash',
  })
  code!: string;

  @IsIn(PARTY_TYPES)
  type!: PartyType;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string | null;

  @IsOptional()
  @Matches(DECIMAL_STRING_PATTERN, { message: 'creditLimit must be a non-negative decimal' })
  creditLimit?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}
