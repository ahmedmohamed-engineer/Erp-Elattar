import { IsOptional, IsString } from 'class-validator';

export class ReverseRepackOrderDto {
  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  createdBy?: string;
}
