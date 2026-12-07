import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
} from "class-validator";

export class CreerSouscriptionEntrepriseDto {
  @IsString()
  @MinLength(1)
  offreCode: string;

  @IsString()
  @MinLength(1)
  entrepriseNom: string;

  @IsOptional()
  @IsString()
  secteur?: string;

  @IsString()
  @MinLength(1)
  representant: string;

  @IsOptional()
  @IsString()
  fonction?: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  telephone: string;

  @IsOptional()
  @IsString()
  adresse?: string;

  @IsOptional()
  @IsString()
  info?: string;

  @IsOptional()
  @IsBoolean()
  accepteContact?: boolean;
}
