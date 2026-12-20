import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class ReversePaymentDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
