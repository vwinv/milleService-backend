import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { SamirPayService } from "./samirpay.service.js";
import { SamirPayController } from "./samirpay.controller.js";

@Module({
  imports: [PrismaModule],
  controllers: [SamirPayController],
  providers: [SamirPayService],
  exports: [SamirPayService],
})
export class SamirPayModule {}
