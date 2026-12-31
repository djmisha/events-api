import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FetchLike,
  FetchLikeInit,
  WIKIPEDIA_LICENSE,
  WIKIPEDIA_USER_AGENT,
  isVerifiedMusicAct,
  lookupArtistBioOnWikipedia,
  trimExcerpt,
} from "../wikipediaBio";

type MockResponse = {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<any>;
};

function jsonResponse(
  data: unknown,
  status = 200,
  headerMap: Record<string, string> = {}
): MockResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name: string) {
        const key = Object.keys(headerMap).find(
          (h) => h.toLowerCase() === name.toLowerCase()
        );
        return key ? headerMap[key] : null;
      },
    },
    async json() {
      return data;
    },
  };
}

function summaryPayload(opts: {
  title: string;
  description: string;
  extract: string;
  type?: string;
  page?: string;
}) {
  return {
    type: opts.type || "standard",
    title: opts.title,
    description: opts.description,
    extract: opts.extract,
    content_urls: {
      desktop: {
        page:
          opts.page ||
          `https://en.wikipedia.org/wiki/${encodeURIComponent(opts.title.replace(/ /g, "_"))}`,
      },
    },
  };
}

function mockWikiFetch(opts: {
  searchTitles: string[];
  summaries: Record<string, ReturnType<typeof summaryPayload> | 404>;
  onCall?: (url: string, init?: FetchLikeInit) => void;
}): { fetchImpl: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(url);
    opts.onCall?.(url, init);
    if (url.includes("/w/api.php")) {
      return jsonResponse({
        query: { search: opts.searchTitles.map((title) => ({ title })) },
      });
    }
    const encoded = url.split("/page/summary/")[1] || "";
    const title = decodeURIComponent(encoded).replace(/_/g, " ");
    const summary =
      opts.summaries[title] ||
      opts.summaries[decodeURIComponent(encoded)] ||
      404;
    if (summary === 404) {
      return jsonResponse(null, 404);
    }
    return jsonResponse(summary);
  };
  return { fetchImpl, calls };
}

const ILLENIUM_EXTRACT =
  "Nicholas D. Miller, known professionally as Illenium, is an American DJ, musician, and record producer. He is known for blending electronic music with emotional songwriting. His albums have charted on the Billboard 200.";

describe("music-act guard positives", () => {
  it("matches ILLENIUM as a verified music act", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Illenium"],
      summaries: {
        Illenium: summaryPayload({
          title: "Illenium",
          description:
            "American musician, DJ, producer, and songwriter (born 1990)",
          extract: ILLENIUM_EXTRACT,
          page: "https://en.wikipedia.org/wiki/Illenium",
        }),
      },
    });

    const result = await lookupArtistBioOnWikipedia("ILLENIUM", fetchImpl);
    assert.equal(result.status, "matched");
    if (result.status === "matched") {
      assert.ok(result.excerpt.length <= 450);
      const sentences = result.excerpt.split(/(?<=[.!?])\s+/).filter(Boolean);
      assert.ok(sentences.length >= 2 && sentences.length <= 3);
      assert.equal(result.license, WIKIPEDIA_LICENSE);
      assert.equal(result.license, "CC BY-SA 4.0");
    }
  });

  it("matches Alan Walker the Norwegian DJ", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Alan Walker"],
      summaries: {
        "Alan Walker": summaryPayload({
          title: "Alan Walker",
          description: "Norwegian DJ and music producer (born 1997)",
          extract:
            "Alan Walker is a Norwegian DJ and music producer. He rose to fame with the 2015 single Faded. Walker has released music in the electronic genre.",
        }),
      },
    });

    const result = await lookupArtistBioOnWikipedia("Alan Walker", fetchImpl);
    assert.equal(result.status, "matched");
  });

  it("matches CHVRCHES", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Chvrches"],
      summaries: {
        Chvrches: summaryPayload({
          title: "Chvrches",
          description: "Scottish synthpop group",
          extract:
            "Chvrches are a Scottish synthpop band from Glasgow. The group consists of Lauren Mayberry, Iain Cook, and Martin Doherty. They formed in 2011.",
        }),
      },
    });

    const result = await lookupArtistBioOnWikipedia("CHVRCHES", fetchImpl);
    assert.equal(result.status, "matched");
  });

  it("matches Sub Zero Project", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Sub Zero Project"],
      summaries: {
        "Sub Zero Project": summaryPayload({
          title: "Sub Zero Project",
          description: "Dutch music duo",
          extract:
            "Sub Zero Project is a Dutch music duo. They produce hardstyle and rawstyle tracks. The duo formed in the Netherlands.",
        }),
      },
    });

    const result = await lookupArtistBioOnWikipedia(
      "Sub Zero Project",
      fetchImpl
    );
    assert.equal(result.status, "matched");
  });
});

