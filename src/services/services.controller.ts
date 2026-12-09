import { Controller, Get, Param, Query } from "@nestjs/common";
import { ServicesService } from "./services.service.js";

@Controller("services")
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  @Get("populaires")
  findPopular(@Query("audience") audience?: string) {
    return this.servicesService.findPopular(audience);
  }

  @Get(":id/prestations")
  findPrestations(@Param("id") id: string, @Query("lang") lang?: string) {
    return this.servicesService.findPrestations(id, lang);
  }

  @Get()
  findAll(@Query("audience") audience?: string) {
    return this.servicesService.findAll(audience);
  }
}
