import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';
import type { RepackDirection, RepackOrderType, RepackWastageTreatment } from '../repacking.types';

const DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

export class CreateRepackOrderLineDto {
  @IsIn(['INPUT', 'OUTPUT'])
  direction!: RepackDirection;

  @IsUUID()
  itemId!: string;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsString()
  @Matches(DECIMAL_PATTERN, { message: 'quantity must be a non-negative decimal string' })
  quantity!: string;
}

export class CreateRepackOrderDto {
  @IsUUID()
  warehouseId!: string;

  @IsIn(['REPACK', 'BULK_SPLIT', 'KIT_ASSEMBLY'])
  orderType!: RepackOrderType;

  @IsIn(['EXPENSE', 'CAPITALIZE_TO_OUTPUT'])
  wastageTreatment!: RepackWastageTreatment;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  createdBy?: string;

  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => CreateRepackOrderLineDto)
  lines!: CreateRepackOrderLineDto[];
}
