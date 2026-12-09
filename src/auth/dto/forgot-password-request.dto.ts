import { IsEmail, IsString, MinLength } from "class-validator";

export class ForgotPasswordRequestDto {
  @IsEmail({}, { message: "L'email est invalide" })
  email: string;

  @IsString()
  @MinLength(6, { message: "Le numéro de téléphone est invalide" })
  telephone: string;
}
