import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateWarehouseDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,32}$/, {
    message: 'code must be 1-32 characters of letters, digits, underscore or dash',
  })
  code!: string;

  @IsString()
  @MaxLength(200)
  nameAr!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;
}
