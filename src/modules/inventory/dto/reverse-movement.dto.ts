import { IsOptional, IsUUID } from 'class-validator';

export class ReverseMovementDto {
  @IsOptional()
  @IsUUID()
  createdBy?: string;
}
