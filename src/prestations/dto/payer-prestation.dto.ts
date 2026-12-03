import { Type } from "class-transformer";
import { IsInt, IsNumber, IsOptional, Min } from "class-validator";

export class PayerPrestationDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01, { message: "Le montant doit être strictement positif" })
  montant?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  points?: number;
}
