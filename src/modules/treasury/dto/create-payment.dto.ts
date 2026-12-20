import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import type { PaymentDirection } from '../treasury.types';

export const PAYMENT_DIRECTIONS: readonly PaymentDirection[] = ['IN', 'OUT'];

export const DECIMAL_STRING_PATTERN = /^\d+(\.\d+)?$/;

export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class CreatePaymentDto {
  @IsIn(PAYMENT_DIRECTIONS)
  direction!: PaymentDirection;

  @IsOptional()
  @IsUUID()
  partyId?: string;

  @IsUUID()
  accountId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'amount must be a positive decimal' })
  amount!: string;

  @IsOptional()
  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'paymentDate must be YYYY-MM-DD' })
  paymentDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
