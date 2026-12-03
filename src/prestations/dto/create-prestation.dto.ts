import {
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";
import { Type } from "class-transformer";

export class CreatePrestationDto {
  @IsNotEmpty({ message: "Le prestataire est requis" })
  @IsString()
  prestataireId: string;

  @IsNotEmpty({ message: "Le service est requis" })
  @IsString()
  prestataireServiceId: string;

  /** Prestations du service choisi. Plusieurs sont possibles. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  offrePrestationIds?: string[];

  @IsOptional()
  @IsString()
  typeDeTache?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsNumber()
  budget?: number;

  @IsOptional()
  @IsString()
  adresse?: string;

  /** Coordonnées du lieu d'intervention (adresse saisie), pas la position live du client. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @IsOptional()
  @IsString()
  codePostal?: string;

  @IsOptional()
  @IsString()
  ville?: string;

  @IsOptional()
  @IsString()
  noteParticulier?: string;
}
