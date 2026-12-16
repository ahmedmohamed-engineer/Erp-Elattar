import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import type { ItemType } from '../catalog.types';

export const ITEM_TYPES: readonly ItemType[] = ['STOCKED', 'NON_STOCKED', 'SERVICE'];

export const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/;

export class CreateItemDto {
  @IsUUID()
  categoryId!: string;

  @IsUUID()
  baseUomId!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message: 'sku must be 1-64 characters of letters, digits, underscore or dash',
  })
  sku!: string;

  @IsString()
  @MaxLength(200)
  nameAr!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  @IsIn(ITEM_TYPES)
  itemType!: ItemType;

  @IsOptional()
  @Matches(DECIMAL_STRING_PATTERN, { message: 'minStockAlert must be a non-negative decimal' })
  minStockAlert?: string;
}
