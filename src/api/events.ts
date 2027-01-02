import * as Sentry from "@sentry/node";
import express, { Request, Response } from "express";
import supabase from "../services/supabaseClient";
import logger from "../services/logger";
import cacheControl from "../services/cacheControl";
import { enqueueCityRefresh } from "../services/cityRefreshQueue";
import { resolveArtistBioForResponse } from "../services/artistBioQueue";
import {
  ApiResponse,
  ArtistBioResponse,
  CanonicalVenueInfo,
  EventWithGenres,
} from "../types";
import {
  cityNameForLocationId,
  dedupeArtistEvents,
  processCityEvents,
  reconcileArtistEventsWithCityLists,
  resolveCityLocationId,
  sortEventsByDate,
} from "../utils/cityDedupe";

const router = express.Router();

const yesterdayUTC = (): string => {
  // Calculate the date for "yesterday" in UTC
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setUTCDate(today.getUTCDate() - 1); // Go back one day in UTC

  return yesterday.toISOString().split("T")[0]; // Format as YYYY-MM-DD
};

const EVENT_SELECT = `
        id,
        source,
        name,
        location_id,
        date,
        starttime,
        endtime,
        end_date,
        link,
        image,
        ages,
        festivalind,
        livestreamind,
        electronicgenreind,
        price_min,
        price_currency,
        ticket_status,
        onsale_start,
        organizer_name,
        prtnr_venues (
          id,
          name,
          address,
          city,
          state,
          latitude,
          longitude
        ),
        prtnr_event_genres (
          classification_primary,
          prtnr_genres (
            name
          )
        ),
        prtnr_event_artists (
          display_order,
          prtnr_artists (
            id,
            name
          )
        )
      `;

const venueKey = (venueId: string, locationId: number | string): string => {
  const location = Number(locationId);
  return `${venueId}:${location}`;
};

