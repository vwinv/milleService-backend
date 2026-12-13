import { IsOptional, IsString, Length, MinLength } from "class-validator";

export class ForgotPasswordConfirmDto {
  /** Conservé pour les anciennes apps ; la confirmation se fait par téléphone. */
  @IsOptional()
  @IsString()
  email?: string;

  @IsString()
  @MinLength(6, { message: "Le numéro de téléphone est invalide" })
  telephone: string;

  @IsString()
  @Length(6, 6, { message: "Le code doit contenir 6 chiffres" })
  code: string;

  @IsString()
  @MinLength(8, {
    message: "Le nouveau mot de passe doit contenir au moins 8 caractères",
  })
  newPassword: string;
}
