import { Type } from "class-transformer";
import { IsNumber, Min } from "class-validator";

export class UpdatePrixDeplacementDto {
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  prixDeplacement!: number;
}
