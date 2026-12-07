import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { AdminAuditService } from "./admin-audit.service.js";
import { AdminAuditInterceptor } from "./admin-audit.interceptor.js";

@Module({
  imports: [PrismaModule],
  providers: [AdminAuditService, AdminAuditInterceptor],
  exports: [AdminAuditService, AdminAuditInterceptor],
})
export class AdminAuditModule {}
