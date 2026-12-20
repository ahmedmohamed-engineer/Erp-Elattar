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
import { DATE_ONLY_PATTERN, PROCUREMENT_DECIMAL_PATTERN } from './create-purchase-invoice.dto';

export class CreatePurchaseReturnLineDto {
  @IsUUID()
  purchaseInvoiceItemId!: string;

  @Matches(PROCUREMENT_DECIMAL_PATTERN, { message: 'baseQty must be a positive decimal' })
  baseQty!: string;
}

export class CreatePurchaseReturnDto {
  @IsUUID()
  purchaseInvoiceId!: string;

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
  @Type(() => CreatePurchaseReturnLineDto)
  @ArrayMinSize(1)
  lines!: CreatePurchaseReturnLineDto[];
}
