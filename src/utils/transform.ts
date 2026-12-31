import crypto from "crypto";
import logger from "../services/logger";
import { PartnerEvent } from "../types";

/**
 * Extracts time portion from an ISO 8601 timestamp or time string.
 * Handles both full timestamps (2025-12-18T21:30:00Z) and time-only strings (21:30:00).
 * @param timeValue - ISO 8601 timestamp or time string
 * @returns Time in HH:MM:SS format, or null if invalid
 */
const extractTimeFromTimestamp = (timeValue: string | null): string | null => {
  if (!timeValue) return null;

  try {
    // If it contains 'T', it's an ISO 8601 timestamp - extract time portion
    if (timeValue.includes("T")) {
      const timePart = timeValue.split("T")[1];
      // Remove timezone indicator (Z or +00:00) and milliseconds
      return timePart.split(/[Z+-]/)[0].split(".")[0];
    }

    // If it's already a time string (HH:MM:SS format), return as-is
    // Validate it matches time format
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(timeValue)) {
      // Add seconds if not present (HH:MM → HH:MM:00)
      return timeValue.split(":").length === 2 ? `${timeValue}:00` : timeValue;
    }

    // Invalid format
    logger.warn({ timeValue }, "Invalid time format received");
    return null;
  } catch (error) {
    logger.error(
      {
        timeValue,
        error: error instanceof Error ? error.message : String(error),
      },
      "Error extracting time from timestamp"
    );
    return null;
  }
};

/**
 * Normalizes an array of EDM Train events into PartnerEvent objects, filtering for electronic music
 * and handling errors.
 * @param events - The raw array of EDM Train event data.
 * @param cityId - The numeric ID of the city for location association.
 * @returns An array of normalized PartnerEvent objects.
 */
const normalizeEdmTrainEvents = (
  events: any[],
  cityId: number
): PartnerEvent[] => {
  if (!Array.isArray(events)) {
    logger.warn("EDM Train events is not an array");
    return [];
  }

  return events
    .map((event): PartnerEvent | null => {
      try {
        const {
          festivalInd,
          livestreamInd,
          electronicGenreInd,
          otherGenreInd,
        } = event;

        return {
          id: parseInt(event.id, 10) || 0,
          source: "edmtrain",
          name: event.name || "",
          venue: {
            id: event.venue?.id || `edmtrain-venue-${event.venue?.name}`,
            name: event.venue?.name || "",
            city: event.venue?.location?.split(",")[0]?.trim() || "",
            address: event.venue?.address,
            state: event.venue?.state,
            country: event.venue?.country,
            latitude: event.venue?.latitude,
            longitude: event.venue?.longitude,
          },
          location_id: cityId,
          date: event.date || new Date().toISOString().split("T")[0],
          starttime: extractTimeFromTimestamp(event.startTime),
          endtime: extractTimeFromTimestamp(event.endTime),
          link: event.link || null,
          image: generateEDMtrainImageURL(event),
          ages: event.ages || null,
          festivalind: festivalInd,
          livestreamind: livestreamInd,
          electronicgenreind: electronicGenreInd,
          othergenreind: otherGenreInd,
          artistlist:
            event.artistList?.map((artist: any) => ({
              id: parseInt(artist.id, 10) || 0,
              name: artist.name || "",
              link: undefined,
            })) || [],
          createddate: new Date().toISOString(),
        };
      } catch (error) {
        logger.error({ err: error }, "Error transforming EDM Train event:");
        return null;
      }
    })
    .filter((event): event is PartnerEvent => event !== null);
};

/**
 * impact.com deep-link domains the Ticketmaster campaign (4272) accepts and
 * the site uses. Impact lists others too; anything not matched here is
 * returned as the bare destination URL without the impact wrapper.
 */
const IMPACT_ALLOWED_HOSTS =
  /(^|\.)(ticketmaster|livenation|ticketsnow|ticketweb|universe)\.[a-z.]+$/i;
const IMPACT_LINK_PREFIX = "https://ticketmaster.evyy.net/c/";
const IMPACT_SHARED_ID = "grooverooster";

interface TrackedLinkContext {
  citySlug?: string;
  eventId?: number;
}

