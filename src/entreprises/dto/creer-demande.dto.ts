import { IsArray, IsOptional, IsString, MinLength } from "class-validator";

export class CreerEntrepriseDemandeDto {
  @IsString()
  @MinLength(1)
  titre: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  serviceType?: string;

  @IsOptional()
  @IsString()
  siteId?: string;

  /** Prestations souhaitées (cochées dans le formulaire). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  prestations?: string[];
}
