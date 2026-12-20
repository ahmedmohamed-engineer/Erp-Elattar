import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { DATE_ONLY_PATTERN, SALES_DECIMAL_PATTERN } from './create-sales-invoice.dto';

export class CreateSalesReturnLineDto {
  @IsUUID()
  salesInvoiceItemBatchId!: string;

  @Matches(SALES_DECIMAL_PATTERN, { message: 'baseQty must be a positive decimal' })
  baseQty!: string;
}

export class CreateSalesReturnDto {
  @IsUUID()
  salesInvoiceId!: string;

  @IsOptional()
  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'returnDate must be YYYY-MM-DD' })
  returnDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ValidateNested({ each: true })
  @Type(() => CreateSalesReturnLineDto)
  @ArrayMinSize(1)
  lines!: CreateSalesReturnLineDto[];
}
