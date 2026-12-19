import { IsUUID } from 'class-validator';

export class ReverseMovementDto {
  @IsUUID()
  createdBy!: string;
}