/** Removes every occurrence of a query parameter (case-insensitive key). */
const stripQueryParam = (url: string, key: string): string => {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return url;
  const kept = url
    .slice(queryStart + 1)
    .split("&")
    .filter((pair) => pair.split("=")[0].toLowerCase() !== key.toLowerCase());
  return (
    url.slice(0, queryStart) + (kept.length > 0 ? `?${kept.join("&")}` : "")
  );
};

/**
 * Prepares a Ticketmaster link for display:
 * - swaps the alias "sandiegohousemusic" for the numeric publisher id 5926009
 * - non-impact links are returned unchanged
 * - impact links whose destination host is not allowed (e.g. gofevo.com) are
 *   unwrapped to the bare destination URL
 * - allowed impact links get subId1 (city), subId3 (event id) and
 *   sharedid=grooverooster appended. Existing values for those keys are
 *   replaced. The existing "u=" value is never re-encoded.
 */
const toTrackedLink = (
  raw: string | null | undefined,
  ctx: TrackedLinkContext
): string | null => {
  if (!raw) return null;

  const fixed = raw.replace("sandiegohousemusic", "5926009");
  if (!fixed.startsWith(IMPACT_LINK_PREFIX)) return fixed;

  try {
    const destination = new URL(fixed).searchParams.get("u");
    if (
      destination &&
      !IMPACT_ALLOWED_HOSTS.test(new URL(destination).hostname)
    ) {
      return destination;
    }
  } catch {
    return fixed;
  }

  const added: string[] = [];
  let link = fixed;
  const add = (key: string, value: string | number | undefined): void => {
    if (value === undefined || value === "") return;
    link = stripQueryParam(link, key);
    added.push(`${key}=${encodeURIComponent(String(value))}`);
  };
  add("subId1", ctx.citySlug);
  add("subId3", ctx.eventId);
  add("sharedid", IMPACT_SHARED_ID);

  return link + (link.includes("?") ? "&" : "?") + added.join("&");
};

/** Lowest listed Ticketmaster price and its currency, or nulls. */
const ticketmasterPrice = (
  ranges: any
): { price_min: number | null; price_currency: string | null } => {
  const valid = (Array.isArray(ranges) ? ranges : []).filter(
    (r: any) => typeof r?.min === "number" && Number.isFinite(r.min)
  );
  if (valid.length === 0) return { price_min: null, price_currency: null };
  const lowest = valid.reduce((a: any, b: any) => (b.min < a.min ? b : a));
  return {
    price_min: lowest.min,
    price_currency:
      typeof lowest.currency === "string" && lowest.currency.trim()
        ? lowest.currency.trim().toUpperCase()
        : null,
  };
};

const promoterName = (event: any): string | null => {
  const name =
    event.promoter?.name ??
    event.promoters?.find((p: any) => p?.name?.trim())?.name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
};

const publicOnsaleStart = (event: any): string | null => {
  const pub = event.sales?.public;
  return pub?.startDateTime && pub.startTBD !== true ? pub.startDateTime : null;
};

/**
 * Normalizes an array of Ticketmaster events into PartnerEvent objects,
 * handling venue and attraction
 * data.
 * @param events - The raw array of Ticketmaster event data.
 * @param cityId - The numeric ID of the city for location association.
 * @param citySlug - Lowercase city slug, sent to impact as subId1.
 * @returns An array of normalized PartnerEvent objects.
 */
