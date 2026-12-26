import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { ItemType } from '../catalog.types';
import { DECIMAL_STRING_PATTERN, ITEM_TYPES } from './create-item.dto';

export class UpdateItemDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  categoryId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  baseUomId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message: 'sku must be 1-64 characters of letters, digits, underscore or dash',
  })
  sku?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(200)
  nameAr?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(ITEM_TYPES)
  itemType?: ItemType;

  @IsOptional()
  @Matches(DECIMAL_STRING_PATTERN, { message: 'minStockAlert must be a non-negative decimal' })
  minStockAlert?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}
