import { ArtistBioResponse, ArtistBioRow } from "../types";
import supabase from "./supabaseClient";
import logger from "./logger";
import {
  lookupArtistBioOnWikipedia,
  WikipediaLookupResult,
  WikipediaRateLimitError,
  WIKIPEDIA_LICENSE,
} from "./wikipediaBio";

export const MAX_QUEUE_SIZE = 50;
export const BASE_INTERVAL_MS = 5_000;
export const MAX_INTERVAL_MS = 60_000;
export const BASE_BACKOFF_MS = 60_000;
export const MAX_BACKOFF_MS = 15 * 60_000;
export const BIO_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface BioQueueJob {
  edmtrainId: number;
  artistName: string;
}

export interface ArtistBioQueueDeps {
  lookup: (artistName: string) => Promise<WikipediaLookupResult>;
  save: (job: BioQueueJob, result: WikipediaLookupResult) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

type ArtistBioReadRow = Pick<
  ArtistBioRow,
  "status" | "title" | "excerpt" | "source_url" | "license" | "fetched_at"
>;

export interface ArtistBioReadResult {
  data: ArtistBioReadRow | null;
  error: { message?: string } | null;
}

export interface ResolveArtistBioDeps {
  readBioRow: (edmtrainId: number) => Promise<ArtistBioReadResult>;
  enqueue: (edmtrainId: number, artistName: string) => boolean;
}

export function isBioStale(fetchedAtIso: string, nowMs = Date.now()): boolean {
  const ts = Date.parse(fetchedAtIso);
  if (Number.isNaN(ts)) return true;
  return nowMs - ts >= BIO_TTL_MS;
}

export class ArtistBioQueue {
  private queue: BioQueueJob[] = [];

  private inFlight = new Set<number>();

  private running = false;

  private intervalMs = BASE_INTERVAL_MS;

  private consecutiveRateLimits = 0;

  private lastLookupAt = 0;

  private readonly deps: ArtistBioQueueDeps;

  constructor(deps: ArtistBioQueueDeps) {
    this.deps = deps;
  }

  enqueue(edmtrainId: number, artistName: string): boolean {
    if (!artistName?.trim()) return false;
    if (this.inFlight.has(edmtrainId)) return false;
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      logger.debug(
        { edmtrainId, queueSize: this.queue.length },
        "Artist bio queue full; skipping"
      );
      return false;
    }

    this.inFlight.add(edmtrainId);
    this.queue.push({ edmtrainId, artistName: artistName.trim() });
    if (!this.running) {
      this.drain().catch((err) => {
        logger.error({ err }, "Artist bio queue drain failed");
      });
    }
    return true;
  }

  size(): number {
    return this.queue.length;
  }

  inFlightCount(): number {
    return this.inFlight.size;
  }

