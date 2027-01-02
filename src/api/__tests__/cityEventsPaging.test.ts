import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { EventWithGenres } from "../../types";
import logger from "../../services/logger";
import { loadAllCityRows, trimCityEvent } from "../events";

const PAGE_SIZE = 1000;
const MAX_CITY_ROWS = 5000;

type RangeCall = {
  from: number;
  to: number;
  orders: string[];
};

type FakePage = {
  data?: any[] | null;
  error?: { message: string } | null;
  delayMs?: number;
};

function makeRows(count: number, startId = 1): Array<{ id: number }> {
  return Array.from({ length: count }, (_, index) => ({ id: startId + index }));
}

function createFakeClient(pages: FakePage[]): {
  client: { from: (table: string) => any };
  calls: RangeCall[];
  maxInFlight: () => number;
} {
  const calls: RangeCall[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const client = {
    from() {
      const orders: string[] = [];
      const builder: any = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        gte() {
          return builder;
        },
        order(column: string) {
          orders.push(column);
          return builder;
        },
        async range(from: number, to: number) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          calls.push({ from, to, orders: [...orders] });
          const pageIndex = Math.floor(from / PAGE_SIZE);
          const page = pages[pageIndex] || { data: [] };
          if (page.delayMs) {
            await new Promise((resolve) => {
              setTimeout(resolve, page.delayMs);
            });
          }
          inFlight -= 1;
          if (page.error) {
            return { data: null, error: page.error };
          }
          return { data: page.data ?? [], error: null };
        },
      };
      return builder;
    },
  };

  return {
    client,
    calls,
    maxInFlight: () => maxInFlight,
  };
}

function sampleEvent(
  overrides: Partial<EventWithGenres> = {}
): EventWithGenres {
  return {
    id: 42,
    source: "ticketmaster",
    name: "Sample Show",
    venue: {
      id: "venue-1",
      name: "The Venue",
      address: "1 Main St",
      city: "Los Angeles",
      state: "California",
      canonical_id: "canon-1",
      slug: "the-venue",
      canonical_name: "The Venue",
      is_placeholder: false,
      latitude: 34.05,
      longitude: -118.25,
    },
    location_id: 73,
    date: "2027-03-13",
    starttime: "20:00:00",
    endtime: "23:00:00",
    end_date: "2027-03-14",
    price_min: 35,
    price_currency: "USD",
    ticket_status: "onsale",
    onsale_start: "2026-11-01T10:00:00Z",
    organizer_name: "Goldenvoice",
    link: "https://ticketmaster.example/event/42",
    image: "https://example.com/image.jpg",
    ages: "21+",
    festivalind: false,
    livestreamind: false,
    electronicgenreind: true,
    othergenreind: false,
    artistlist: [{ id: 7, name: "Artist One" }],
    createddate: "2026-01-01",
    genres: [{ name: "Dance/Electronic" } as any],
    primary_genre: { name: "Dance/Electronic" } as any,
    ...overrides,
  };
}

describe("loadAllCityRows", () => {
  it("pages sequentially past 1,000 rows and returns every row", async () => {
    const { client, calls, maxInFlight } = createFakeClient([
      { data: makeRows(PAGE_SIZE), delayMs: 20 },
      { data: makeRows(521, PAGE_SIZE + 1), delayMs: 5 },
    ]);

    const result = await loadAllCityRows(70, undefined, client);

    assert.equal(result.error, null);
    assert.equal(result.capped, false);
    assert.equal(result.rows.length, 1521);
    assert.equal(result.pages, 2);
    assert.deepEqual(
      calls.map((call) => [call.from, call.to]),
      [
        [0, 999],
        [1000, 1999],
      ]
    );
    assert.deepEqual(calls[0].orders, ["date", "id"]);
    assert.deepEqual(calls[1].orders, ["date", "id"]);
    assert.equal(maxInFlight(), 1);
  });

  it("makes one request when a city has fewer than 1,000 rows", async () => {
    const { client, calls } = createFakeClient([{ data: makeRows(599) }]);

    const result = await loadAllCityRows(81, undefined, client);

    assert.equal(result.rows.length, 599);
    assert.equal(result.pages, 1);
    assert.equal(result.capped, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      from: 0,
      to: 999,
      orders: ["date", "id"],
    });
  });

  it("requests a second page when the first page is exactly 1,000 rows", async () => {
    const { client, calls } = createFakeClient([
      { data: makeRows(PAGE_SIZE) },
      { data: [] },
    ]);

    const result = await loadAllCityRows(70, undefined, client);

    assert.equal(result.rows.length, 1000);
    assert.equal(result.capped, false);
    assert.equal(calls.length, 2);
  });

  it("stops at the 5,000-row safety cap and reports capped", async () => {
    const { client, calls } = createFakeClient(
      Array.from({ length: 6 }, (_, page) => ({
        data: makeRows(PAGE_SIZE, page * PAGE_SIZE + 1),
      }))
    );

    const warnings: unknown[][] = [];
    const warnMock = mock.method(logger, "warn", (...args: unknown[]) => {
      warnings.push(args);
    });

    try {
      const result = await loadAllCityRows(70, "new york city", client);

      assert.equal(result.rows.length, MAX_CITY_ROWS);
      assert.equal(result.capped, true);
      assert.equal(result.pages, 5);
      assert.equal(calls.length, 5);
      assert.deepEqual(calls[4], {
        from: 4000,
        to: 4999,
        orders: ["date", "id"],
      });
      assert.equal(warnings.length, 1);
      assert.deepEqual(warnings[0][0], {
        locationId: 70,
        city: "new york city",
        cap: MAX_CITY_ROWS,
      });
      assert.equal(
        warnings[0][1],
        "City events hit the paging safety cap; response is truncated"
      );
    } finally {
      warnMock.mock.restore();
    }
  });

  it("returns the error from a later page", async () => {
    const { client, calls } = createFakeClient([
      { data: makeRows(PAGE_SIZE) },
      { error: { message: "page 2 failed" } },
    ]);

    const result = await loadAllCityRows(70, undefined, client);

    assert.equal(result.rows.length, PAGE_SIZE);
    assert.equal(result.error?.message, "page 2 failed");
    assert.equal(result.capped, false);
    assert.equal(calls.length, 2);
  });
});

