import axios from "axios";
import logger from "./logger";
import supabase from "./supabaseClient";
import { encodeGeohash } from "../utils/geohash";

interface TicketmasterEvent {
  id: string;
  name: string;
  dates: {
    start: {
      localDate: string;
      localTime?: string;
    };
  };
  _embedded?: {
    venues?: Array<{
      name: string;
      address?: {
        line1?: string;
      };
      city?: {
        name?: string;
      };
      state?: {
        stateCode?: string;
      };
    }>;
    attractions?: Array<{
      id: string;
      name: string;
      url?: string;
    }>;
  };
  url?: string;
  images?: Array<{
    url: string;
  }>;
  classifications?: Array<{
    primary?: boolean;
    segment?: {
      id: string;
      name: string;
    };
    genre?: {
      id: string;
      name: string;
    };
    subGenre?: {
      id: string;
      name: string;
    };
  }>;
}

/**
 * Reads a location's coordinates. A null result triggers the city-name
 * fallback in the Ticketmaster request.
 */
const getCoordinates = async (
  cityId: number
): Promise<{ latitude: number; longitude: number } | null> => {
  const { data, error } = await supabase
    .from("locations")
    .select("latitude, longitude")
    .eq("id", cityId)
    .maybeSingle();

  if (error || !data || data.latitude == null || data.longitude == null) {
    return null;
  }

  const latitude = Number(data.latitude);
  const longitude = Number(data.longitude);

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  return { latitude, longitude };
};

/** One Ticketmaster page. Retries once after 1.1 s on HTTP 429. */
const getTicketmasterPage = async (url: string): Promise<any> => {
  try {
    return await axios.get(url, { timeout: 8000 });
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 429) {
      await new Promise((resolve) => {
        setTimeout(resolve, 1100);
      });
      return axios.get(url, { timeout: 8000 });
    }
    throw error;
  }
};

class TicketmasterService {
  private apiKey: string | undefined;
  private baseURL: string | undefined;

  constructor() {
    this.apiKey = process.env.TICKETMASTER_API_KEY;
    this.baseURL = process.env.TICKETMASTER_API_URL;

    if (!this.apiKey) {
      logger.warn("Ticketmaster API key not configured");
    }
  }

  /**
   * Builds a request for music events from today onward, soonest first.
   */
  private buildRequestUrl(
    cityName: string,
    coordinates: { latitude: number; longitude: number } | null,
    page = 0
  ): string {
    const startDateTime = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
    const place = coordinates
      ? `geoPoint=${encodeGeohash(
          coordinates.latitude,
          coordinates.longitude,
          9
        )}&radius=25&unit=miles`
      : `city=${encodeURIComponent(cityName.replace(/-/g, " "))}`;

    const safePage = Math.min(Math.max(0, page), TicketmasterService.MAX_PAGE);

    return `${this.baseURL}apikey=${this.apiKey}&${place}&sort=date,asc&size=${TicketmasterService.PAGE_SIZE}&page=${safePage}&startDateTime=${startDateTime}&segmentId=KZFzniwnSyZfZ7v7nJ`;
  }

  private static readonly PAGE_SIZE = 200;

  /** Deep paging limit: size * page < 1000, size 200, so pages 0..4. */
  private static readonly MAX_PAGE = Math.floor(
    999 / TicketmasterService.PAGE_SIZE
  );

  async fetchEvents(
    cityId: number,
    cityName: string
  ): Promise<TicketmasterEvent[]> {
    const coordinates = await getCoordinates(cityId);

    if (!coordinates) {
      logger.warn(
        `No coordinates for location ${cityId}; using city name query for ${cityName}`
      );
    }

    let requestUrl = this.buildRequestUrl(cityName, coordinates, 0);
    const collected: TicketmasterEvent[] = [];

    try {
      const first = await getTicketmasterPage(requestUrl);
      const firstEvents: TicketmasterEvent[] =
        first.data?._embedded?.events ?? [];
      collected.push(...firstEvents);

      const totalPages: number = Number(first.data?.page?.totalPages ?? 1);
      const lastPage = Math.min(totalPages - 1, TicketmasterService.MAX_PAGE);

      for (let page = 1; page <= lastPage; page += 1) {
        requestUrl = this.buildRequestUrl(cityName, coordinates, page);
        try {
          // Sequential on purpose: stays well under 5 requests per second.
          // eslint-disable-next-line no-await-in-loop
          const next = await getTicketmasterPage(requestUrl);
          const nextEvents: TicketmasterEvent[] =
            next.data?._embedded?.events ?? [];
          if (nextEvents.length === 0) break;
          collected.push(...nextEvents);
        } catch (pageError) {
          // Keep what earlier pages returned; the refresh still updates those rows.
          logger.warn(
            {
              status: axios.isAxiosError(pageError)
                ? pageError.response?.status
                : undefined,
            },
            `Ticketmaster page ${page} failed for city: ${cityName}; keeping ${collected.length} events`
          );
          break;
        }
      }

      // Drop duplicates that can appear when results shift between page requests.
      const seen = new Set<string>();
      const events = collected.filter((event) => {
        if (!event?.id || seen.has(event.id)) return false;
        seen.add(event.id);
        return true;
      });

      if (events.length > 0) {
        logger.info(
          `Ticketmaster returned ${events.length} events for city: ${cityName}`
        );
        return events;
      }
      logger.info(`No Ticketmaster events found for city: ${cityName}`);

      return [];
    } catch (error) {
      logger.error(
        {
          message: error instanceof Error ? error.message : "Unknown error",
          status: axios.isAxiosError(error)
            ? error.response?.status
            : undefined,
          statusText: axios.isAxiosError(error)
            ? error.response?.statusText
            : undefined,
          data: axios.isAxiosError(error) ? error.response?.data : undefined,
          url: requestUrl.replace(/apikey=[^&]*/, "apikey=REDACTED"),
        },
        `Ticketmaster API error for city: ${cityName}`
      );
      throw error;
    }
  }
}

export default new TicketmasterService();
