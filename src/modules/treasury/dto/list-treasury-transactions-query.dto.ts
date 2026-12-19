import { IsOptional, IsUUID } from 'class-validator';

export class ListTreasuryTransactionsQueryDto {
  @IsOptional()
  @IsUUID()
  accountId?: string;
}
