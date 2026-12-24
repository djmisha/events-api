/**
 * Canonical venue identities.
 *
 * Pure helpers cluster duplicate partner-venue rows inside one location.
 * refreshCanonicalVenuesForLocation writes the result into canonical_venues
 * and prtnr_venue_canonical_map. Slugs already stored for a location are kept.
 */

import { randomUUID } from "crypto";
import logger from "./logger";

export interface VenueIdentity {
  name: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
}

export interface VenueObservation extends VenueIdentity {
  venueId: string;
  latitude?: number | null;
  longitude?: number | null;
  upcomingCount: number;
}

export interface CanonicalLocationContext {
  city: string | null;
  state: string | null;
}

export interface ExistingCanonicalVenue {
  id: string;
  slug: string;
  createdAt: string;
}

export interface ExistingCanonicalMapRow {
  venueId: string;
  canonicalVenueId: string;
}

export interface PlannedCanonicalVenue {
  id: string;
  slug: string;
  displayName: string;
  normalizedStreet: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
  isPlaceholder: boolean;
  venueIds: string[];
  reused: boolean;
}

export interface CanonicalRefreshStats {
  locationId: number;
  venues: number;
  clusters: number;
  placeholders: number;
  mapped: number;
}

const PLACEHOLDER_NAMES = new Set([
  "tba",
  "tbd",
  "to be announced",
  "secret location",
  "private location",
  "private residence",
  "unknown",
  "various venues",
  "multiple venues",
  "live stream",
  "livestream",
  "online",
  "virtual",
]);

const ORDINALS: Record<string, string> = {
  first: "1st",
  second: "2nd",
  third: "3rd",
  fourth: "4th",
  fifth: "5th",
  sixth: "6th",
  seventh: "7th",
  eighth: "8th",
  ninth: "9th",
  tenth: "10th",
  eleventh: "11th",
  twelfth: "12th",
};

const STREET_ABBREVIATIONS: Record<string, string> = {
  street: "st",
  avenue: "ave",
  boulevard: "blvd",
  road: "rd",
  drive: "dr",
  lane: "ln",
  court: "ct",
  place: "pl",
  parkway: "pkwy",
  highway: "hwy",
  north: "n",
  south: "s",
  east: "e",
  west: "w",
};

const GENERIC_TOKENS = new Set([
  "a",
  "an",
  "the",
  "and",
  "of",
  "at",
  "by",
  "for",
  "in",
  "on",
  "de",
  "la",
  "le",
  "les",
  "el",
  "los",
  "las",
  "music",
  "hall",
  "club",
  "clubs",
  "venue",
  "venues",
  "bar",
  "bars",
  "tavern",
  "taverns",
  "room",
  "rooms",
  "center",
  "centers",
  "centre",
  "centres",
  "theatre",
  "theater",
  "theaters",
  "theatres",
  "amphitheater",
  "amphitheaters",
  "amphitheatre",
  "amphitheatres",
  "arena",
  "stadium",
  "pavilion",
  "stage",
  "studio",
  "lounge",
  "ballroom",
  "live",
  "event",
  "events",
  "complex",
  "place",
  "cafe",
  "grill",
  "restaurant",
  "presents",
  "present",
  "presented",
  "concert",
  "concerts",
  "nightclub",
  "dayclub",
  "beachclub",
  "night",
  "day",
  "taproom",
  "patio",
  "rooftop",
  "basement",
  "sanctuary",
  "shack",
  "bistro",
  "upstairs",
  "downstairs",
  "sidebar",
]);

const STATE_ABBR = new Set([
  "al",
  "ak",
  "az",
  "ar",
  "ca",
  "co",
  "ct",
  "de",
  "fl",
  "ga",
  "hi",
  "id",
  "il",
  "in",
  "ia",
  "ks",
  "ky",
  "la",
  "me",
  "md",
  "ma",
  "mi",
  "mn",
  "ms",
  "mo",
  "mt",
  "ne",
  "nv",
  "nh",
  "nj",
  "nm",
  "ny",
  "nc",
  "nd",
  "oh",
  "ok",
  "or",
  "pa",
  "ri",
  "sc",
  "sd",
  "tn",
  "tx",
  "ut",
  "vt",
  "va",
  "wa",
  "wv",
  "wi",
  "wy",
  "dc",
  "ab",
  "bc",
  "mb",
  "nb",
  "nl",
  "ns",
  "nt",
  "nu",
  "on",
  "pe",
  "qc",
  "sk",
  "yt",
]);

