/**
 * City-list and artist-page dedupe ported from grooverooster-web:
 * app/api/sdhm/[...params]/route.ts, utils/crossSourceDedupe.ts, and
 * utils/getArtistEvents.server.ts. Links are never rewritten.
 */

export interface DedupeEvent {
  id?: string | number;
  date: string;
  name?: string;
  venue?: { name?: string; city?: string; state?: string };
  artistlist?: Array<{ name: string }>;
  artistList?: Array<{ name: string }>;
  source?: string;
  eventSource?: string;
  location_id?: number | string | null;
}

const sourceOf = (e: DedupeEvent) => e.source || e.eventSource;

export const isTicketmaster = (e: DedupeEvent) => {
  const ticketmaster = sourceOf(e) === "ticketmaster";
  return ticketmaster;
};

export const isEdmTrain = (e: DedupeEvent) => sourceOf(e) === "edmtrain";

/**
 * Calculate similarity between two strings using Levenshtein distance
 * @param {string} str1 - First string
 * @param {string} str2 - Second string
 * @param {string} city - City name for venue normalization
 * @returns {number} - Similarity score between 0 and 1
 */
export const calculateVenueSimilarity = (
  str1: string,
  str2: string,
  city: string = ""
): number => {
  if (!str1 || !str2) return 0;

  // Normalize strings: lowercase, remove extra spaces, common words
  const normalize = (str: string): string => {
    const cityPattern = city ? `|${city.toLowerCase()}` : "";
    const regex = new RegExp(
      `\\b(nightclub|club|theater|theatre|venue${cityPattern})\\b`,
      "g"
    );

    return str
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(regex, "")
      .replace(/\s+/g, " ")
      .trim();
  };

  const normalizedStr1 = normalize(str1);
  const normalizedStr2 = normalize(str2);

  // If one string contains the other after normalization, they're very similar
  if (
    normalizedStr1.includes(normalizedStr2) ||
    normalizedStr2.includes(normalizedStr1)
  ) {
    return 0.9;
  }

  // Calculate Levenshtein distance
  const matrix: number[][] = [];
  const len1 = normalizedStr1.length;
  const len2 = normalizedStr2.length;

  if (len1 === 0) return len2 === 0 ? 1 : 0;
  if (len2 === 0) return 0;

  // Initialize matrix
  for (let i = 0; i <= len1; i += 1) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= len2; j += 1) {
    matrix[0][j] = j;
  }

  // Fill matrix
  for (let i = 1; i <= len1; i += 1) {
    for (let j = 1; j <= len2; j += 1) {
      const cost = normalizedStr1[i - 1] === normalizedStr2[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1, // deletion
        matrix[i][j - 1] + 1, // insertion
        matrix[i - 1][j - 1] + cost // substitution
      );
    }
  }

  // Convert distance to similarity (0-1 scale)
  const maxLength = Math.max(len1, len2);
  return maxLength === 0 ? 1 : (maxLength - matrix[len1][len2]) / maxLength;
};

// Same normalization as calculateVenueSimilarity (route.ts historically).
export const normalizeVenue = (str: string, city: string): string => {
  const cityPattern = city ? `|${city.toLowerCase()}` : "";
  const regex = new RegExp(
    `\\b(nightclub|club|theater|theatre|venue${cityPattern})\\b`,
    "g"
  );
  return str
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(regex, "")
    .replace(/\s+/g, " ")
    .trim();
};

const ascii = (s?: string) => {
  const normalized = (s || "")
    .replace(/[łŁ]/g, "l")
    .replace(/[øØ]/g, "o")
    .replace(/[đĐ]/g, "d")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return normalized;
};

const normKey = (s?: string) => ascii(s).replace(/[^a-z0-9]/g, "");

const GENERIC = new Set([
  "the",
  "and",
  "with",
  "at",
  "of",
  "a",
  "an",
  "nightclub",
  "club",
  "theater",
  "theatre",
  "venue",
  "live",
  "presents",
]);

