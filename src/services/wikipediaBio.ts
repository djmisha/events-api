/* eslint-disable max-classes-per-file */

export const WIKIPEDIA_USER_AGENT =
  "GrooveRooster/1.0 (https://www.grooverooster.com/privacy-policy)";
export const WIKIPEDIA_LICENSE = "CC BY-SA 4.0";
export const MAX_EXCERPT_CHARS = 450;
const MAX_SUMMARY_FETCHES = 5;
const REQUEST_TIMEOUT_MS = 10_000;

const PLACEHOLDER_NAMES = new Set([
  "tba",
  "tbd",
  "to be announced",
  "special guest",
  "special guests",
  "secret guest",
  "secret guests",
  "mystery guest",
  "various artists",
]);

const MUSIC_ACT_REGEX =
  /\b(dj|musician|record producer|music producer|electronic|band|music duo|musical duo|music group|musical artist|singer|rapper|vocalist|songwriter|composer|remixer|edm|house|techno|dubstep|trance|hardstyle|synthpop|drum and bass|disco)\b/i;

const NON_MUSIC_ACT_REGEX =
  /\b(film|television|tv series|baseball|footballer|cricketer|politician|music historian|musicologist|album by|song by|single by|video game|novel|village|commune|species|episode)\b/i;

export class WikipediaRateLimitError extends Error {
  retryAfterMs?: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = "WikipediaRateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class WikipediaTransientError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "WikipediaTransientError";
    this.status = status;
  }
}

export type WikipediaLookupResult =
  | {
      status: "matched";
      title: string;
      excerpt: string;
      sourceUrl: string;
      license: string;
    }
  | { status: "no_match" };

export type FetchLikeInit = {
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export type FetchLike = (
  url: string,
  init?: FetchLikeInit
) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<any>;
}>;

export function normalizeArtistKey(name: string): string {
  return (name || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

export function stripTrailingParens(title: string): string {
  return (title || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
}

export function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export function isVerifiedMusicAct(
  description: string | undefined,
  extract: string | undefined
): boolean {
  const desc = (description || "").trim();
  const lead = (extract || "").trim().slice(0, 400);
  const firstSentence = lead.split(/(?<=[.!?])\s+/)[0] || "";

  if (
    NON_MUSIC_ACT_REGEX.test(desc) ||
    NON_MUSIC_ACT_REGEX.test(firstSentence)
  ) {
    return false;
  }
  return MUSIC_ACT_REGEX.test(`${desc} ${lead}`);
}

export function trimExcerpt(raw: string, maxChars = MAX_EXCERPT_CHARS): string {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";

  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = "";
  let count = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i];
    if (count >= 3) break;
    const candidate = out ? `${out} ${s}` : s;
    if (candidate.length <= maxChars) {
      out = candidate;
      count += 1;
    } else if (count === 0) {
      const cut = s
        .slice(0, maxChars - 1)
        .replace(/\s+\S*$/, "")
        .trim();
      return `${cut || s.slice(0, maxChars - 1)}…`;
    } else {
      break;
    }
  }
  return out;
}

async function fetchWikiJson(
  url: string,
  fetchImpl: FetchLike
): Promise<{ status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: {
        "User-Agent": WIKIPEDIA_USER_AGENT,
        Accept: "application/json",
        "Accept-Encoding": "gzip",
      },
      signal: controller.signal,
    });

    if (res.status === 429) {
      throw new WikipediaRateLimitError(
        `Wikipedia HTTP 429 for ${url}`,
        parseRetryAfterMs(res.headers.get("retry-after"))
      );
    }
    if (res.status === 404) {
      return { status: 404, data: null };
    }
    if (res.status >= 500 || !res.ok) {
      throw new WikipediaTransientError(
        `Wikipedia HTTP ${res.status} for ${url}`,
        res.status
      );
    }

    const data = await res.json();
    if (data?.error?.code === "ratelimited") {
      throw new WikipediaRateLimitError(
        "Wikipedia API ratelimited error",
        parseRetryAfterMs(res.headers.get("retry-after"))
      );
    }
    return { status: res.status, data };
  } catch (err) {
    if (
      err instanceof WikipediaRateLimitError ||
      err instanceof WikipediaTransientError
    ) {
      throw err;
    }
    throw new WikipediaTransientError(
      `Wikipedia request failed: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupArtistBioOnWikipedia(
  artistName: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<WikipediaLookupResult> {
  const trimmed = (artistName || "").trim();
  const targetKey = normalizeArtistKey(trimmed);
  if (!targetKey || PLACEHOLDER_NAMES.has(trimmed.toLowerCase())) {
    return { status: "no_match" };
  }

  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    `"${trimmed}"`
  )}&format=json&srlimit=5`;
  const { data: searchData } = await fetchWikiJson(searchUrl, fetchImpl);
  const hits: Array<{ title?: string }> = searchData?.query?.search || [];

  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (title: string) => {
    const key = title.toLowerCase();
    if (!seen.has(key) && candidates.length < MAX_SUMMARY_FETCHES) {
      seen.add(key);
      candidates.push(title);
    }
  };

  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    if (
      hit.title &&
      normalizeArtistKey(stripTrailingParens(hit.title)) === targetKey
    ) {
      addCandidate(hit.title);
    }
  }
  const fallbacks = [
    trimmed,
    `${trimmed} (DJ)`,
    `${trimmed} (musician)`,
    `${trimmed} (band)`,
  ];
  for (let i = 0; i < fallbacks.length; i += 1) {
    addCandidate(fallbacks[i]);
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const title = candidates[i];
    const encoded = encodeURIComponent(title.replace(/ /g, "_"));
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`;
    const { status, data } = await fetchWikiJson(summaryUrl, fetchImpl);
    if (status === 200 && data && data.type !== "disambiguation") {
      const resolvedTitle: string = data.title || title;
      if (
        normalizeArtistKey(stripTrailingParens(resolvedTitle)) === targetKey
      ) {
        const extract = trimExcerpt(data.extract || "");
        const sourceUrl: string | undefined = data.content_urls?.desktop?.page;
        if (
          extract &&
          sourceUrl &&
          isVerifiedMusicAct(data.description, data.extract)
        ) {
          return {
            status: "matched",
            title: resolvedTitle,
            excerpt: extract,
            sourceUrl,
            license: WIKIPEDIA_LICENSE,
          };
        }
      }
    }
  }

  return { status: "no_match" };
}
