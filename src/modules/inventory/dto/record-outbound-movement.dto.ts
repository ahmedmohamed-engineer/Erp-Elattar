import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import type { OutboundMovementType } from '../inventory.types';
import { DECIMAL_STRING_PATTERN } from './record-inbound-movement.dto';

export const OUTBOUND_MOVEMENT_TYPES: readonly OutboundMovementType[] = [
  'PURCHASE_RETURN_OUT',
  'SALES_OUT',
  'TRANSFER_OUT',
  'REPACK_OUT',
  'REPACK_WASTE',
];

export class RecordOutboundMovementDto {
  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  itemId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsIn(OUTBOUND_MOVEMENT_TYPES)
  movementType!: OutboundMovementType;

  @IsUUID()
  refId!: string;

  @IsOptional()
  @IsUUID()
  sourceLineId?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
