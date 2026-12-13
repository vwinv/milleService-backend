import { IsOptional, IsString, MinLength } from "class-validator";

export class ForgotPasswordRequestDto {
  /** Conservé pour les anciennes apps ; la recherche se fait par téléphone. */
  @IsOptional()
  @IsString()
  email?: string;

  @IsString()
  @MinLength(6, { message: "Le numéro de téléphone est invalide" })
  telephone: string;
}
