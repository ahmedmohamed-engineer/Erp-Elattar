import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { UomDimension } from '../catalog.types';

export const UOM_DIMENSIONS: readonly UomDimension[] = ['MASS', 'VOLUME', 'COUNT', 'LENGTH'];

export class CreateUomDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,32}$/, {
    message: 'code must be 1-32 characters of letters, digits, underscore or dash',
  })
  code!: string;

  @IsString()
  @MaxLength(100)
  nameAr!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  nameEn?: string;

  @IsIn(UOM_DIMENSIONS)
  dimension!: UomDimension;
}
