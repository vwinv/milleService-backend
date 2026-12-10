import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { TouchpayService } from "./touchpay.service.js";
import { TouchpayController } from "./touchpay.controller.js";

@Module({
  imports: [PrismaModule],
  controllers: [TouchpayController],
  providers: [TouchpayService],
  exports: [TouchpayService],
})
export class TouchpayModule {}
