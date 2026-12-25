import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import type { OpeningPartyDirection, OpeningTreasuryDirection } from '../opening-balances.types';

const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class OpeningBalanceStockLineDto {
  @IsUUID()
  warehouseId!: string;

  @IsUUID()
  itemId!: string;

  @IsString()
  @MaxLength(128)
  batchNumber!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'quantity must be a positive decimal' })
  quantity!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'unitCost must be a non-negative decimal' })
  unitCost!: string;

  @IsOptional()
  @IsDateString()
  productionDate?: string;

  @IsOptional()
  @IsDateString()
  expiryDate?: string;
}

export class OpeningBalancePartyLineDto {
  @IsUUID()
  partyId!: string;

  @IsIn(['RECEIVABLE', 'PAYABLE'])
  direction!: OpeningPartyDirection;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'amount must be a positive decimal' })
  amount!: string;
}

export class OpeningBalanceTreasuryLineDto {
  @IsUUID()
  accountId!: string;

  @IsIn(['IN', 'OUT'])
  direction!: OpeningTreasuryDirection;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'amount must be a positive decimal' })
  amount!: string;
}

export class CreateOpeningBalanceDto {
  @IsOptional()
  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'effectiveDate must be YYYY-MM-DD' })
  effectiveDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningBalanceStockLineDto)
  stockLines?: OpeningBalanceStockLineDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningBalancePartyLineDto)
  partyLines?: OpeningBalancePartyLineDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningBalanceTreasuryLineDto)
  treasuryLines?: OpeningBalanceTreasuryLineDto[];
}
