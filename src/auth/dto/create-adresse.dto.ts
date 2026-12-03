import { IsNumber, IsOptional, IsString, MinLength } from "class-validator";

export class CreateAdresseDto {
  @IsString()
  @MinLength(3)
  libelle!: string;

  @IsOptional()
  @IsNumber()
  latitude?: number;

  @IsOptional()
  @IsNumber()
  longitude?: number;
}