describe("music-act guard negatives / homonyms", () => {
  it("rejects Two Friends (1986 film)", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Two Friends (1986 film)"],
      summaries: {
        "Two Friends (1986 film)": summaryPayload({
          title: "Two Friends (1986 film)",
          description: "Film",
          extract:
            "Two Friends is a 1986 Australian television film directed by Jane Campion.",
        }),
        "Two Friends": 404,
        "Two Friends (DJ)": 404,
        "Two Friends (musician)": 404,
        "Two Friends (band)": 404,
      },
    });

    const result = await lookupArtistBioOnWikipedia("Two Friends", fetchImpl);
    assert.equal(result.status, "no_match");
  });

  it("rejects Doc Martin (baseball)", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Doc Martin (baseball)"],
      summaries: {
        "Doc Martin (baseball)": summaryPayload({
          title: "Doc Martin (baseball)",
          description: "American baseball player",
          extract:
            "Doc Martin was an American baseball player who played in the major leagues.",
        }),
        "Doc Martin": 404,
        "Doc Martin (DJ)": 404,
        "Doc Martin (musician)": 404,
        "Doc Martin (band)": 404,
      },
    });

    const result = await lookupArtistBioOnWikipedia("Doc Martin", fetchImpl);
    assert.equal(result.status, "no_match");
  });

  it("rejects Alan Walker the Canadian music historian", async () => {
    assert.equal(
      isVerifiedMusicAct(
        "Canadian music historian",
        "Alan Walker was a Canadian music historian."
      ),
      false
    );

    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Alan Walker"],
      summaries: {
        "Alan Walker": summaryPayload({
          title: "Alan Walker",
          description: "Canadian music historian",
          extract:
            "Alan Walker was a Canadian music historian and biographer of classical composers.",
        }),
        "Alan Walker (DJ)": 404,
        "Alan Walker (musician)": 404,
        "Alan Walker (band)": 404,
      },
    });

    const result = await lookupArtistBioOnWikipedia("Alan Walker", fetchImpl);
    assert.equal(result.status, "no_match");
  });

  it("rejects a disambiguation page", async () => {
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Discovery"],
      summaries: {
        Discovery: summaryPayload({
          title: "Discovery",
          description: "Topics referred to by the same term",
          extract: "Discovery may refer to:",
          type: "disambiguation",
        }),
        "Discovery (DJ)": 404,
        "Discovery (musician)": 404,
        "Discovery (band)": 404,
      },
    });

    const result = await lookupArtistBioOnWikipedia("Discovery", fetchImpl);
    assert.equal(result.status, "no_match");
  });

  it("returns no_match for placeholder names with 0 HTTP calls", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      throw new Error("Wikipedia should not be called for placeholders");
    };

    const tba = await lookupArtistBioOnWikipedia("TBA", fetchImpl);
    const various = await lookupArtistBioOnWikipedia(
      "Various Artists",
      fetchImpl
    );
    assert.equal(tba.status, "no_match");
    assert.equal(various.status, "no_match");
    assert.equal(calls, 0);
  });
});

describe("excerpt trimming", () => {
  it("trims a 5-sentence extract to 2-3 sentences within 450 chars", () => {
    const extract = [
      "First sentence is about the artist.",
      "Second sentence adds career detail.",
      "Third sentence covers a notable release.",
      "Fourth sentence should be dropped.",
      "Fifth sentence should also be dropped.",
    ].join(" ");
    const trimmed = trimExcerpt(extract);
    const sentences = trimmed.split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 3);
    assert.ok(trimmed.length <= 450);
    assert.equal(trimmed.includes("Fourth sentence"), false);
  });

  it("truncates an overlong single sentence at a word boundary with …", () => {
    const long = `${"word ".repeat(120)}end.`;
    const trimmed = trimExcerpt(long, 450);
    assert.ok(trimmed.length <= 450);
    assert.equal(trimmed.endsWith("…"), true);
    assert.equal(trimmed.includes("  "), false);
  });
});

describe("Wikipedia request etiquette", () => {
  it("sends the compliant User-Agent and gzip encoding with no API key", async () => {
    const seen: Array<Record<string, string>> = [];
    const { fetchImpl } = mockWikiFetch({
      searchTitles: ["Illenium"],
      summaries: {
        Illenium: summaryPayload({
          title: "Illenium",
          description:
            "American musician, DJ, producer, and songwriter (born 1990)",
          extract: ILLENIUM_EXTRACT,
        }),
      },
      onCall(_url, init) {
        const headers = (init?.headers || {}) as Record<string, string>;
        seen.push(headers);
      },
    });

    await lookupArtistBioOnWikipedia("ILLENIUM", fetchImpl);
    assert.ok(seen.length > 0);
    seen.forEach((headers) => {
      assert.equal(headers["User-Agent"], WIKIPEDIA_USER_AGENT);
      assert.equal(headers["Accept-Encoding"], "gzip");
      assert.equal(headers.Authorization, undefined);
    });
  });
});
