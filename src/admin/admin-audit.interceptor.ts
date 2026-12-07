import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { from, Observable, switchMap, tap } from "rxjs";
import { AdminAuditService } from "./admin-audit.service.js";
import type { CurrentUserPayload } from "../auth/decorators/current-user.decorator.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AdminAuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<{
      method?: string;
      originalUrl?: string;
      url?: string;
      route?: { path?: string };
      params?: Record<string, string>;
      body?: unknown;
      query?: unknown;
      user?: CurrentUserPayload;
    }>();
    const method = String(req.method ?? "GET").toUpperCase();
    if (!MUTATING.has(method)) return next.handle();

    const path =
      req.originalUrl?.split("?")[0] ||
      req.url?.split("?")[0] ||
      req.route?.path ||
      "";

    // Ne pas journaliser la consultation de l’historique elle-même (GET only anyway).
    if (path.includes("/admin/historique")) return next.handle();

    const params = req.params ?? {};
    const target = this.audit.extractTarget(path, params);

    // Résoudre le nom AVANT la mutation (sinon un DELETE efface l’identité).
    return from(this.audit.resolveTargetName(target.targetType, target.targetId)).pipe(
      switchMap((targetName) => {
        const persist = (statusCode: number) => {
          const user = req.user;
          if (!user?.userId) return;

          void this.audit.log({
            actorUserId: user.userId,
            actorEmail: user.email,
            actorDisplayName: user.displayName ?? null,
            method,
            path,
            params,
            body: req.body ?? null,
            targetType: target.targetType,
            targetId: target.targetId,
            targetName,
            statusCode,
            meta: {
              params,
              query: req.query ?? {},
              body: req.body ?? null,
              targetName,
            },
          });
        };

        return next.handle().pipe(
          tap({
            next: () => {
              const res = http.getResponse<{ statusCode?: number }>();
              persist(res?.statusCode ?? 200);
            },
            error: (err: { status?: number; statusCode?: number }) => {
              persist(err?.statusCode ?? err?.status ?? 500);
            },
          }),
        );
      }),
    );
  }
}
