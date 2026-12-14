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
    coordinates: { latitude: number; longitude: number } | null
  ): string {
    const startDateTime = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
    const place = coordinates
      ? `geoPoint=${encodeGeohash(
          coordinates.latitude,
          coordinates.longitude,
          9
        )}&radius=25&unit=miles`
      : `city=${encodeURIComponent(cityName.replace(/-/g, " "))}`;

    return `${this.baseURL}apikey=${this.apiKey}&${place}&sort=date,asc&size=200&startDateTime=${startDateTime}&segmentId=KZFzniwnSyZfZ7v7nJ`;
  }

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

    const requestUrl = this.buildRequestUrl(cityName, coordinates);

    try {
      const response = await axios.get(requestUrl);

      if (
        response.data &&
        response.data._embedded &&
        response.data._embedded.events
      ) {
        const { events } = response.data._embedded;
        logger.info(
          `Ticketmaster returned ${events.length} events for city: ${cityName}`
        );
        return events;
      }
      logger.info(`No Ticketmaster events found for city: ${cityName}`);

      return [];
    } catch (error) {
      logger.error(`Ticketmaster API error for city: ${cityName}`, {
        message: error instanceof Error ? error.message : "Unknown error",
        status: axios.isAxiosError(error) ? error.response?.status : undefined,
        statusText: axios.isAxiosError(error)
          ? error.response?.statusText
          : undefined,
        data: axios.isAxiosError(error) ? error.response?.data : undefined,
        url: requestUrl.replace(/apikey=[^&]*/, "apikey=REDACTED"),
      });
      throw error;
    }
  }
}

export default new TicketmasterService();