const METRO_ABBR = new Set([
  "nyc",
  "la",
  "sf",
  "dc",
  "atl",
  "chi",
  "phx",
  "dfw",
  "dal",
  "nola",
  "phl",
  "bos",
  "sea",
  "pdx",
  "mia",
  "sd",
  "lv",
  "sj",
  "oc",
  "msp",
  "hou",
  "aus",
  "sat",
  "stl",
  "det",
  "den",
  "mke",
  "cle",
  "pit",
  "orl",
  "tpa",
  "bna",
  "rdu",
  "clt",
  "ind",
  "cmh",
  "slc",
  "lax",
  "sfo",
  "ord",
  "msy",
]);

const ROOM_CONCEPTS = [
  "main room",
  "tap room",
  "rock club",
  "music joint",
  "dayclub",
  "nightclub",
  "beachclub",
  "sidebar",
  "patio",
  "rooftop",
  "lounge",
  "upstairs",
  "downstairs",
  "basement",
  "sanctuary",
  "taproom",
  "shack",
  "bistro",
  "ballroom",
  "theater",
  "arena",
  "stadium",
  "pavilion",
  "stage",
  "studio",
];

const STRONG_SUBSPACES = [
  "dayclub",
  "beachclub",
  "sidebar",
  "patio",
  "rooftop",
  "lounge",
  "upstairs",
  "downstairs",
  "basement",
  "shack",
  "bistro",
  "sanctuary",
  "main room",
  "tap room",
  "taproom",
  "side room",
];

const PAGE_SIZE = 1000;
const UPSERT_CHUNK = 400;

export const slugifyVenue = (name: string): string => {
  const stripped = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const dashed = stripped.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return dashed.replace(/^-+|-+$/g, "");
};

const collapseSpace = (value: string): string => {
  const collapsed = value.replace(/\s+/g, " ");
  return collapsed.trim();
};

/** Drop sponsor suffixes and parenthetical former names. Keep spelling. */
export const stripVenueName = (name: string): string => {
  let cleaned = collapseSpace(name || "");
  cleaned = cleaned.replace(
    /\s+(?:presented|powered|sponsored)\s+by\b.*$/i,
    ""
  );
  cleaned = cleaned.replace(/\s*\((?:formerly|fka|aka)\b[^)]*\)/gi, " ");
  cleaned = cleaned.replace(/\s+(?:formerly|fka|aka)\b.*$/i, "");
  return collapseSpace(cleaned);
};

const normalizeSpelling = (name: string): string => {
  let cleaned = name;
  cleaned = cleaned.replace(/\bamphitheatres\b/gi, "amphitheaters");
  cleaned = cleaned.replace(/\bamphitheatre\b/gi, "amphitheater");
  cleaned = cleaned.replace(/\btheatres\b/gi, "theaters");
  cleaned = cleaned.replace(/\btheatre\b/gi, "theater");
  cleaned = cleaned.replace(/\bcentres\b/gi, "centers");
  cleaned = cleaned.replace(/\bcentre\b/gi, "center");
  return cleaned;
};

const matchName = (name: string): string => {
  const stripped = stripVenueName(name);
  return normalizeSpelling(stripped);
};

const compareSlug = (name: string): string => slugifyVenue(matchName(name));

