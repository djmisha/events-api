import { describe, it } from "node:test";
import assert from "node:assert/strict";
import supabase from "../supabaseClient";
import { upsertEventsWithRelations } from "../normalizedDataBatch";
import { NormalizedEvent } from "../../types";

type QueryResult = {
  data: unknown;
  error: { message: string; code?: string } | null;
};

type LookupCall = {
  table: string;
  ids: string[];
};

type MockState = {
  lookups: LookupCall[];
  deletes: string[][];
  mappingWrites: Array<
    Array<{ event_id: number; artist_id: string; display_order: number }>
  >;
  failArtistLookup: boolean;
  artistLookupReturnsEmpty: boolean;
  failArtistInsert: boolean;
};

const originalFrom = supabase.from.bind(supabase);

let state: MockState;

function resetState(): void {
  state = {
    lookups: [],
    deletes: [],
    mappingWrites: [],
    failArtistLookup: false,
    artistLookupReturnsEmpty: false,
    failArtistInsert: false,
  };
}

function rowsFor(
  table: string,
  ids: string[]
): Array<{
  id: string;
  external_id: string;
}> {
  return ids.map((externalId) => ({
    id: `${table}:${externalId}`,
    external_id: externalId,
  }));
}

function installMock(): void {
  (supabase as unknown as { from: (table: string) => unknown }).from = (
    table: string
  ) => {
    const query: {
      op: string;
      ids: string[];
      payload: unknown;
    } = { op: "select", ids: [], payload: null };

    const finish = async (): Promise<QueryResult> => {
      if (query.op === "select") {
        state.lookups.push({ table, ids: [...query.ids] });
        if (table === "prtnr_artists" && state.failArtistLookup) {
          return {
            data: null,
            error: { message: "Bad Request", code: "400" },
          };
        }
        if (table === "prtnr_artists" && state.artistLookupReturnsEmpty) {
          return { data: [], error: null };
        }
        return { data: rowsFor(table, query.ids), error: null };
      }

      if (query.op === "insert") {
        if (table === "prtnr_artists" && state.failArtistInsert) {
          return {
            data: null,
            error: { message: "insert failed", code: "XX000" },
          };
        }
        const rows = (query.payload as Array<{ external_id: string }>) || [];
        return {
          data: rows.map((row) => ({
            id: `${table}:${row.external_id}`,
            external_id: row.external_id,
          })),
          error: null,
        };
      }

      if (query.op === "delete") {
        if (table === "prtnr_event_artists") {
          state.deletes.push(query.ids.map(String));
        }
        return { data: null, error: null };
      }

      if (query.op === "upsert") {
        if (table === "prtnr_event_artists") {
          state.mappingWrites.push(
            query.payload as Array<{
              event_id: number;
              artist_id: string;
              display_order: number;
            }>
          );
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {
      select() {
        if (query.op === "insert") {
          return finish();
        }
        query.op = "select";
        return builder;
      },
      insert(payload: unknown) {
        query.op = "insert";
        query.payload = payload;
        return builder;
      },
      upsert(payload: unknown) {
        query.op = "upsert";
        query.payload = payload;
        return finish();
      },
      delete() {
        query.op = "delete";
        return builder;
      },
      in(_column: string, ids: Array<string | number>) {
        query.ids = ids.map(String);
        if (query.op === "delete") {
          return finish();
        }
        return builder;
      },
      limit() {
        return finish();
      },
    };

    return builder;
  };
}

function restoreMock(): void {
  supabase.from = originalFrom;
}

function makeEvent(
  id: number,
  artists: Array<{ id: number; name: string }>,
  venueId = 1
): NormalizedEvent {
  return {
    id,
    source: "ticketmaster",
    name: `Event ${id}`,
    date: "2027-06-01",
    festivalind: false,
    livestreamind: false,
    electronicgenreind: false,
    othergenreind: false,
    createddate: "2027-01-02T00:00:00.000Z",
    location_id: 73,
    venue: { id: venueId, name: "The Venue" },
    artistlist: artists,
  };
}

async function withMock(run: () => Promise<void>): Promise<void> {
  resetState();
  installMock();
  try {
    await run();
  } finally {
    restoreMock();
  }
}

describe("normalized data batch artist linking", () => {
  it("chunks artist lookups of 1,000+ ids into requests of at most 100", async () => {
    await withMock(async () => {
      const events: NormalizedEvent[] = [];
      for (let index = 0; index < 1001; index += 1) {
        events.push(
          makeEvent(index + 1, [
            { id: 10_000 + index, name: `Artist ${index}` },
          ])
        );
      }

      const result = await upsertEventsWithRelations(events, "ticketmaster");

      assert.equal(result.success, 1001);
      const artistLookups = state.lookups.filter(
        (call) => call.table === "prtnr_artists"
      );
      assert.ok(artistLookups.length > 1);
      artistLookups.forEach((call) => {
        assert.ok(call.ids.length <= 100);
        assert.ok(call.ids.length > 0);
      });
      assert.equal(
        artistLookups.reduce((sum, call) => sum + call.ids.length, 0),
        1001
      );
    });
  });

  it("does not delete event-artist links when the artist lookup fails", async () => {
    await withMock(async () => {
      state.failArtistLookup = true;
      const events = [
        makeEvent(1, [
          { id: 11, name: "Headliner" },
          { id: 12, name: "Support" },
        ]),
      ];

      await assert.rejects(
        () => upsertEventsWithRelations(events, "ticketmaster"),
        (err: { message?: string }) => {
          assert.equal(err?.message, "Bad Request");
          return true;
        }
      );
      assert.equal(state.deletes.length, 0);
      assert.equal(state.mappingWrites.length, 0);
    });
  });

  it("does not delete existing links when artists fail to resolve", async () => {
    await withMock(async () => {
      state.artistLookupReturnsEmpty = true;
      state.failArtistInsert = true;
      const events = [makeEvent(1, [{ id: 11, name: "Headliner" }])];

      const result = await upsertEventsWithRelations(events, "ticketmaster");

      assert.equal(result.success, 1);
      assert.equal(state.deletes.length, 0);
      assert.equal(state.mappingWrites.length, 0);
    });
  });

  it("still replaces links when a batch has no artists", async () => {
    await withMock(async () => {
      const events = [makeEvent(1, [])];

      const result = await upsertEventsWithRelations(events, "ticketmaster");

      assert.equal(result.success, 1);
      assert.equal(state.deletes.length, 1);
      assert.deepEqual(state.deletes[0], ["1"]);
      assert.equal(state.mappingWrites.length, 0);
    });
  });

  it("writes one link per artist with display_order starting at 0", async () => {
    await withMock(async () => {
      const events = [
        makeEvent(1, [
          { id: 11, name: "Headliner" },
          { id: 12, name: "Support" },
        ]),
      ];

      const result = await upsertEventsWithRelations(events, "ticketmaster");

      assert.equal(result.success, 1);
      assert.equal(state.deletes.length, 1);
      assert.equal(state.mappingWrites.length, 1);
      assert.deepEqual(state.mappingWrites[0], [
        {
          event_id: 1,
          artist_id: "prtnr_artists:ticketmaster:11",
          display_order: 0,
        },
        {
          event_id: 1,
          artist_id: "prtnr_artists:ticketmaster:12",
          display_order: 1,
        },
      ]);
    });
  });
});
