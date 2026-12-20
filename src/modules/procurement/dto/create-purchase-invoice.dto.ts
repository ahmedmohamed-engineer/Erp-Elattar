import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import type { LandedCostMethod } from '../procurement.types';

export const PROCUREMENT_DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const LANDED_COST_METHODS: readonly LandedCostMethod[] = [
  'NONE',
  'BY_VALUE',
  'BY_QUANTITY',
  'BY_WEIGHT',
];

export class CreatePurchaseInvoiceLineDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  itemUomId!: string;

  @Matches(PROCUREMENT_DECIMAL_PATTERN, { message: 'enteredQty must be a positive decimal' })
  enteredQty!: string;

  @Matches(PROCUREMENT_DECIMAL_PATTERN, { message: 'unitPrice must be a non-negative decimal' })
  unitPrice!: string;
}

export class CreatePurchaseInvoiceDto {
  @IsUUID()
  supplierId!: string;

  @IsUUID()
  warehouseId!: string;

  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'invoiceDate must be YYYY-MM-DD' })
  invoiceDate!: string;

  @IsOptional()
  @Matches(PROCUREMENT_DECIMAL_PATTERN, {
    message: 'landedCostExtra must be a non-negative decimal',
  })
  landedCostExtra?: string;

  @IsOptional()
  @IsIn(LANDED_COST_METHODS)
  landedCostMethod?: LandedCostMethod;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseInvoiceLineDto)
  @ArrayMinSize(1)
  lines!: CreatePurchaseInvoiceLineDto[];
}
