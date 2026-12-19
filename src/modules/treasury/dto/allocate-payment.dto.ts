import { IsIn, IsUUID, Matches } from 'class-validator';
import type { PaymentInvoiceType } from '../treasury.types';
import { DECIMAL_STRING_PATTERN } from './create-payment.dto';

export const PAYMENT_INVOICE_TYPES: readonly PaymentInvoiceType[] = ['SALES', 'PURCHASE'];

export class AllocatePaymentDto {
  @IsIn(PAYMENT_INVOICE_TYPES)
  invoiceType!: PaymentInvoiceType;

  @IsUUID()
  invoiceId!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'allocatedAmount must be a positive decimal' })
  allocatedAmount!: string;
}
