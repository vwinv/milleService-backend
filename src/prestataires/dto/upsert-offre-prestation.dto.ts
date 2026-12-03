import { Type } from "class-transformer";
import { IsNumber, IsOptional, IsString, Min, MinLength } from "class-validator";

export class UpsertOffrePrestationDto {
  @IsString()
  @MinLength(2)
  libelle!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  prix!: number;

  /** Relie l'offre à une tâche du catalogue métier. */
  @IsOptional()
  @IsString()
  cataloguePrestationId?: string;
}
