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
import type { SaleChannel } from '../sales.types';

export const SALES_DECIMAL_PATTERN = /^\d+(\.\d+)?$/;

export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const SALE_CHANNELS: readonly SaleChannel[] = ['RETAIL', 'WHOLESALE', 'ONLINE'];

export class CreateSalesInvoiceLineDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  itemUomId!: string;

  @Matches(SALES_DECIMAL_PATTERN, { message: 'enteredQty must be a positive decimal' })
  enteredQty!: string;

  @Matches(SALES_DECIMAL_PATTERN, { message: 'unitSellPrice must be a non-negative decimal' })
  unitSellPrice!: string;
}

export class CreateSalesInvoiceDto {
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsUUID()
  warehouseId!: string;

  @IsIn(SALE_CHANNELS)
  saleChannel!: SaleChannel;

  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'invoiceDate must be YYYY-MM-DD' })
  invoiceDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ValidateNested({ each: true })
  @Type(() => CreateSalesInvoiceLineDto)
  @ArrayMinSize(1)
  lines!: CreateSalesInvoiceLineDto[];
}
