import dotenv from "dotenv";
import * as Sentry from "@sentry/node";

// Load .env before reading SENTRY_DSN so local development can enable Sentry.
dotenv.config();

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  enabled: Boolean(process.env.SENTRY_DSN),
  environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV,
  sendDefaultPii: false,
  tracesSampleRate: 0.1,
});
