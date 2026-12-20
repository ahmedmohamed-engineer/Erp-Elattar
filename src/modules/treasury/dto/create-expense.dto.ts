import { IsDateString, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { DATE_ONLY_PATTERN, DECIMAL_STRING_PATTERN } from './create-payment.dto';

export class CreateExpenseDto {
  @IsUUID()
  accountId!: string;

  @IsString()
  @MaxLength(100)
  category!: string;

  @Matches(DECIMAL_STRING_PATTERN, { message: 'amount must be a positive decimal' })
  amount!: string;

  @IsOptional()
  @IsDateString()
  @Matches(DATE_ONLY_PATTERN, { message: 'expenseDate must be YYYY-MM-DD' })
  expenseDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
