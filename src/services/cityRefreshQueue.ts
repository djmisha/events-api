import * as Sentry from "@sentry/node";
import { execute } from "../jobs/fetchPartnerData";
import logger from "./logger";

const MAX_QUEUE_SIZE = 150;
const FAILURE_BACKOFF_MS = 30 * 60 * 1000;
const MAX_BACKOFF_ENTRIES = 1000;
const REFRESH_TIMEOUT_MS = 5 * 60 * 1000;

interface RefreshJob {
  cityId: number;
  cityName: string;
}

const queue: RefreshJob[] = [];
// Covers both queued and running refreshes, keyed by numeric location ID.
const inFlight = new Set<number>();
const retryAfter = new Map<number, number>();
let running = false;

export function enqueueCityRefresh(cityId: number, cityName: string): void {
  if (inFlight.has(cityId)) return;

  const now = Date.now();
  const retry = retryAfter.get(cityId);
  if (retry !== undefined) {
    if (now < retry) return;
    retryAfter.delete(cityId);
  }

  if (queue.length >= MAX_QUEUE_SIZE) {
    logger.warn({ cityId }, "City refresh queue full; skipping");
    return;
  }

  inFlight.add(cityId);
  queue.push({ cityId, cityName });
  if (!running) {
    running = true;
    setImmediate(() => {
      drain().catch((err) => {
        Sentry.captureException(err);
      });
    });
  }
}

async function executeWithTimeout(
  cityId: number,
  cityName: string
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `City refresh timed out after ${REFRESH_TIMEOUT_MS}ms for ${cityName} (ID: ${cityId})`
        )
      );
    }, REFRESH_TIMEOUT_MS);
  });

  const job = execute(cityId, cityName);
  // The hung refresh cannot be cancelled; ignore a late settle so it cannot
  // become an unhandled rejection or re-enter the worker.
  job.then(
    () => undefined,
    () => undefined
  );

  try {
    await Promise.race([job, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function drain(): Promise<void> {
  try {
    while (queue.length > 0) {
      const job = queue.shift()!;
      try {
        await executeWithTimeout(job.cityId, job.cityName);
      } catch (error) {
        const now = Date.now();
        retryAfter.forEach((until, id) => {
          if (until <= now) retryAfter.delete(id);
        });
        if (retryAfter.size >= MAX_BACKOFF_ENTRIES) {
          const oldest = retryAfter.keys().next().value;
          if (oldest !== undefined) retryAfter.delete(oldest);
        }
        retryAfter.set(job.cityId, now + FAILURE_BACKOFF_MS);

        const safe = new Error(
          error instanceof Error ? error.message : String(error)
        );
        Sentry.captureException(safe);
        logger.error({ err: safe, cityId: job.cityId }, "City refresh failed");
      } finally {
        inFlight.delete(job.cityId);
      }
    }
  } finally {
    running = false;
  }
}
