import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ArtistBioQueue,
  BASE_INTERVAL_MS,
  BioQueueJob,
  isBioStale,
  resolveArtistBioForResponse,
} from "../artistBioQueue";
import {
  WikipediaLookupResult,
  WikipediaRateLimitError,
  WikipediaTransientError,
} from "../wikipediaBio";

function delay(ms = 0): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForIdle(
  queue: ArtistBioQueue,
  timeoutMs = 2000
): Promise<void> {
  const start = Date.now();
  while (queue.size() > 0 || queue.inFlightCount() > 0) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("queue did not become idle");
    }
    await delay(5);
  }
}

function createQueue(overrides?: {
  lookup?: (artistName: string) => Promise<WikipediaLookupResult>;
  save?: (job: BioQueueJob, result: WikipediaLookupResult) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}) {
  const saved: Array<{ job: BioQueueJob; result: WikipediaLookupResult }> = [];
  const sleeps: number[] = [];
  let nowMs = 1_000_000;
  const queue = new ArtistBioQueue({
    lookup:
      overrides?.lookup ||
      (async () => ({ status: "no_match" }) as WikipediaLookupResult),
    save:
      overrides?.save ||
      (async (job, result) => {
        saved.push({ job, result });
      }),
    sleep:
      overrides?.sleep ||
      (async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      }),
    now: overrides?.now || (() => nowMs),
  });
  return {
    queue,
    saved,
    sleeps,
    getNow: () => nowMs,
    setNow: (value: number) => {
      nowMs = value;
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("artist bio queue", () => {
  it("caps the queue at 50 and drops overflow", async () => {
    let release: () => void = () => undefined;
    const hang = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { queue } = createQueue({
      lookup: async () => {
        await hang;
        return { status: "no_match" };
      },
    });

    const results: boolean[] = [];
    for (let i = 1; i <= 60; i += 1) {
      results.push(queue.enqueue(i, `Artist ${i}`));
    }

    assert.ok(queue.size() <= 50);
    assert.equal(results.filter(Boolean).length, 51);
    assert.equal(
      results.slice(51).every((ok) => ok === false),
      true
    );
    release();
    await waitForIdle(queue);
  });

  it("deduplicates the same edmtrainId while queued or in-flight", async () => {
    let lookups = 0;
    let release: () => void = () => undefined;
    const hang = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { queue } = createQueue({
      lookup: async () => {
        lookups += 1;
        await hang;
        return { status: "no_match" };
      },
    });

    assert.equal(queue.enqueue(1297, "ILLENIUM"), true);
    assert.equal(queue.enqueue(1297, "ILLENIUM"), false);
    await delay(10);
    assert.equal(queue.enqueue(1297, "ILLENIUM"), false);
    release();
    await waitForIdle(queue);
    assert.equal(lookups, 1);
  });

  it("runs lookups serially with at least 5s spacing", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    const lookupOrder: string[] = [];
    const { queue, sleeps, advance } = createQueue({
      lookup: async (name) => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        lookupOrder.push(name);
        concurrent -= 1;
        return { status: "no_match" };
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        advance(ms);
      },
    });

    queue.enqueue(1, "One");
    queue.enqueue(2, "Two");
    queue.enqueue(3, "Three");
    await waitForIdle(queue);

    assert.equal(maxConcurrent, 1);
    assert.deepEqual(lookupOrder, ["One", "Two", "Three"]);
    assert.equal(sleeps.length, 2);
    sleeps.forEach((ms) => {
      assert.ok(ms >= BASE_INTERVAL_MS);
    });
  });

  it("backs off on 429 / ratelimited, skips save, and resets after a clean lookup", async () => {
    let calls = 0;
    let releaseBackoff: () => void = () => undefined;
    const backoffGate = new Promise<void>((resolve) => {
      releaseBackoff = resolve;
    });
    const sleeps: number[] = [];
    const saved: Array<{ job: BioQueueJob; result: WikipediaLookupResult }> =
      [];
    let nowMs = 1_000_000;
    const queue = new ArtistBioQueue({
      lookup: async () => {
        calls += 1;
        if (calls === 1) {
          throw new WikipediaRateLimitError("rate limited", 90_000);
        }
        return { status: "no_match" };
      },
      save: async (job, result) => {
        saved.push({ job, result });
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
        if (ms >= 60_000) {
          await backoffGate;
        }
      },
      now: () => nowMs,
    });

    queue.enqueue(1, "One");
    queue.enqueue(2, "Two");

    const start = Date.now();
    while (sleeps.length === 0 && Date.now() - start < 1000) {
      await delay(5);
    }
    assert.equal(queue.currentIntervalMs(), 10_000);
    assert.equal(saved.length, 0);
    assert.ok(sleeps.includes(90_000));

    releaseBackoff();
    await waitForIdle(queue);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].job.edmtrainId, 2);
    assert.equal(queue.currentIntervalMs(), BASE_INTERVAL_MS);
  });

  it("does not save no_match after HTTP 503 or a network error", async () => {
    const saved: WikipediaLookupResult[] = [];
    const { queue } = createQueue({
      lookup: async (name) => {
        if (name === "FiveOhThree") {
          throw new WikipediaTransientError("Wikipedia HTTP 503", 503);
        }
        throw new WikipediaTransientError("network down");
      },
      save: async (_job, result) => {
        saved.push(result);
      },
    });

    queue.enqueue(1, "FiveOhThree");
    queue.enqueue(2, "Network");
    await waitForIdle(queue);
    assert.equal(saved.length, 0);
  });

  it("persists a no_match result with null excerpt and url", async () => {
    const { queue, saved } = createQueue({
      lookup: async () => ({ status: "no_match" }),
    });

    queue.enqueue(44, "Two Friends");
    await waitForIdle(queue);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].result.status, "no_match");
    assert.equal(saved[0].job.artistName, "Two Friends");
  });
});

