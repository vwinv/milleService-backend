import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { AuthService } from "./auth.service.js";
import { RegisterDto } from "./dto/register.dto.js";
import { LoginDto } from "./dto/login.dto.js";
import { RefreshTokenDto } from "./dto/refresh-token.dto.js";
import { UpdateParticulierDto } from "./dto/update-particulier.dto.js";
import { CreateAdresseDto } from "./dto/create-adresse.dto.js";
import { ForgotPasswordRequestDto } from "./dto/forgot-password-request.dto.js";
import { ForgotPasswordConfirmDto } from "./dto/forgot-password-confirm.dto.js";
import { JwtAuthGuard } from "./guards/jwt-auth.guard.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "./decorators/current-user.decorator.js";

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post("register")
  async register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post("login")
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Post("refresh")
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refresh_token);
  }

  /** Étape 1 : recherche par téléphone, puis envoi du code par SMS. */
  @Post("forgot-password/request")
  requestPasswordReset(@Body() dto: ForgotPasswordRequestDto) {
    return this.authService.requestPasswordReset(dto);
  }

  /** Étape 2 : validation OTP + nouveau mot de passe. */
  @Post("forgot-password/confirm")
  confirmPasswordReset(@Body() dto: ForgotPasswordConfirmDto) {
    return this.authService.confirmPasswordReset(dto);
  }

  /**
   * Ancien flux (email+tel+newPassword sans OTP) — refusé.
   * Conservé pour renvoyer un message clair aux anciennes apps.
   */
  @Post("forgot-password")
  forgotPasswordLegacy() {
    return this.authService.rejectLegacyForgotPassword();
  }

  /** Désactive le compte de l'utilisateur connecté. */
  @Post("me/deactivate")
  @UseGuards(JwtAuthGuard)
  deactivate(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.deactivateAccount(user.userId);
  }

  @Get("me/adresses")
  @UseGuards(JwtAuthGuard)
  listAdresses(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.listAdresses(user.userId);
  }

  @Post("me/adresses")
  @UseGuards(JwtAuthGuard)
  addAdresse(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: CreateAdresseDto,
  ) {
    return this.authService.addAdresse(user.userId, dto);
  }

  @Patch("me/adresses/:id")
  @UseGuards(JwtAuthGuard)
  selectAdresse(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.authService.selectAdresse(user.userId, id);
  }

  /** Mise à jour du profil particulier du compte connecté. */
  @Patch("me/particulier")
  @UseGuards(JwtAuthGuard)
  updateParticulier(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: UpdateParticulierDto,
  ) {
    return this.authService.updateParticulierProfile(user.userId, dto);
  }

  /** Désactivé : un compte = un seul profil (créez un compte distinct). */
  @Post("me/become-prestataire")
  @UseGuards(JwtAuthGuard)
  becomePrestataire(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.becomePrestataire(user.userId);
  }

  /** Désactivé : un compte = un seul profil (créez un compte distinct). */
  @Post("me/become-particulier")
  @UseGuards(JwtAuthGuard)
  becomeParticulier(@CurrentUser() user: CurrentUserPayload) {
    return this.authService.becomeParticulier(user.userId);
  }
}
