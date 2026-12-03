import { Type } from "class-transformer";
import { IsInt, IsString, Min, MinLength } from "class-validator";

export class DistributeGiftDto {
  @IsString()
  @MinLength(2)
  libelle!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  points!: number;
}
