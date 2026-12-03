import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrestationsService } from "./prestations.service.js";

/** Expire les demandes EN_ATTENTE sans réponse depuis 3 heures. */
@Injectable()
export class PrestationsExpirationService {
  private readonly logger = new Logger(PrestationsExpirationService.name);
  private running = false;

  constructor(private readonly prestations: PrestationsService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async handleCron() {
    if (this.running) return;
    this.running = true;
    try {
      const count = await this.prestations.expireStaleDemandes();
      if (count > 0) {
        this.logger.log(`${count} demande(s) expirée(s) (sans réponse > 3 h).`);
      }
    } catch (error) {
      this.logger.warn(
        `Échec expiration des demandes: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.running = false;
    }
  }
}