const loadCanonicalVenueMap = async (
  events: Array<{ prtnr_venues?: { id?: string } | null }>
): Promise<Map<string, CanonicalVenueInfo>> => {
  const map = new Map<string, CanonicalVenueInfo>();
  const venueIds = [
    ...new Set(
      events
        .map((event) => event.prtnr_venues?.id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  if (venueIds.length === 0) return map;

  const chunkSize = 150;
  for (let offset = 0; offset < venueIds.length; offset += chunkSize) {
    const chunk = venueIds.slice(offset, offset + chunkSize);
    try {
      const { data, error } = await supabase
        .from("prtnr_venue_canonical_map")
        .select(
          `
          venue_id,
          location_id,
          canonical_venues (
            id,
            slug,
            display_name,
            is_placeholder
          )
        `
        )
        .in("venue_id", chunk);
      if (error) {
        logger.warn({
          msg: "Canonical venue map unavailable",
          error: error.message,
        });
        return map;
      }
      (data || []).forEach((row: any) => {
        const canonicalRaw = row.canonical_venues;
        const canonical = Array.isArray(canonicalRaw)
          ? canonicalRaw[0]
          : canonicalRaw;
        if (!canonical?.id || !row.venue_id) return;
        map.set(venueKey(row.venue_id, row.location_id), {
          id: canonical.id,
          slug: canonical.slug,
          display_name: canonical.display_name,
          is_placeholder: Boolean(canonical.is_placeholder),
        });
      });
    } catch (error) {
      logger.warn({
        msg: "Canonical venue map unavailable",
        error: error instanceof Error ? error.message : String(error),
      });
      return map;
    }
  }
  return map;
};

const toEventWithGenres = (
  event: any,
  canonicalMap?: Map<string, CanonicalVenueInfo>
): EventWithGenres => {
  const eventGenres = event.prtnr_event_genres || [];
  const genres = eventGenres.map((eg: any) => eg.prtnr_genres).filter(Boolean);
  const primaryGenre =
    eventGenres.find((eg: any) => eg.classification_primary)?.prtnr_genres ||
    null;

  const venueRow = event.prtnr_venues;
  const canonical = venueRow
    ? canonicalMap?.get(venueKey(venueRow.id, event.location_id))
    : undefined;
  const venue = venueRow
    ? {
        id: venueRow.id,
        name: venueRow.name,
        address: venueRow.address || undefined,
        city: venueRow.city || undefined,
        state: venueRow.state || undefined,
        canonical_id: canonical?.id,
        slug: canonical?.slug,
        canonical_name: canonical?.display_name,
        is_placeholder: canonical?.is_placeholder ?? false,
        latitude: venueRow.latitude ?? undefined,
        longitude: venueRow.longitude ?? undefined,
      }
    : undefined;

  // Transform artistlist from joined data, sorted by display_order
  const artistlist = (event.prtnr_event_artists || [])
    .sort((a: any, b: any) => (a.display_order ?? 0) - (b.display_order ?? 0))
    .map((ea: any) => ea.prtnr_artists)
    .filter(Boolean)
    .map((artist: any) => ({
      id: artist.id,
      name: artist.name,
    }));

  // Remove the nested join tables and venue_id from the response
  const {
    prtnr_event_genres: _genres,
    prtnr_venues: _venues,
    prtnr_event_artists: _artists,
    venue_id: _venueId,
    ...eventData
  } = event;

  return {
    ...eventData,
    venue,
    artistlist,
    genres,
    primary_genre: primaryGenre,
  };
};

const PLACEHOLDER_ARTIST_NAMES = new Set([
  "tba",
  "tbd",
  "special guest",
  "special guests",
  "secret guest",
  "surprise guest",
  "surprise guests",
  "various",
  "various artists",
]);

function normalizeArtistName(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase();
}

// ticketmaster: artist rows whose lower(trim(name)) equals the EDM Train artist's.
const findTicketmasterArtistIds = async (
  name: string | null
): Promise<string[]> => {
  const key = normalizeArtistName(name);
  if (!/[\p{L}\p{N}]/u.test(key) || PLACEHOLDER_ARTIST_NAMES.has(key)) {
    return [];
  }

  const pattern = (name ?? "").trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  const { data, error } = await supabase
    .from("prtnr_artists")
    .select("id, name")
    .like("external_id", "ticketmaster:%")
    .ilike("name", pattern);
  if (error) throw error;

  return (data || [])
    .filter((row: any) => normalizeArtistName(row.name) === key)
    .map((row: any) => row.id);
};

const PAGE_SIZE = 1000;
// Safety cap: 5 pages. The largest city today is about 1,521 upcoming rows.
const MAX_CITY_ROWS = 5000;

const isVisibleEvent = (event: any): boolean => {
  const hasArtists = (event.prtnr_event_artists?.length ?? 0) > 0;
  return hasArtists || !!event.name?.trim();
};

type CityRowsClient = {
  from: (table: string) => any;
};

type CityRowsResult = {
  rows: any[];
  error: any;
  capped: boolean;
  pages: number;
};

/**
 * Load every upcoming city row. PostgREST returns at most 1,000 rows per
 * request, so page sequentially with a total order (date, then id).
 */
export const loadAllCityRows = async (
  locationId: number,
  city?: string,
  client: CityRowsClient = supabase
): Promise<CityRowsResult> => {
  const rows: any[] = [];
  let pages = 0;
  for (let from = 0; from < MAX_CITY_ROWS; from += PAGE_SIZE) {
    const { data, error } = await client
      .from("prtnr_events")
      .select(EVENT_SELECT)
      .eq("location_id", locationId)
      .gte("date", yesterdayUTC()) // Include events from yesterday onwards
      .order("date", { ascending: true })
      .order("id", { ascending: true }) // total order so pages never skip or repeat rows
      .range(from, from + PAGE_SIZE - 1);
    pages += 1;
    if (error) {
      return {
        rows,
        error,
        capped: false,
        pages,
      };
    }
    const page = data || [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) {
      return {
        rows,
        error: null,
        capped: false,
        pages,
      };
    }
  }
  logger.warn(
    { locationId, city, cap: MAX_CITY_ROWS },
    "City events hit the paging safety cap; response is truncated"
  );
  return {
    rows,
    error: null,
    capped: true,
    pages,
  };
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const dropNullish = (value: unknown): unknown => {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value
      .map((item) => dropNullish(item))
      .filter((item) => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    Object.entries(value).forEach(([key, nested]) => {
      const cleaned = dropNullish(nested);
      if (cleaned !== undefined) out[key] = cleaned;
    });
    return out;
  }
  return value;
};

/**
 * City-route payload trim. Keep every field the website reads; drop nulls,
 * venue.id, and livestreamind when false. Empty strings stay.
 */
export const trimCityEvent = (event: EventWithGenres): EventWithGenres => {
  const trimmed = dropNullish(event) as Record<string, unknown>;
  if (trimmed.venue && isPlainObject(trimmed.venue)) {
    const { id: _venueId, ...venueWithoutId } = trimmed.venue;
    trimmed.venue = venueWithoutId;
  }
  if (trimmed.livestreamind === false) {
    delete trimmed.livestreamind;
  }
  return trimmed as unknown as EventWithGenres;
};

type CityDatePair = { locationId: number; date: string };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Unique (resolved city, date) pairs from the artist's visible events.
// Same resolveCityLocationId as locationIds so reconciliation looks up the
// same city keys. Skip unresolved cities and dates that are not YYYY-MM-DD.
const cityDatePairsFromEvents = (events: any[]): CityDatePair[] => {
  const pairKeys = new Set<string>();
  const pairs: CityDatePair[] = [];
  events.forEach((event: any) => {
    const locationId = resolveCityLocationId({
      date: event.date,
      location_id: event.location_id,
      venue: { city: event.prtnr_venues?.city },
    });
    const date = typeof event.date === "string" ? event.date.split("T")[0] : "";
    if (locationId == null || !DATE_ONLY.test(date)) return;
    const key = `${locationId}|${date}`;
    if (pairKeys.has(key)) return;
    pairKeys.add(key);
    pairs.push({ locationId, date });
  });
  return pairs;
};

const pairOrFilter = (pairs: CityDatePair[]): string => {
  const filter = pairs
    .map((p) => `and(location_id.eq.${p.locationId},date.eq.${p.date})`)
    .join(",");
  return filter;
};

// Keep each PostgREST `.or()` under typical URL limits while still matching
// exact (location_id, date) pairs.
const PAIR_OR_CHUNK_SIZE = 40;

// Only city rows on the artist's own (city, date) pairs. Every dedupe and
// reconcile comparison requires an exact date match, so other dates can't
// change the result. Page past Supabase's 1,000-row default.
const loadCityEventsForPairs = async (
  pairs: CityDatePair[]
): Promise<any[]> => {
  if (pairs.length === 0) return [];

  const rows: any[] = [];
  for (let offset = 0; offset < pairs.length; offset += PAIR_OR_CHUNK_SIZE) {
    const chunk = pairs.slice(offset, offset + PAIR_OR_CHUNK_SIZE);
    const orFilter = pairOrFilter(chunk);
    let from = 0;
    let hasMore = true;
    while (hasMore) {
      const { data, error } = await supabase
        .from("prtnr_events")
        .select(EVENT_SELECT)
        .or(orFilter)
        .gte("date", yesterdayUTC())
        .order("date")
        .order("id")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;
      const page = data || [];
      rows.push(...page);
      hasMore = page.length === PAGE_SIZE;
      from += PAGE_SIZE;
    }
  }
  return rows;
};

/**
 * GET /api/v1/events/artist/:edmtrainId
 * Upcoming events (from yesterday UTC) for one EDM Train artist id, read from our DB.
 * Ticketmaster events for the same artist name are included.
 * Returns canonical city-list rows (same survivors the city pages keep after
 * cross-source dedupe). Same per-event shape as the city route. No Cache-Control
 * header and no background refresh; the web caches it for 6 h like city data
 * (utils/getEvents.server.ts).
 */
router.get("/artist/:edmtrainId", async (req: Request, res: Response) => {
  const { edmtrainId } = req.params;
  const numericId = parseInt(edmtrainId, 10);
  if (Number.isNaN(numericId)) {
    return res.status(400).json({
      error: "Invalid ID parameter",
      message: "ID must be a numeric value",
      provided: edmtrainId,
    });
  }

  const empty = {
    source: "database",
    id: numericId,
    count: 0,
    data: [],
    bio: null as ArtistBioResponse | null,
  };

  try {
    const { data: artist, error: artistError } = await supabase
      .from("prtnr_artists")
      .select("id, name")
      .eq("external_id", `edmtrain:${numericId}`)
      .maybeSingle();
    if (artistError) throw artistError;
    if (!artist) return res.json(empty);

    const { data: links, error: linkError } = await supabase
      .from("prtnr_event_artists")
      .select("event_id")
      .eq("artist_id", artist.id);
    if (linkError) throw linkError;
    const eventIds = new Set<number>(
      (links || []).map((link: any) => link.event_id)
    );

    const tmArtistIds = await findTicketmasterArtistIds(artist.name);
    if (tmArtistIds.length > 0) {
      const { data: tmLinks, error: tmLinkError } = await supabase
        .from("prtnr_event_artists")
        .select("event_id")
        .in("artist_id", tmArtistIds);
      if (tmLinkError) throw tmLinkError;
      (tmLinks || []).forEach((link: any) => eventIds.add(link.event_id));
    }
    if (eventIds.size === 0) return res.json(empty);

    const { data: events, error } = await supabase
      .from("prtnr_events")
      .select(EVENT_SELECT)
      .in("id", [...eventIds])
      .gte("date", yesterdayUTC())
      .order("date", { ascending: true });
    if (error) throw error;

    const visibleArtistEvents = ((events || []) as any[]).filter(
      isVisibleEvent
    );
    if (visibleArtistEvents.length === 0) return res.json(empty);

    const locationIds = [
      ...new Set(
        visibleArtistEvents
          .map((event: any) => {
            const locationId = resolveCityLocationId({
              date: event.date,
              location_id: event.location_id,
              venue: { city: event.prtnr_venues?.city },
            });
            return locationId;
          })
          .filter((id): id is number => id != null)
      ),
    ];

    const pairs = cityDatePairsFromEvents(visibleArtistEvents);

    const cityRows =
      pairs.length > 0
        ? (await loadCityEventsForPairs(pairs)).filter(isVisibleEvent)
        : [];

    const canonicalMap = await loadCanonicalVenueMap([
      ...visibleArtistEvents,
      ...cityRows,
    ]);
    const artistEvents = visibleArtistEvents.map((event) => {
      const shaped = toEventWithGenres(event, canonicalMap);
      return shaped;
    });
    const cityEvents = cityRows.map((event) => {
      const shaped = toEventWithGenres(event, canonicalMap);
      return shaped;
    });

    const eventsByLocation = new Map<number, EventWithGenres[]>();
    cityEvents.forEach((event) => {
      const locationId = Number(event.location_id);
      const list = eventsByLocation.get(locationId) || [];
      list.push(event);
      eventsByLocation.set(locationId, list);
    });

    const cityLists = new Map<number, EventWithGenres[] | null>();
    locationIds.forEach((locationId) => {
      const city = cityNameForLocationId(locationId);
      if (!city) {
        cityLists.set(locationId, null);
        return;
      }
      cityLists.set(
        locationId,
        processCityEvents(eventsByLocation.get(locationId) || [], city)
      );
    });

    const deduped = dedupeArtistEvents(artistEvents);
    const data = sortEventsByDate(
      reconcileArtistEventsWithCityLists(deduped, cityLists)
    );

    // Bio lookup is best-effort: missing table / read / enqueue failures
    // return bio: null and never fail or delay Wikipedia work on this path.
    const bio = await resolveArtistBioForResponse(
      numericId,
      artist.name,
      data.length
    );

    return res.json({
      source: "database",
      id: numericId,
      count: data.length,
      data,
      bio,
    });
  } catch (error) {
    Sentry.captureException(error);
    logger.error({
      msg: "Artist events endpoint error",
      edmtrainId: numericId,
      error: error instanceof Error ? error.message : String(error),
    });
    return res.status(500).json({
      error: "Database error",
      message: "Failed to fetch artist events from database",
    });
  }
});

router.get("/:id/:city", async (req: Request, res: Response) => {
  try {
    const { id, city } = req.params;

    if (!id || !city) {
      return res.status(400).json({
        error: "Missing required parameters: id and city",
        message: "Please provide both ID and city in the URL path",
        example: "/api/v1/events/123/chicago",
      });
    }

    const numericId = parseInt(id, 10);
    if (Number.isNaN(numericId)) {
      return res.status(400).json({
        error: "Invalid ID parameter",
        message: "ID must be a numeric value",
        provided: id,
      });
    }

    // Check cache status
    const cacheStatus = await cacheControl.getCacheStatus(numericId);

    // Always fetch current data from database first with joins for genres, venues, and artists.
    // PostgREST returns at most 1,000 rows per request, so page until a short page.
    const { rows: events, error } = await loadAllCityRows(numericId, city);

    if (error) {
      Sentry.captureException(error);
      logger.error({ err: error }, `Database query failed for ${city}:`);
      return res.status(500).json({
        error: "Database error",
        message: "Failed to fetch events from database",
      });
    }

    // If cache is stale, queue one background refresh per city
    if (cacheStatus === "stale") {
      enqueueCityRefresh(numericId, city);
    }

    // Keep events that have no artist links (club nights, festivals), but drop
    // junk rows that have neither artists nor a name.
    const visibleEvents = ((events || []) as any[]).filter(isVisibleEvent);

    const canonicalMap = await loadCanonicalVenueMap(visibleEvents);
    const eventsWithGenres: EventWithGenres[] = visibleEvents.map((event) => {
      const shaped = toEventWithGenres(event, canonicalMap);
      return trimCityEvent(shaped);
    });

    const response: ApiResponse<EventWithGenres[]> = {
      source: "database",
      id: numericId,
      city,
      cacheStatus,
      count: eventsWithGenres?.length || 0,
      data: eventsWithGenres || [],
    };

    return res.json(response);
  } catch (error) {
    Sentry.captureException(error);
    logger.error({
      msg: "Events endpoint error",
      error: error instanceof Error ? error.message : String(error),
    });
    return res.status(500).json({
      error: "Internal server error",
      message: "An unexpected error occurred",
    });
  }
});

export default router;
