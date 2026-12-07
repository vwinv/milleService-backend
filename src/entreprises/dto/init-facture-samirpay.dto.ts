import { Type } from "class-transformer";
import { IsNumber, IsOptional, IsString, Min, MinLength } from "class-validator";

export class InitFactureSamirPayDto {
  @IsString()
  @MinLength(3)
  factureId!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  amountFcfa!: number;

  @IsOptional()
  @IsString()
  label?: string;

  /** Wave | Orange Money | Free Money | Carte bancaire */
  @IsOptional()
  @IsString()
  method?: string;
}
