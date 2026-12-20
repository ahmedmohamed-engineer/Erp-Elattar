import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { DECIMAL_STRING_PATTERN } from './record-inbound-movement.dto';

export const ADJUSTMENT_MOVEMENT_TYPES = ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT'] as const;

export type AdjustmentMovementType = (typeof ADJUSTMENT_MOVEMENT_TYPES)[number];

export class AdjustStockDto {
  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  itemId!: string;

  @IsUUID()
  batchId!: string;

  @IsIn(ADJUSTMENT_MOVEMENT_TYPES)
  movementType!: AdjustmentMovementType;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsString()
  @MaxLength(2000)
  reason!: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
