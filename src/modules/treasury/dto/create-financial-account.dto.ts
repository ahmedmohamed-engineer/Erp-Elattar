import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import type { FinancialAccountType } from '../treasury.types';

export const FINANCIAL_ACCOUNT_TYPES: readonly FinancialAccountType[] = [
  'CASH',
  'BANK',
  'WALLET',
  'SAFE',
  'OTHER',
];

export class CreateFinancialAccountDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,32}$/, {
    message: 'code must be 1-32 characters of letters, digits, underscore or dash',
  })
  code!: string;

  @IsString()
  @MaxLength(200)
  nameAr!: string;

  @IsIn(FINANCIAL_ACCOUNT_TYPES)
  type!: FinancialAccountType;
}
