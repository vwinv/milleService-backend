import { Controller, Get, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "../auth/decorators/current-user.decorator.js";
import { PointsService } from "./points.service.js";

@Controller("points")
@UseGuards(JwtAuthGuard)
export class PointsController {
  constructor(private readonly points: PointsService) {}

  @Get("me")
  me(@CurrentUser() user: CurrentUserPayload) {
    return this.points.myAccount(user.userId);
  }

  @Get("filleuls")
  filleuls(@CurrentUser() user: CurrentUserPayload) {
    return this.points.listFilleuls(user.userId);
  }
}
