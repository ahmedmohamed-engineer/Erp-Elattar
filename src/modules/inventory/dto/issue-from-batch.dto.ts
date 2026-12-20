import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import type { BatchIssueMovementType } from '../inventory.types';
import { DECIMAL_STRING_PATTERN } from './record-inbound-movement.dto';

export const BATCH_ISSUE_MOVEMENT_TYPES: readonly BatchIssueMovementType[] = [
  'PURCHASE_RETURN_OUT',
  'TRANSFER_OUT',
  'REPACK_OUT',
  'REPACK_WASTE',
];

export class IssueFromBatchDto {
  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  itemId!: string;

  @IsUUID()
  batchId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsIn(BATCH_ISSUE_MOVEMENT_TYPES)
  movementType!: BatchIssueMovementType;

  @IsUUID()
  refId!: string;

  @IsOptional()
  @IsUUID()
  sourceLineId?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
