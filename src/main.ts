import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module.js";
import { ResponseInterceptor } from "./common/interceptors/response.interceptor.js";
import { HttpExceptionFilter } from "./common/filters/http-exception.filter.js";
import { requireJwtSecret } from "./config/require-jwt-secret.js";

// Fail-fast avant le boot Nest si le secret JWT est absent / placeholder.
requireJwtSecret();

/** Origines locales : le navigateur n’envoie ces `Origin` que depuis ta machine (backoffice Nuxt en dev sur :3000, etc.). */
const LOCAL_DEV_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://[::1]:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
  "http://[::1]:3001",
  "http://localhost:3011",
  "http://127.0.0.1:3011",
  "http://localhost:3020",
  "http://127.0.0.1:3020",
  "http://localhost:3030",
  "http://127.0.0.1:3030",
];

function resolveCorsOrigin(): boolean | string[] {
  const raw = process.env.CORS_ORIGINS?.trim();
  if (raw === "*") return true;
  if (raw)
    return raw
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean);
  if (process.env.NODE_ENV === "production") {
    return [
      "https://mille-services.com",
      "https://www.mille-services.com",
      ...LOCAL_DEV_ORIGINS,
    ];
  }
  return true;
}

async function bootstrap() {
  // rawBody requis pour vérifier la signature des webhooks Stripe.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableCors({
    origin: resolveCorsOrigin(),
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Accept",
      "Stripe-Signature",
      "X-Suivi-Token",
    ],
  });
  await app.listen(process.env.PORT ?? 3001);
}
bootstrap();