export const normalizeStreet = (address: string | null): string => {
  if (!address) return "";
  const prepared = address.trim().replace(/^(\d+),\s+/, "$1 ");
  if (!prepared) return "";

  const segment = prepared
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .find((part) => /^\d+[a-z0-9-]*\s+\S/i.test(part));
  if (!segment) return "";

  let street = segment.replace(/[.’']/g, "");
  street = street.replace(/\s+(?:suite|ste|unit|floor|fl|room|rm)\b.*$/i, "");
  street = street.replace(/\s+#.*$/i, "");
  street = street.replace(/#.*$/i, "");
  street = collapseSpace(street.toLowerCase());
  street = street.replace(
    /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\b/g,
    (word) => ORDINALS[word] || word
  );
  street = street.replace(
    /\b(street|avenue|boulevard|road|drive|lane|court|place|parkway|highway|north|south|east|west)\b/g,
    (word) => STREET_ABBREVIATIONS[word] || word
  );
  return collapseSpace(street);
};

const placeholderKey = (name: string): string => {
  const lowered = name.toLowerCase();
  return collapseSpace(lowered);
};

const isCityCommaAlias = (
  name: string,
  locCity: string,
  locState: string
): boolean => {
  const lower = name.trim().toLowerCase();
  const comma = lower.indexOf(",");
  if (comma <= 0 || !locCity) return false;
  const head = lower.slice(0, comma).trim();
  const rest = lower.slice(comma + 1).trim();
  const restIsRegion =
    /^[a-z]{2}$/.test(rest) ||
    (!!locState && slugifyVenue(rest) === slugifyVenue(locState));
  if (!restIsRegion) return false;
  const headSlug = slugifyVenue(head);
  const citySlug = slugifyVenue(locCity);
  if (!headSlug || !citySlug) return false;
  return (
    headSlug === citySlug ||
    citySlug.startsWith(`${headSlug}-`) ||
    headSlug.startsWith(`${citySlug}-`)
  );
};

const isCityOnlyAddress = (
  name: string,
  address: string | null,
  street: string
): boolean => {
  if (street || !address) return false;
  const parts = address
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 3) return false;
  if (!/,\s*[A-Za-z]{2},\s*(USA|Canada)\s*$/i.test(address.trim())) {
    return false;
  }
  const first = parts[0].toLowerCase();
  const normalizedName = name.trim().toLowerCase();
  return normalizedName === first || normalizedName.startsWith(`${first},`);
};

export const isPlaceholderVenue = (
  venue: VenueIdentity,
  locCity: string | null,
  locState: string | null
): boolean => {
  const name = venue.name || "";
  const nameSlug = slugifyVenue(name);
  if (!nameSlug) return true;

  const city = (locCity || "").trim();
  const state = (locState || "").trim();
  const label = city || state;
  if (label && nameSlug === slugifyVenue(label)) return true;
  if (city && name.trim().toLowerCase().startsWith(`${city.toLowerCase()},`)) {
    return true;
  }
  if (isCityCommaAlias(name, city, state)) return true;
  if (PLACEHOLDER_NAMES.has(placeholderKey(name))) return true;

  const street = normalizeStreet(venue.address ?? null);
  if (
    !street &&
    /^(downtown|uptown|midtown|north|south|east|west)\s+/i.test(name.trim())
  ) {
    return true;
  }
  if (isCityOnlyAddress(name, venue.address ?? null, street)) return true;
  return false;
};

interface RoomSplit {
  subroom: string | null;
  main: string;
}

const isIgnoredSuffix = (suffix: string, locName: string): boolean => {
  const slug = slugifyVenue(suffix);
  if (!slug) return true;
  const locSlug = slugifyVenue(locName || "");
  if (locSlug && slug === locSlug) return true;
  if (
    !suffix.trim().includes(" ") &&
    (STATE_ABBR.has(slug) || METRO_ABBR.has(slug))
  ) {
    return true;
  }
  return false;
};

const splitSubroom = (name: string, locName: string): RoomSplit => {
  const cleaned = matchName(name);
  const atMatch = cleaned.match(/^(.+?)\s+(?:at|@|by)\s+(?:the\s+)?(.+)$/i);
  if (atMatch) {
    const left = atMatch[1].trim();
    const right = atMatch[2].trim();
    if (!isIgnoredSuffix(right, locName)) {
      return { subroom: left, main: right };
    }
    return { subroom: null, main: cleaned };
  }
  const dashMatch = cleaned.match(/^(.+?)\s+-\s+(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (!isIgnoredSuffix(right, locName)) {
      return { subroom: right, main: left };
    }
  }
  return { subroom: null, main: cleaned };
};

const blockedTokens = (
  locName: string,
  a: VenueIdentity,
  b: VenueIdentity
): Set<string> => {
  const blocked = new Set<string>();
  [locName, a.city, b.city, a.state, b.state].forEach((part) => {
    slugifyVenue(part || "")
      .split("-")
      .filter(Boolean)
      .forEach((token) => blocked.add(token));
  });
  return blocked;
};

const brandTokens = (name: string, blocked: Set<string>): string[] => {
  const seen = new Set<string>();
  const tokens: string[] = [];
  slugifyVenue(matchName(name))
    .split("-")
    .filter(Boolean)
    .forEach((token) => {
      if (
        seen.has(token) ||
        GENERIC_TOKENS.has(token) ||
        blocked.has(token) ||
        STATE_ABBR.has(token) ||
        METRO_ABBR.has(token)
      ) {
        return;
      }
      seen.add(token);
      tokens.push(token);
    });
  return tokens;
};

const fallbackTokens = (locName: string): string[] => {
  const tokens = slugifyVenue(locName || "")
    .split("-")
    .filter(Boolean);
  return tokens.filter((token) => !GENERIC_TOKENS.has(token));
};

const tokensOverlap = (left: string[], right: string[]): boolean => {
  if (left.length === 0 || right.length === 0) return false;
  const rightSet = new Set(right);
  if (left.some((token) => rightSet.has(token))) return true;
  const leftJoined = left.join("");
  const rightJoined = right.join("");
  const shorter =
    leftJoined.length <= rightJoined.length ? leftJoined : rightJoined;
  const longer =
    leftJoined.length <= rightJoined.length ? rightJoined : leftJoined;
  return shorter.length >= 4 && longer.includes(shorter);
};

const extractConcepts = (name: string, concepts: string[]): Set<string> => {
  let remaining = ` ${matchName(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
  const found = new Set<string>();
  [...concepts]
    .sort((left, right) => right.length - left.length)
    .forEach((concept) => {
      const needle = ` ${concept} `;
      if (remaining.includes(needle)) {
        found.add(concept);
        remaining = remaining.split(needle).join(" ");
      }
    });
  return found;
};

const setsEqual = (left: Set<string>, right: Set<string>): boolean => {
  if (left.size !== right.size) return false;
  return [...left].every((item) => right.has(item));
};

const setsIntersect = (left: Set<string>, right: Set<string>): boolean => {
  const overlap = [...left].filter((item) => right.has(item));
  return overlap.length > 0;
};

export const shouldMergeAtSameAddress = (
  a: VenueIdentity,
  b: VenueIdentity,
  locName: string
): boolean => {
  const slugA = compareSlug(a.name);
  const slugB = compareSlug(b.name);
  if (slugA && slugA === slugB) return true;

  const splitA = splitSubroom(a.name, locName);
  const splitB = splitSubroom(b.name, locName);
  if (Boolean(splitA.subroom) !== Boolean(splitB.subroom)) return false;

  const blocked = blockedTokens(locName, a, b);
  if (splitA.subroom && splitB.subroom) {
    const subOverlap = tokensOverlap(
      brandTokens(splitA.subroom, blocked),
      brandTokens(splitB.subroom, blocked)
    );
    const mainOverlap = tokensOverlap(
      brandTokens(splitA.main, blocked),
      brandTokens(splitB.main, blocked)
    );
    if (!subOverlap || !mainOverlap) return false;
  }

  const conceptsA = extractConcepts(a.name, ROOM_CONCEPTS);
  const conceptsB = extractConcepts(b.name, ROOM_CONCEPTS);
  if (
    conceptsA.size > 0 &&
    conceptsB.size > 0 &&
    !setsIntersect(conceptsA, conceptsB)
  ) {
    return false;
  }

  const strongA = extractConcepts(a.name, STRONG_SUBSPACES);
  const strongB = extractConcepts(b.name, STRONG_SUBSPACES);
  if (!setsEqual(strongA, strongB)) return false;

  let tokensA = brandTokens(a.name, blocked);
  let tokensB = brandTokens(b.name, blocked);
  if (tokensA.length === 0 && tokensB.length === 0) {
    const restored = fallbackTokens(locName);
    tokensA = restored;
    tokensB = restored;
  }
  return tokensOverlap(tokensA, tokensB);
};

const compareDisplay = (
  left: VenueObservation,
  right: VenueObservation
): number => {
  if (left.upcomingCount !== right.upcomingCount) {
    return right.upcomingCount - left.upcomingCount;
  }
  const leftName = stripVenueName(left.name);
  const rightName = stripVenueName(right.name);
  if (leftName.length !== rightName.length) {
    return leftName.length - rightName.length;
  }
  return leftName.localeCompare(rightName);
};

const finiteOrNull = (value: number | null | undefined): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
};

const allocateSlug = (base: string, used: Set<string>): string => {
  const root = base || "venue";
  if (!used.has(root)) {
    used.add(root);
    return root;
  }
  let suffix = 2;
  let candidate = `${root}-${suffix}`;
  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${root}-${suffix}`;
  }
  used.add(candidate);
  return candidate;
};

interface PreparedVenue extends VenueObservation {
  index: number;
  placeholder: boolean;
  street: string;
  slug: string;
}

const clusterIndexes = (
  prepared: PreparedVenue[],
  locName: string
): number[][] => {
  const parent = prepared.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    let compress = index;
    while (parent[compress] !== cursor) {
      const next = parent[compress];
      parent[compress] = cursor;
      compress = next;
    }
    return cursor;
  };
  const union = (left: number, right: number): void => {
    const rootLeft = find(left);
    const rootRight = find(right);
    if (rootLeft !== rootRight) parent[rootRight] = rootLeft;
  };

  const slugBuckets = new Map<string, number[]>();
  const streetBuckets = new Map<string, number[]>();
  prepared.forEach((row) => {
    if (row.slug) {
      const bucket = slugBuckets.get(row.slug) || [];
      bucket.push(row.index);
      slugBuckets.set(row.slug, bucket);
    }
    if (!row.placeholder && row.street) {
      const bucket = streetBuckets.get(row.street) || [];
      bucket.push(row.index);
      streetBuckets.set(row.street, bucket);
    }
  });

  const linkSameFlag = (indexes: number[]): void => {
    const real = indexes.filter((index) => !prepared[index].placeholder);
    const fake = indexes.filter((index) => prepared[index].placeholder);
    [real, fake].forEach((group) => {
      for (let cursor = 1; cursor < group.length; cursor += 1) {
        union(group[0], group[cursor]);
      }
    });
  };

  slugBuckets.forEach((indexes) => linkSameFlag(indexes));
  streetBuckets.forEach((indexes) => {
    for (let left = 0; left < indexes.length; left += 1) {
      for (let right = left + 1; right < indexes.length; right += 1) {
        if (
          shouldMergeAtSameAddress(
            prepared[indexes[left]],
            prepared[indexes[right]],
            locName
          )
        ) {
          union(indexes[left], indexes[right]);
        }
      }
    }
  });

  const groups = new Map<number, number[]>();
  prepared.forEach((row) => {
    const root = find(row.index);
    const current = groups.get(root);
    if (current) current.push(row.index);
    else groups.set(root, [row.index]);
  });
  return [...groups.values()];
};

const textOrNull = (value: string | null | undefined): string | null => {
  const trimmed = (value || "").trim();
  return trimmed || null;
};

export const planCanonicalVenues = (
  venues: VenueObservation[],
  location: CanonicalLocationContext,
  existingCanonical: ExistingCanonicalVenue[],
  existingMap: ExistingCanonicalMapRow[],
  createId: () => string = randomUUID
): PlannedCanonicalVenue[] => {
  const locCity = (location.city || "").trim() || null;
  const locState = (location.state || "").trim() || null;
  const locName = locCity || locState || "";

  const prepared: PreparedVenue[] = venues.map((venue, index) => ({
    ...venue,
    index,
    placeholder: isPlaceholderVenue(venue, locCity, locState),
    street: normalizeStreet(venue.address ?? null),
    slug: compareSlug(venue.name),
  }));

  const canonicalById = new Map(
    existingCanonical.map((row) => [row.id, row] as const)
  );
  const mappedCanonical = new Map(
    existingMap.map((row) => [row.venueId, row.canonicalVenueId] as const)
  );
  const usedSlugs = new Set(existingCanonical.map((row) => row.slug));
  const claimed = new Set<string>();

  const clusters = clusterIndexes(prepared, locName).map((indexes) => {
    const members = indexes.map((index) => prepared[index]);
    const ranked = [...members].sort(compareDisplay);
    const displayMember = ranked[0];
    const addressed = ranked.find((member) => member.street) || displayMember;
    const geocoded =
      ranked.find((member) => {
        const latitude = finiteOrNull(member.latitude);
        const longitude = finiteOrNull(member.longitude);
        return latitude !== null && longitude !== null;
      }) || displayMember;
    const candidates = [
      ...new Set(
        members
          .map((member) => mappedCanonical.get(member.venueId))
          .filter((id): id is string => !!id && canonicalById.has(id))
      ),
    ]
      .map((id) => canonicalById.get(id) as ExistingCanonicalVenue)
      .sort((left, right) => {
        const byAge = left.createdAt.localeCompare(right.createdAt);
        if (byAge !== 0) return byAge;
        return left.id.localeCompare(right.id);
      });
    return {
      members,
      ranked,
      displayMember,
      addressed,
      geocoded,
      candidates,
      displayName:
        stripVenueName(displayMember.name) || displayMember.name.trim(),
    };
  });

  clusters.sort((left, right) => {
    const leftAt = left.candidates[0]?.createdAt || "9999";
    const rightAt = right.candidates[0]?.createdAt || "9999";
    if (leftAt !== rightAt) return leftAt.localeCompare(rightAt);
    return left.displayName.localeCompare(right.displayName);
  });

  return clusters.map((cluster) => {
    const reused =
      cluster.candidates.find((candidate) => !claimed.has(candidate.id)) ||
      null;
    const displayName = cluster.displayName || "Venue";
    let id: string;
    let slug: string;
    if (reused) {
      claimed.add(reused.id);
      id = reused.id;
      slug = reused.slug;
    } else {
      id = createId();
      slug = allocateSlug(slugifyVenue(displayName), usedSlugs);
    }
    const street = cluster.addressed.street || "";
    return {
      id,
      slug,
      displayName,
      normalizedStreet: street || null,
      address: textOrNull(cluster.addressed.address),
      city: textOrNull(cluster.addressed.city),
      state: textOrNull(cluster.addressed.state),
      latitude: finiteOrNull(cluster.geocoded.latitude),
      longitude: finiteOrNull(cluster.geocoded.longitude),
      isPlaceholder: cluster.members.every((member) => member.placeholder),
      venueIds: cluster.ranked.map((member) => member.venueId),
      reused: !!reused,
    };
  });
};

const yesterdayUTC = (): string => {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setUTCDate(today.getUTCDate() - 1);
  return yesterday.toISOString().split("T")[0];
};

const getSupabase = async () => {
  const supabaseModule = await import("./supabaseClient");
  return supabaseModule.default;
};

const fetchPaged = async <T>(
  queryPage: (
    from: number,
    to: number
  ) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>
): Promise<T[]> => {
  const rows: T[] = [];
  let from = 0;
  let keepGoing = true;
  while (keepGoing) {
    const { data, error } = await queryPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = data || [];
    batch.forEach((row) => rows.push(row));
    keepGoing = batch.length === PAGE_SIZE;
    from += PAGE_SIZE;
  }
  return rows;
};

const upsertChunks = async (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: { from: (table: string) => any },
  table: string,
  rows: Array<Record<string, unknown>>,
  onConflict: string,
  ignoreDuplicates = false
): Promise<void> => {
  for (let offset = 0; offset < rows.length; offset += UPSERT_CHUNK) {
    const chunk = rows.slice(offset, offset + UPSERT_CHUNK);
    const { error } = await supabase
      .from(table)
      .upsert(chunk, { onConflict, ignoreDuplicates });
    if (error) {
      throw new Error(`${table} upsert failed: ${error.message}`);
    }
  }
};

const canonicalVenueRow = (
  cluster: PlannedCanonicalVenue,
  locationId: number,
  now: string
): Record<string, unknown> => ({
  id: cluster.id,
  location_id: locationId,
  slug: cluster.slug,
  display_name: cluster.displayName,
  normalized_street: cluster.normalizedStreet,
  address: cluster.address,
  city: cluster.city,
  state: cluster.state,
  latitude: cluster.latitude,
  longitude: cluster.longitude,
  is_placeholder: cluster.isPlaceholder,
  updated_at: now,
});

interface PartnerVenueRow {
  id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
}

interface EventVenueRow {
  venue_id: string | null;
  prtnr_venues: PartnerVenueRow | PartnerVenueRow[] | null;
}

const venueFromEvent = (row: EventVenueRow): PartnerVenueRow | null => {
  if (!row.prtnr_venues) return null;
  if (Array.isArray(row.prtnr_venues)) return row.prtnr_venues[0] || null;
  return row.prtnr_venues;
};

export const refreshCanonicalVenuesForLocation = async (
  locationId: number
): Promise<CanonicalRefreshStats> => {
  const supabase = await getSupabase();
  const { data: location, error: locationError } = await supabase
    .from("locations")
    .select("id, city, state")
    .eq("id", locationId)
    .maybeSingle();
  if (locationError) throw new Error(locationError.message);
  if (!location) {
    throw new Error(`Location ${locationId} not found`);
  }

  const eventRows = await fetchPaged<EventVenueRow>((from, to) => {
    const query = supabase
      .from("prtnr_events")
      .select(
        "venue_id, prtnr_venues (id, name, address, city, state, latitude, longitude)"
      )
      .eq("location_id", locationId)
      .gte("date", yesterdayUTC())
      .not("venue_id", "is", null)
      .order("id", { ascending: true })
      .range(from, to);
    return query;
  });

  const observations = new Map<string, VenueObservation>();
  eventRows.forEach((row) => {
    const venue = venueFromEvent(row);
    if (!row.venue_id || !venue?.id) return;
    const existing = observations.get(venue.id);
    if (existing) {
      existing.upcomingCount += 1;
      return;
    }
    observations.set(venue.id, {
      venueId: venue.id,
      name: venue.name || "",
      address: venue.address,
      city: venue.city,
      state: venue.state,
      latitude: venue.latitude,
      longitude: venue.longitude,
      upcomingCount: 1,
    });
  });

  const existingCanonical = await fetchPaged<{
    id: string;
    slug: string;
    created_at: string;
  }>((from, to) => {
    const query = supabase
      .from("canonical_venues")
      .select("id, slug, created_at")
      .eq("location_id", locationId)
      .order("id", { ascending: true })
      .range(from, to);
    return query;
  });
  const existingMap = await fetchPaged<{
    venue_id: string;
    canonical_venue_id: string;
  }>((from, to) => {
    const query = supabase
      .from("prtnr_venue_canonical_map")
      .select("venue_id, canonical_venue_id")
      .eq("location_id", locationId)
      .order("venue_id", { ascending: true })
      .range(from, to);
    return query;
  });

  const planned = planCanonicalVenues(
    [...observations.values()],
    { city: location.city, state: location.state },
    existingCanonical.map((row) => ({
      id: row.id,
      slug: row.slug,
      createdAt: row.created_at,
    })),
    existingMap.map((row) => ({
      venueId: row.venue_id,
      canonicalVenueId: row.canonical_venue_id,
    }))
  );

  const now = new Date().toISOString();
  if (planned.length > 0) {
    const reused = planned.filter((cluster) => cluster.reused);
    const created = planned.filter((cluster) => !cluster.reused);

    if (reused.length > 0) {
      await upsertChunks(
        supabase,
        "canonical_venues",
        reused.map((cluster) => canonicalVenueRow(cluster, locationId, now)),
        "id"
      );
    }

    // Concurrent refreshes can allocate the same new slug. Ignore the loser
    // instead of failing the unique (location_id, slug) constraint.
    if (created.length > 0) {
      await upsertChunks(
        supabase,
        "canonical_venues",
        created.map((cluster) => canonicalVenueRow(cluster, locationId, now)),
        "location_id,slug",
        true
      );
    }

    const storedCanonical = await fetchPaged<{ id: string; slug: string }>(
      (from, to) => {
        const query = supabase
          .from("canonical_venues")
          .select("id, slug")
          .eq("location_id", locationId)
          .order("id", { ascending: true })
          .range(from, to);
        return query;
      }
    );
    const idBySlug = new Map(
      storedCanonical.map((row) => [row.slug, row.id] as const)
    );
    const resolvedCanonicalIds = planned.map((cluster) => {
      const storedId = idBySlug.get(cluster.slug);
      if (!storedId) {
        throw new Error(
          `Canonical venue slug ${cluster.slug} missing after upsert for location ${locationId}`
        );
      }
      return { cluster, canonicalVenueId: storedId };
    });

    await upsertChunks(
      supabase,
      "prtnr_venue_canonical_map",
      resolvedCanonicalIds.flatMap(({ cluster, canonicalVenueId }) => {
        const rows = cluster.venueIds.map((venueId) => ({
          venue_id: venueId,
          location_id: locationId,
          canonical_venue_id: canonicalVenueId,
          updated_at: now,
        }));
        return rows;
      }),
      "venue_id,location_id"
    );
  }

  const stats: CanonicalRefreshStats = {
    locationId,
    venues: observations.size,
    clusters: planned.length,
    placeholders: planned.filter((cluster) => cluster.isPlaceholder).length,
    mapped: planned.reduce((sum, cluster) => sum + cluster.venueIds.length, 0),
  };
  logger.info(
    `Refreshed canonical venues for location ${locationId}: ${stats.venues} venues -> ${stats.clusters} canonical (${stats.placeholders} placeholders)`
  );
  return stats;
};
