import { Type } from "class-transformer";
import {
  IsOptional,
  IsString,
  IsNumber,
  IsInt,
  IsArray,
  IsBoolean,
  MaxLength,
  Min,
  Max,
} from "class-validator";

export class UpdateMePrestataireDto {
  /** Disponible pour recevoir des demandes (uniquement si le profil est vérifié). */
  @IsOptional()
  @IsBoolean()
  disponible?: boolean;

  @IsOptional()
  @IsString()
  nom?: string;

  @IsOptional()
  @IsString()
  telephone?: string;

  @IsOptional()
  @IsString()
  adresse?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  /** Nombre d'années d'expérience (0–60). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  anneesExperience?: number;

  @IsOptional()
  @IsNumber()
  latitude?: number;

  @IsOptional()
  @IsNumber()
  longitude?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serviceIds?: string[];

  /** URL de la photo de profil (ex. Cloudinary). Chaîne vide = suppression. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  avatarUrl?: string;
}
