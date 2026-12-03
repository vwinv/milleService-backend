import { Controller, Get, Param, Query } from "@nestjs/common";
import { ServicesService } from "./services.service.js";

@Controller("services")
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  @Get("populaires")
  findPopular() {
    return this.servicesService.findPopular();
  }

  @Get(":id/prestations")
  findPrestations(@Param("id") id: string, @Query("lang") lang?: string) {
    return this.servicesService.findPrestations(id, lang);
  }

  @Get()
  findAll() {
    return this.servicesService.findAll();
  }
}