  currentIntervalMs(): number {
    return this.intervalMs;
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        try {
          if (this.lastLookupAt > 0) {
            const elapsed = this.deps.now() - this.lastLookupAt;
            if (elapsed < this.intervalMs) {
              await this.deps.sleep(this.intervalMs - elapsed);
            }
          }

          this.lastLookupAt = this.deps.now();
          const result = await this.deps.lookup(job.artistName);
          await this.deps.save(job, result);

          // Successful lookup: reset backoff and decay interval back to 5s.
          this.consecutiveRateLimits = 0;
          this.intervalMs = BASE_INTERVAL_MS;
        } catch (err) {
          if (err instanceof WikipediaRateLimitError) {
            this.consecutiveRateLimits += 1;
            const expBackoff = Math.min(
              MAX_BACKOFF_MS,
              BASE_BACKOFF_MS * 2 ** (this.consecutiveRateLimits - 1)
            );
            const waitMs = Math.min(
              MAX_BACKOFF_MS,
              Math.max(expBackoff, err.retryAfterMs ?? 0)
            );
            this.intervalMs = Math.min(MAX_INTERVAL_MS, this.intervalMs * 2);
            logger.warn(
              {
                edmtrainId: job.edmtrainId,
                waitMs,
                intervalMs: this.intervalMs,
              },
              "Wikipedia rate limited; backing off"
            );
            await this.deps.sleep(waitMs);
          } else {
            // Transient error: do NOT save no_match; leave DB untouched for retry.
            logger.warn(
              { err, edmtrainId: job.edmtrainId, artistName: job.artistName },
              "Wikipedia bio lookup failed transiently; not saving no_match"
            );
          }
        } finally {
          this.inFlight.delete(job.edmtrainId);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

async function saveArtistBio(
  job: BioQueueJob,
  result: WikipediaLookupResult
): Promise<void> {
  const nowIso = new Date().toISOString();
  const payload =
    result.status === "matched"
      ? {
          edmtrain_id: job.edmtrainId,
          artist_name: job.artistName,
          status: "matched" as const,
          title: result.title,
          excerpt: result.excerpt,
          source_url: result.sourceUrl,
          license: result.license,
          fetched_at: nowIso,
          updated_at: nowIso,
        }
      : {
          edmtrain_id: job.edmtrainId,
          artist_name: job.artistName,
          status: "no_match" as const,
          title: null,
          excerpt: null,
          source_url: null,
          license: WIKIPEDIA_LICENSE,
          fetched_at: nowIso,
          updated_at: nowIso,
        };

  const { error } = await supabase
    .from("artist_bios")
    .upsert(payload, { onConflict: "edmtrain_id" });
  if (error) throw error;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const defaultQueue = new ArtistBioQueue({
  lookup: (name) => lookupArtistBioOnWikipedia(name),
  save: saveArtistBio,
  sleep: sleepMs,
  now: () => Date.now(),
});

export function enqueueArtistBioLookup(
  edmtrainId: number,
  artistName: string
): boolean {
  try {
    return defaultQueue.enqueue(edmtrainId, artistName);
  } catch (err) {
    logger.warn(
      { err, edmtrainId, artistName },
      "Failed to enqueue artist bio lookup"
    );
    return false;
  }
}

async function readArtistBioRow(
  edmtrainId: number
): Promise<ArtistBioReadResult> {
  const { data, error } = await supabase
    .from("artist_bios")
    .select("status, title, excerpt, source_url, license, fetched_at")
    .eq("edmtrain_id", edmtrainId)
    .maybeSingle();
  return {
    data: (data as ArtistBioReadRow | null) ?? null,
    error: error ? { message: error.message } : null,
  };
}

/**
 * Load a saved artist bio for the artist endpoint.
 * Never throws: missing table, read errors, and enqueue failures all yield
 * `null` so GET /artist/:id can still return events immediately.
 */
export async function resolveArtistBioForResponse(
  edmtrainId: number,
  artistName: string,
  upcomingCount: number,
  deps: ResolveArtistBioDeps = {
    readBioRow: readArtistBioRow,
    enqueue: enqueueArtistBioLookup,
  }
): Promise<ArtistBioResponse | null> {
  if (upcomingCount <= 0) return null;

  try {
    const { data: bioRow, error: bioError } = await deps.readBioRow(edmtrainId);

    if (bioError) {
      logger.warn(
        { err: bioError, edmtrainId },
        "Failed to read artist_bios; returning bio: null"
      );
      return null;
    }

    let bio: ArtistBioResponse | null = null;
    if (bioRow?.status === "matched" && bioRow.excerpt && bioRow.source_url) {
      bio = {
        excerpt: bioRow.excerpt,
        title: bioRow.title || artistName,
        sourceUrl: bioRow.source_url,
        license: bioRow.license,
      };
    }
    if (!bioRow || isBioStale(bioRow.fetched_at)) {
      deps.enqueue(edmtrainId, artistName);
    }
    return bio;
  } catch (err) {
    logger.warn(
      { err, edmtrainId },
      "Failed to read artist_bios; returning bio: null"
    );
    return null;
  }
}
