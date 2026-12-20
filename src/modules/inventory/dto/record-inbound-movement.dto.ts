import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import type { InboundMovementType } from '../inventory.types';

export const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/;

export const INBOUND_MOVEMENT_TYPES: readonly InboundMovementType[] = [
  'OPENING_BALANCE',
  'PURCHASE_IN',
  'SALES_RETURN_IN',
  'TRANSFER_IN',
  'REPACK_IN',
];

export class RecordInboundMovementDto {
  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  itemId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'unitCost must be a non-negative decimal' })
  unitCost!: string;

  @IsString()
  @MaxLength(128)
  batchNumber!: string;

  @IsOptional()
  @IsDateString()
  productionDate?: string;

  @IsOptional()
  @IsDateString()
  expiryDate?: string;

  @IsIn(INBOUND_MOVEMENT_TYPES)
  movementType!: InboundMovementType;

  @IsOptional()
  @IsUUID()
  refId?: string;

  @IsOptional()
  @IsUUID()
  sourceLineId?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