describe("trimCityEvent", () => {
  it("keeps every field the website needs", () => {
    const trimmed = trimCityEvent(sampleEvent({ livestreamind: true }));

    assert.equal(trimmed.id, 42);
    assert.equal(trimmed.source, "ticketmaster");
    assert.equal(trimmed.name, "Sample Show");
    assert.equal(trimmed.location_id, 73);
    assert.equal(trimmed.date, "2027-03-13");
    assert.equal(trimmed.starttime, "20:00:00");
    assert.equal(trimmed.endtime, "23:00:00");
    assert.equal(trimmed.end_date, "2027-03-14");
    assert.equal(trimmed.price_min, 35);
    assert.equal(trimmed.price_currency, "USD");
    assert.equal(trimmed.ticket_status, "onsale");
    assert.equal(trimmed.onsale_start, "2026-11-01T10:00:00Z");
    assert.equal(trimmed.organizer_name, "Goldenvoice");
    assert.equal(trimmed.link, "https://ticketmaster.example/event/42");
    assert.equal(trimmed.image, "https://example.com/image.jpg");
    assert.equal(trimmed.ages, "21+");
    assert.equal(trimmed.festivalind, false);
    assert.equal(trimmed.livestreamind, true);
    assert.equal(trimmed.electronicgenreind, true);
    assert.deepEqual(trimmed.artistlist, [{ id: 7, name: "Artist One" }]);
    assert.equal(trimmed.primary_genre?.name, "Dance/Electronic");
    assert.equal(trimmed.genres?.[0]?.name, "Dance/Electronic");
    assert.equal(trimmed.venue?.name, "The Venue");
    assert.equal(trimmed.venue?.address, "1 Main St");
    assert.equal(trimmed.venue?.city, "Los Angeles");
    assert.equal(trimmed.venue?.state, "California");
    assert.equal(trimmed.venue?.canonical_id, "canon-1");
    assert.equal(trimmed.venue?.slug, "the-venue");
    assert.equal(trimmed.venue?.canonical_name, "The Venue");
    assert.equal(trimmed.venue?.is_placeholder, false);
    assert.equal(trimmed.venue?.latitude, 34.05);
    assert.equal(trimmed.venue?.longitude, -118.25);
  });

  it("drops null and undefined fields, venue.id, and livestreamind when false", () => {
    const trimmed = trimCityEvent(
      sampleEvent({
        starttime: null,
        endtime: null,
        end_date: null,
        price_min: null,
        price_currency: null,
        ticket_status: null,
        onsale_start: null,
        organizer_name: null,
        ages: null,
        image: null,
        livestreamind: false,
        venue: {
          id: "venue-1",
          name: "The Venue",
          address: undefined,
          city: "Los Angeles",
          state: undefined,
        },
        primary_genre: null,
      })
    );
    const json = JSON.parse(JSON.stringify(trimmed));

    assert.equal("starttime" in json, false);
    assert.equal("endtime" in json, false);
    assert.equal("end_date" in json, false);
    assert.equal("price_min" in json, false);
    assert.equal("price_currency" in json, false);
    assert.equal("ticket_status" in json, false);
    assert.equal("onsale_start" in json, false);
    assert.equal("organizer_name" in json, false);
    assert.equal("ages" in json, false);
    assert.equal("image" in json, false);
    assert.equal("livestreamind" in json, false);
    assert.equal("primary_genre" in json, false);
    assert.equal("id" in json.venue, false);
    assert.equal("address" in json.venue, false);
    assert.equal("state" in json.venue, false);
    assert.equal(json.venue.name, "The Venue");
    assert.equal(json.venue.city, "Los Angeles");
    assert.equal(json.id, 42);
    assert.equal(json.ages, undefined);
    assert.equal(json.name, "Sample Show");
  });

  it("keeps empty-string names", () => {
    const trimmed = trimCityEvent(sampleEvent({ name: "" }));
    assert.equal(trimmed.name, "");
  });
});