const normalizeTicketmasterEvents = (
  events: any[],
  cityId: number,
  citySlug?: string
): PartnerEvent[] => {
  if (!Array.isArray(events)) {
    logger.warn("Ticketmaster events is not an array");
    return [];
  }

  return events
    .map((event): PartnerEvent | null => {
      try {
        const venue = event._embedded?.venues?.[0];
        const attractions = event._embedded?.attractions || [];
        const eventId = generateNumericIdFromString(event.id, "ticketmaster");

        return {
          id: eventId,
          source: "ticketmaster",
          name: event.name || "",
          venue: {
            id: venue?.id || `ticketmaster-venue-${venue?.name}`,
            name: venue?.name || "",
            address: venue?.address?.line1,
            city: venue?.city?.name,
            state: venue?.state?.name,
            country: venue?.country?.name,
            latitude: venue?.location?.latitude
              ? parseFloat(venue.location.latitude)
              : undefined,
            longitude: venue?.location?.longitude
              ? parseFloat(venue.location.longitude)
              : undefined,
          },
          location_id: cityId,
          date:
            event.dates?.start?.localDate ||
            new Date().toISOString().split("T")[0],
          starttime: extractTimeFromTimestamp(event.dates?.start?.localTime),
          endtime:
            event.dates?.end?.approximate === true
              ? null
              : extractTimeFromTimestamp(
                  typeof event.dates?.end?.localTime === "string"
                    ? event.dates.end.localTime
                    : null
                ),
          end_date:
            event.dates?.end?.approximate === true
              ? null
              : event.dates?.end?.localDate || null,
          ...ticketmasterPrice(event.priceRanges),
          ticket_status: event.dates?.status?.code || null,
          onsale_start: publicOnsaleStart(event),
          organizer_name: promoterName(event),
          link: toTrackedLink(event.url, { citySlug, eventId }),
          image: generateTicketmasterImageURL(event),
          ages: null,
          festivalind: false,
          livestreamind: false,
          electronicgenreind: false,
          othergenreind: false,
          artistlist: attractions.map((attraction: any) => ({
            id: generateNumericIdFromString(
              attraction.id ||
                `unknown-artist-${attraction.name}-${Math.random()}`,
              "ticketmaster-artist"
            ),
            name: attraction.name || "",
            link: toTrackedLink(attraction.url, { citySlug }) || undefined,
          })),
          createddate: new Date().toISOString(),
          classifications: event.classifications || null,
        };
      } catch (error) {
        logger.error({ err: error }, "Error transforming Ticketmaster event:");
        return null;
      }
    })
    .filter((event): event is PartnerEvent => event !== null);
};

/** Artist image base (R2). Legacy path still works through the web app's redirect. */
const ARTIST_IMAGE_BASE = (
  process.env.ARTIST_IMAGE_BASE ||
  "https://www.grooverooster.com/images/artists"
).replace(/\/+$/, "");

/**
 * Generates a URL for the first artist's image in the artistlist array.
 * The URL format is: {ARTIST_IMAGE_BASE}/{artistId}.webp
 * @param event - The PartnerEvent object containing the artistlist.
 * @returns The generated image URL string or null if no artist is available.
 */
const generateEDMtrainImageURL = (event: PartnerEvent): string | null => {
  if (event.artistList && event.artistList.length > 0) {
    const artistId = event.artistList[0].id;
    return `${ARTIST_IMAGE_BASE}/${artistId}.webp`;
  }
  return null;
};

/**
 * Generates an image URL for a Ticketmaster event, prioritizing the event's own images or falling
 * back to the first attraction's images.
 * @param event - The raw Ticketmaster event object.
 * @returns The image URL string or null if no image is available.
 */
const generateTicketmasterImageURL = (event: any): string | null => {
  // First, try to get image from the event's own images array
  if (event.images && event.images.length > 1) {
    return event.images[1].url;
  }
  // Fallback: try to get image from the first attraction's images array
  if (
    event._embedded?.attractions?.[0]?.images &&
    event._embedded.attractions[0].images.length > 0
  ) {
    const attractionImages = event._embedded.attractions[0].images;
    return (attractionImages[2] ?? attractionImages[0]).url;
  }
  return null;
};

/**
 * Generates a numeric ID from a string using MD5 hashing, with source-specific offsets to prevent
 * collisions.
 * @param str - The input string to hash.
 * @param source - The source identifier (default: "ticketmaster") to prefix the string and apply
 * offsets.
 * @returns A numeric ID within JavaScript's safe integer range.
 */
const generateNumericIdFromString = (
  str: string,
  source = "ticketmaster"
): number => {
  // Create a hash of the string with source prefix
  const prefixedStr = `${source}_${str}`;
  const hash = crypto.createHash("md5").update(prefixedStr).digest("hex");
  // Take first 12 characters and convert from hex to decimal
  let numericId = parseInt(hash.substring(0, 12), 16);

  // Add source-specific offset to prevent collisions with EDM Train IDs
  if (source === "ticketmaster") {
    // Start Ticketmaster IDs from a high number to avoid EDM Train collisions
    // EDM Train IDs appear to be in the 400k range, so use 1 billion offset
    numericId = (numericId % 1000000000) + 1000000000;
  }

  // Ensure it fits in JavaScript's safe integer range
  return numericId % Number.MAX_SAFE_INTEGER;
};

export default {
  normalizeEdmTrainEvents,
  normalizeTicketmasterEvents,
  generateNumericIdFromString,
  extractTimeFromTimestamp,
};