const words = (s?: string) => {
  const tokens = ascii(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens;
};

// Venue tokens minus generic words, the page city, and each venue's own city/state.
export const venueTokens = (
  venue: DedupeEvent["venue"],
  cityWords: Set<string>
): Set<string> => {
  const local = new Set([...words(venue?.city), ...words(venue?.state)]);
  return new Set(
    ascii(venue?.name)
      .replace(/['’`]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t && !GENERIC.has(t) && !cityWords.has(t) && !local.has(t))
  );
};

const tokenMatch = (t: string, u: string) => {
  if (t === u) return t.length >= 3;
  return (
    Math.min(t.length, u.length) >= 5 && (t.startsWith(u) || u.startsWith(t))
  );
};

const artistsOf = (e: DedupeEvent) => {
  const names = (e.artistlist || e.artistList || [])
    .map((a) => normKey(a.name))
    .filter(Boolean);
  return names;
};

// Signal 1: shared artist, artist name inside the other title, or matching titles.
export const hasShowSignal = (a: DedupeEvent, b: DedupeEvent): boolean => {
  const aa = artistsOf(a);
  const bb = artistsOf(b);
  if (aa.some((x) => bb.includes(x))) return true;
  const ta = normKey(a.name);
  const tb = normKey(b.name);
  if (aa.some((x) => x.length >= 5 && tb.includes(x))) return true;
  if (bb.some((x) => x.length >= 5 && ta.includes(x))) return true;
  if (
    ta &&
    tb &&
    (ta === tb ||
      (Math.min(ta.length, tb.length) >= 8 &&
        (ta.includes(tb) || tb.includes(ta))))
  ) {
    return true;
  }
  if (ta.length >= 5 && bb.join("|").includes(ta)) return true;
  if (tb.length >= 5 && aa.join("|").includes(tb)) return true;
  return false;
};

// Signal 2: venue. currentVenueMatch is the route's existing venue test (with the empty guard).
export const hasVenueSignal = (
  a: DedupeEvent,
  b: DedupeEvent,
  cityWords: Set<string>,
  currentVenueMatch: (left: DedupeEvent, right: DedupeEvent) => boolean
): boolean => {
  if (currentVenueMatch(a, b)) return true;
  const ta = venueTokens(a.venue, cityWords);
  const tb = venueTokens(b.venue, cityWords);
  return (
    ta.size > 0 &&
    tb.size > 0 &&
    [...ta].some((t) => [...tb].some((u) => tokenMatch(t, u)))
  );
};

// Pass 2: drop every EDM Train row that matches ANY Ticketmaster row on the same exact date,
// with both signals. Never drops or rewrites Ticketmaster rows. Never edits a link.
export const dropEdmTrainDuplicatesOfTicketmaster = <T extends DedupeEvent>(
  kept: T[],
  allEvents: T[],
  cityWords: Set<string>,
  currentVenueMatch: (a: DedupeEvent, b: DedupeEvent) => boolean
): T[] => {
  const tmRows = allEvents.filter(isTicketmaster);
  if (tmRows.length === 0) return kept;
  return kept.filter((e) => {
    if (!isEdmTrain(e)) return true;
    return !tmRows.some((tm) => {
      const duplicate =
        tm.date === e.date &&
        hasShowSignal(e, tm) &&
        hasVenueSignal(e, tm, cityWords, currentVenueMatch);
      return duplicate;
    });
  });
};

export const cityWordsOf = (
  ...parts: Array<string | undefined | null>
): Set<string> => new Set(parts.flatMap((p) => words(p ?? "")));

// Existing venue test, plus the empty-cleaned-name guard:
// if either cleaned venue name is empty, only an exact name match counts.
export const isSameVenue = (
  e: DedupeEvent,
  event: DedupeEvent,
  city: string
): boolean => {
  if (!e.venue?.name || !event.venue?.name) return false;
  if (e.venue.name.toLowerCase() === event.venue.name.toLowerCase()) {
    return true;
  }
  if (
    !normalizeVenue(e.venue.name, city) ||
    !normalizeVenue(event.venue.name, city)
  ) {
    return false;
  }
  return calculateVenueSimilarity(e.venue.name, event.venue.name, city) >= 0.8;
};

/**
 * Remove duplicate events based on date and venue similarity, then drop EDM Train
 * rows that duplicate any Ticketmaster row on the same exact date.
 */
export const removeDuplicateEvents = <T extends DedupeEvent>(
  events: T[],
  city = ""
): T[] => {
  // Pass 1: unchanged logic (same-source dedupe and first-match Ticketmaster replacement),
  // except for the empty-venue guard inside isSameVenue.
  const acc = events.reduce((accepted: T[], event: T) => {
    const duplicateIndex = accepted.findIndex(
      (e: T) => e.date === event.date && isSameVenue(e, event, city)
    );
    if (duplicateIndex !== -1) {
      const eventSource = event.source || event.eventSource;
      if (eventSource === "ticketmaster") {
        const next = accepted.slice();
        next[duplicateIndex] = event;
        return next;
      }
      return accepted;
    }
    return accepted.concat(event);
  }, []);

  // Pass 2: cross-source only. Remove EDM Train rows that duplicate any Ticketmaster row.
  const cityWords = cityWordsOf(city);
  return dropEdmTrainDuplicatesOfTicketmaster(
    acc,
    events,
    cityWords,
    (left, right) => {
      const same = isSameVenue(left as T, right as T, city);
      return same;
    }
  );
};

/**
 * Sort events by date (earliest first)
 */
export const sortEventsByDate = <T extends DedupeEvent>(events: T[]): T[] => {
  const sorted = events.sort((a: T, b: T) => {
    // Handle cases where date might be null or undefined
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1; // Put events without dates at the end
    if (!b.date) return -1; // Put events without dates at the end

    // Convert dates to Date objects for comparison
    const dateA = new Date(a.date);
    const dateB = new Date(b.date);

    // Sort in ascending order (earliest first)
    return dateA.getTime() - dateB.getTime();
  });
  return sorted;
};

/**
 * Format TicketMaster events with event name as artist if no artists found
 */
const formatTicketMasterEventName = <T extends DedupeEvent>(
  events: T[]
): T[] => {
  const formatted = events.map((event: T) => {
    if (
      event.source === "ticketmaster" &&
      event.artistlist &&
      event.artistlist.length === 0 &&
      event.name
    ) {
      return {
        ...event,
        artistlist: [{ name: event.name }],
        name: "",
      };
    }

    return event;
  });
  return formatted;
};

// Function to handle EDM Train events with no artists
const formatEDMTrainEvents = <T extends DedupeEvent>(events: T[]): T[] => {
  const formatted = events.map((event: T) => {
    if (
      event.source === "edmtrain" &&
      event.name &&
      event.artistlist &&
      event.artistlist.length === 0
    ) {
      // Puts the event name as the artist if no match found
      return {
        ...event,
        artistlist: [{ name: event.name }],
        name: "",
      };
    }
    return event;
  });
  return formatted;
};

/**
 * City-list pipeline used by grooverooster-web processSDHMEvents, minus the
 * client-only formattedDate/isVisible fields. Past-event filtering is already
 * applied by the DB query (`date >= yesterday UTC`).
 */
export const processCityEvents = <T extends DedupeEvent>(
  rawEvents: T[],
  city = ""
): T[] => {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    return [];
  }

  const sorted = sortEventsByDate(rawEvents.slice());
  const deduped = removeDuplicateEvents(sorted, city);
  const withArtistsEvents = formatTicketMasterEventName(deduped);
  return formatEDMTrainEvents(withArtistsEvents);
};

// Same venue test as the city route, including the empty-cleaned-name guard.
// Artist events span many cities, so use each venue's own city for normalization.
const isSameArtistVenue = (a: DedupeEvent, b: DedupeEvent): boolean => {
  if (!a.venue?.name || !b.venue?.name) return false;
  if (a.venue.name.toLowerCase() === b.venue.name.toLowerCase()) return true;
  const city = a.venue.city || b.venue.city || "";
  if (
    !normalizeVenue(a.venue.name, city) ||
    !normalizeVenue(b.venue.name, city)
  ) {
    return false;
  }
  return calculateVenueSimilarity(a.venue.name, b.venue.name, city) >= 0.8;
};

export const dedupeArtistEvents = <T extends DedupeEvent>(events: T[]): T[] => {
  const deduped = dropEdmTrainDuplicatesOfTicketmaster(
    events,
    events,
    cityWordsOf(),
    (left, right) => {
      const same = isSameArtistVenue(left as T, right as T);
      return same;
    }
  );
  return deduped;
};

const sameExactVenueName = (a: DedupeEvent, b: DedupeEvent): boolean => {
  const left = a.venue?.name;
  const right = b.venue?.name;
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
};

/** Same show on the same date: venue match, plus a show signal or an exact EDM Train venue. */
const representsSameShow = (
  artistEvent: DedupeEvent,
  cityRow: DedupeEvent
): boolean => {
  if (artistEvent.date !== cityRow.date) return false;
  if (!isSameArtistVenue(artistEvent, cityRow)) return false;
  if (hasShowSignal(artistEvent, cityRow)) return true;
  return (
    isEdmTrain(artistEvent) &&
    isEdmTrain(cityRow) &&
    sameExactVenueName(artistEvent, cityRow)
  );
};

// location.city values from grooverooster-web/utils/locations.json. City-route
// normalization uses these names, not venue.city.
const CITY_NAME_BY_ID = new Map<number, string>([
  [106, "Calgary"],
  [112, "Edmonton"],
  [98, "Phoenix"],
  [489, "Tucson"],
  [82, "Vancouver"],
  [73, "Los Angeles"],
  [345, "Sacramento"],
  [81, "San Diego"],
  [72, "San Francisco"],
  [347, "Santa Barbara"],
  [76, "Denver"],
  [609, "Fort Collins"],
  [75, "Washington DC"],
  [373, "Fort Lauderdale"],
  [353, "Jacksonville"],
  [87, "Miami"],
  [94, "Orlando"],
  [100, "Tampa"],
  [84, "Atlanta"],
  [467, "Honolulu"],
  [452, "Boise"],
  [71, "Chicago"],
  [376, "Indianapolis"],
  [375, "Louisville"],
  [95, "New Orleans"],
  [332, "Baltimore"],
  [86, "Boston"],
  [102, "Detroit"],
  [511, "Grand Rapids"],
  [96, "Minneapolis"],
  [417, "Kansas City"],
  [105, "Saint Louis"],
  [69, "Las Vegas"],
  [104, "Reno"],
  [90, "Atlantic City"],
  [461, "Albuquerque"],
  [319, "Buffalo"],
  [1206, "Montauk"],
  [70, "New York City"],
  [478, "Asheville"],
  [101, "Charlotte"],
  [349, "Raleigh"],
  [334, "Cincinnati"],
  [111, "Cleveland"],
  [92, "Columbus"],
  [384, "Oklahoma City"],
  [97, "Ottawa"],
  [74, "Toronto"],
  [533, "Eugene"],
  [85, "Portland"],
  [79, "Philadelphia"],
  [99, "Pittsburgh"],
  [89, "Montreal"],
  [351, "Charleston"],
  [370, "Nashville"],
  [78, "Austin"],
  [88, "Dallas"],
  [383, "El Paso"],
  [91, "Houston"],
  [387, "San Antonio"],
  [130, "Salt Lake City"],
  [343, "Richmond"],
  [371, "Virginia Beach"],
  [77, "Seattle"],
  [742, "Madison"],
  [103, "Milwaukee"],
]);

const toSlug = (value: string): string => {
  const slug = value.split(" ").join("-").toLowerCase();
  return slug;
};

const CITY_ID_BY_SLUG = new Map<string, number>(
  [...CITY_NAME_BY_ID.entries()].map(([id, city]) => [toSlug(city), id])
);

export const cityNameForLocationId = (
  locationId: number | string | null | undefined
): string | undefined => {
  if (locationId == null) return undefined;
  return CITY_NAME_BY_ID.get(Number(locationId));
};

/**
 * City location id for an event: location_id when that row is a city, else
 * the venue city slug when it matches a known city (same as getEventCitySlug).
 */
export const resolveCityLocationId = (
  event: DedupeEvent
): number | undefined => {
  const locationId =
    event.location_id != null ? Number(event.location_id) : Number.NaN;
  if (!Number.isNaN(locationId) && CITY_NAME_BY_ID.has(locationId)) {
    return locationId;
  }
  const cityName = event.venue?.city;
  if (!cityName) return undefined;
  return CITY_ID_BY_SLUG.get(toSlug(cityName));
};

/**
 * Align artist-page events with the city list those event URLs are checked
 * against. A null list means that city failed to load or has no location id:
 * its events stay as they are. edmtrain.com links are never rewritten.
 */
export const reconcileArtistEventsWithCityLists = <T extends DedupeEvent>(
  events: T[],
  cityLists: ReadonlyMap<number, T[] | null>
): T[] => {
  const reconciled: T[] = [];

  events.forEach((event) => {
    const locationId = resolveCityLocationId(event);
    if (locationId == null || !cityLists.has(locationId)) {
      reconciled.push(event);
      return;
    }

    const cityList = cityLists.get(locationId);
    if (cityList == null) {
      reconciled.push(event);
      return;
    }

    if (cityList.some((row) => String(row.id) === String(event.id))) {
      reconciled.push(event);
      return;
    }

    const replacement = cityList.find((row) => representsSameShow(event, row));
    if (replacement) reconciled.push(replacement);
  });

  const seen = new Set<string>();
  const unique: T[] = [];
  reconciled.forEach((event) => {
    const key = String(event.id);
    if (seen.has(key)) return;
    seen.add(key);
    unique.push(event);
  });
  return unique;
};
