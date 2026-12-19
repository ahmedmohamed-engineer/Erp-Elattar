import { IsOptional, IsUUID } from 'class-validator';

export class ListBatchesQueryDto {
  @IsUUID()
  warehouseId!: string;

  @IsOptional()
  @IsUUID()
  itemId?: string;
}
