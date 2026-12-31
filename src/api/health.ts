import * as Sentry from "@sentry/node";
import express, { Request, Response } from "express";
import supabase from "../services/supabaseClient";
import logger from "../services/logger";

const router = express.Router();

interface HealthCheck {
  status: "OK" | "DEGRADED" | "ERROR";
  timestamp: string;
  uptime: number;
  environment: string;
  services: {
    database?: "OK" | "ERROR";
  };
}

router.get("/live", (req: Request, res: Response) => {
  res
    .set("Cache-Control", "no-store")
    .status(200)
    .json({
      status: "ok",
      uptime: process.uptime(),
      sha: process.env.BUILD_SHA || null,
    });
});

router.get("/", async (req: Request, res: Response) => {
  const healthCheck: HealthCheck = {
    status: "OK",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || "development",
    services: {},
  };

  try {
    // Check Supabase connection
    const { error } = await supabase
      .from("prtnr_events")
      .select("count")
      .limit(1);
    healthCheck.services.database = error ? "ERROR" : "OK";
    if (error) {
      healthCheck.status = "DEGRADED";
      Sentry.captureException(error);
      logger.error({ err: error }, "Database health check failed:");
    }
  } catch (error) {
    healthCheck.services.database = "ERROR";
    healthCheck.status = "DEGRADED";
    Sentry.captureException(error);
    logger.error({ err: error }, "Database health check failed:");
  }

  const statusCode = healthCheck.status === "OK" ? 200 : 503;
  res.status(statusCode).json(healthCheck);
});

export default router;
