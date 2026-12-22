import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { DECIMAL_STRING_PATTERN } from './record-inbound-movement.dto';

export class CreateStockTransferLineDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  sourceBatchId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;
}

export class CreateStockTransferDto {
  @IsUUID()
  fromWarehouseId!: string;

  @IsUUID()
  toWarehouseId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ValidateNested({ each: true })
  @Type(() => CreateStockTransferLineDto)
  @ArrayMinSize(1)
  lines!: CreateStockTransferLineDto[];
}
