import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { DECIMAL_STRING_PATTERN } from './create-item.dto';

export class CreateItemUomDto {
  @IsUUID()
  uomId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'conversionFactor must be a positive decimal' })
  conversionFactor!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  barcode?: string;

  @IsOptional()
  @Matches(DECIMAL_STRING_PATTERN, { message: 'retailPrice must be a non-negative decimal' })
  retailPrice?: string;

  @IsOptional()
  @Matches(DECIMAL_STRING_PATTERN, { message: 'wholesalePrice must be a non-negative decimal' })
  wholesalePrice?: string;
}
