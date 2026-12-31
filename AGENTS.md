# AGENTS.md — GrooveRooster Events API

Read this file and the existing [coding conventions](.github/copilot-instructions.md) before making changes.

## Lean Data Calls

Production runs as one long-lived Node process on sdm.hdxen.com, and the frontend sits behind Cloudflare. The database is Supabase Free.

- **Limit queries and select only needed fields.** Give every list query a `.limit()` or paginate it with `.range()` and stable ordering, as in [`src/api/events.ts`](src/api/events.ts) (`PAGE_SIZE`, `EVENT_SELECT`). Do not use `select('*')` on large tables such as `prtnr_events`, `prtnr_venues`, `prtnr_artists`, or `prtnr_event_artists`.
- **Cap fan-out.** Do not issue one call per item across an unbounded list. Use batched queries, and process the rest serially or with a fixed concurrency limit; `Promise.all` over a growing list is not a limit. See the chunked queries in [`src/api/events.ts`](src/api/events.ts).
- **Queue background work.** Run background work through a bounded in-process queue with a maximum size, deduplication, failure cooldowns, and timeouts. Do not start untracked background work from a request. Follow [`src/services/cityRefreshQueue.ts`](src/services/cityRefreshQueue.ts) and [`src/services/artistBioQueue.ts`](src/services/artistBioQueue.ts), and keep those two queues separate.
- **Set a timeout on every upstream call,** including retries and Supabase requests. Use Axios `timeout`, as in [`src/services/ticketmaster.ts`](src/services/ticketmaster.ts) and [`src/services/edmTrain.ts`](src/services/edmTrain.ts), or abort `fetch` requests, as `fetchWikiJson` does in [`src/services/wikipediaBio.ts`](src/services/wikipediaBio.ts).
- **Log errors as `{ err }`.** Use `logger` from [`src/services/logger.ts`](src/services/logger.ts), for example `logger.error({ err }, "Request failed")`. Its `err` serializer redacts the Ticketmaster `apikey` in error messages and leaves out raw Axios config. Never log secrets, API keys, tokens, or raw Axios error or request objects, including under another log key such as `error`.
- **Report added load in every PR.** State any added server, upstream API, or database load and its rough cost (for example, queries per request, retries, and background calls per refresh), or write `Server load: none`.
