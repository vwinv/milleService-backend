import {
  IsBoolean,
  IsDefined,
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

export class SouscriptionDocumentInputDto {
  @IsString()
  @MinLength(8)
  url!: string;

  @IsOptional()
  @IsString()
  fileName?: string;
}

export class CreerSouscriptionEntrepriseDto {
  @IsString()
  @MinLength(1)
  offreCode!: string;

  @IsString()
  @MinLength(1)
  entrepriseNom!: string;

  @IsOptional()
  @IsString()
  secteur?: string;

  @IsString()
  @MinLength(1)
  representant!: string;

  @IsOptional()
  @IsString()
  fonction?: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  telephone!: string;

  @IsString()
  @MinLength(1)
  adresse!: string;

  @IsString()
  @MinLength(1)
  nineaNumero!: string;

  @IsString()
  @MinLength(1)
  rccmNumero!: string;

  @IsOptional()
  @IsString()
  info?: string;

  @IsOptional()
  @IsBoolean()
  accepteContact?: boolean;

  @IsDefined()
  @ValidateNested()
  @Type(() => SouscriptionDocumentInputDto)
  bonDeCommande!: SouscriptionDocumentInputDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => SouscriptionDocumentInputDto)
  ninea!: SouscriptionDocumentInputDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => SouscriptionDocumentInputDto)
  rccm!: SouscriptionDocumentInputDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => SouscriptionDocumentInputDto)
  pieceIdentite!: SouscriptionDocumentInputDto;
}
