import { Type } from "class-transformer";
import { IsInt, IsOptional, Min } from "class-validator";

export class InitPrestationPaymentDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  points?: number;
}