describe("90-day staleness", () => {
  it("returns false for 89 days ago and true for 91 days ago", () => {
    const now = Date.parse("2026-12-31T00:00:00.000Z");
    const day = 24 * 60 * 60 * 1000;
    assert.equal(
      isBioStale(new Date(now - 89 * day).toISOString(), now),
      false
    );
    assert.equal(isBioStale(new Date(now - 91 * day).toISOString(), now), true);
  });
});

describe("artist_bios missing-table and read/write fallback", () => {
  it("returns bio: null and does not enqueue when the table is missing", async () => {
    let reads = 0;
    let enqueues = 0;
    const bio = await resolveArtistBioForResponse(1297, "ILLENIUM", 3, {
      readBioRow: async () => {
        reads += 1;
        return {
          data: null,
          error: {
            message:
              "Could not find the table 'public.artist_bios' in the schema cache",
          },
        };
      },
      enqueue: () => {
        enqueues += 1;
        return true;
      },
    });
    assert.equal(bio, null);
    assert.equal(reads, 1);
    assert.equal(enqueues, 0);
  });

  it("returns bio: null when the read throws", async () => {
    const bio = await resolveArtistBioForResponse(1297, "ILLENIUM", 2, {
      readBioRow: async () => {
        throw new Error("artist_bios read failed");
      },
      enqueue: () => true,
    });
    assert.equal(bio, null);
  });

  it("returns bio: null when enqueue throws after a missing row", async () => {
    const bio = await resolveArtistBioForResponse(1297, "ILLENIUM", 1, {
      readBioRow: async () => ({ data: null, error: null }),
      enqueue: () => {
        throw new Error("queue failed");
      },
    });
    assert.equal(bio, null);
  });

  it("does not read artist_bios or enqueue when there are no upcoming shows", async () => {
    let reads = 0;
    let enqueues = 0;
    const bio = await resolveArtistBioForResponse(1297, "ILLENIUM", 0, {
      readBioRow: async () => {
        reads += 1;
        return { data: null, error: null };
      },
      enqueue: () => {
        enqueues += 1;
        return true;
      },
    });
    assert.equal(bio, null);
    assert.equal(reads, 0);
    assert.equal(enqueues, 0);
  });

  it("returns a matched bio and requeues when the row is stale", async () => {
    let enqueues = 0;
    const staleFetchedAt = new Date(
      Date.now() - 91 * 24 * 60 * 60 * 1000
    ).toISOString();
    const bio = await resolveArtistBioForResponse(1297, "ILLENIUM", 4, {
      readBioRow: async () => ({
        data: {
          status: "matched",
          title: "Illenium",
          excerpt: "Nicholas D. Miller is an American DJ.",
          source_url: "https://en.wikipedia.org/wiki/Illenium",
          license: "CC BY-SA 4.0",
          fetched_at: staleFetchedAt,
        },
        error: null,
      }),
      enqueue: () => {
        enqueues += 1;
        return true;
      },
    });
    assert.deepEqual(bio, {
      excerpt: "Nicholas D. Miller is an American DJ.",
      title: "Illenium",
      sourceUrl: "https://en.wikipedia.org/wiki/Illenium",
      license: "CC BY-SA 4.0",
    });
    assert.equal(enqueues, 1);
  });

  it("does not fail the queue worker when save throws", async () => {
    const { queue } = createQueue({
      lookup: async () => ({
        status: "matched",
        title: "Illenium",
        excerpt: "Nicholas D. Miller is an American DJ.",
        sourceUrl: "https://en.wikipedia.org/wiki/Illenium",
        license: "CC BY-SA 4.0",
      }),
      save: async () => {
        throw new Error(
          "Could not find the table 'public.artist_bios' in the schema cache"
        );
      },
    });

    queue.enqueue(1297, "ILLENIUM");
    await waitForIdle(queue);
    assert.equal(queue.size(), 0);
    assert.equal(queue.inFlightCount(), 0);
  });
});
