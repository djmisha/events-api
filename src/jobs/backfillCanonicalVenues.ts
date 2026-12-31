/**
 * One-time backfill: build canonical venues for every location.
 * Safe to re-run. Existing slugs are left unchanged.
 */

import supabase from "../services/supabaseClient";
import logger from "../services/logger";
import { refreshCanonicalVenuesForLocation } from "../services/canonicalVenues";

interface LocationRow {
  id: number;
  city: string | null;
  state: string | null;
}

const fetchLocations = async (): Promise<LocationRow[]> => {
  const pageSize = 1000;
  const rows: LocationRow[] = [];
  let from = 0;
  let keepGoing = true;
  while (keepGoing) {
    const { data, error } = await supabase
      .from("locations")
      .select("id, city, state")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const batch = data || [];
    batch.forEach((row) => {
      const id = Number(row.id);
      if (Number.isFinite(id)) {
        rows.push({ id, city: row.city, state: row.state });
      }
    });
    keepGoing = batch.length === pageSize;
    from += pageSize;
  }
  return rows;
};

const run = async (): Promise<void> => {
  const locations = await fetchLocations();
  logger.info(`Backfilling canonical venues for ${locations.length} locations`);

  let ok = 0;
  let failed = 0;
  let venues = 0;
  let clusters = 0;
  let placeholders = 0;

  for (let index = 0; index < locations.length; index += 1) {
    const loc = locations[index];
    const label = loc.city || loc.state || String(loc.id);
    try {
      const stats = await refreshCanonicalVenuesForLocation(loc.id);
      ok += 1;
      venues += stats.venues;
      clusters += stats.clusters;
      placeholders += stats.placeholders;
      logger.info(
        `Canonical venues ${label} (${loc.id}): ${stats.venues} venues -> ${stats.clusters} canonical (${stats.placeholders} placeholders)`
      );
    } catch (error) {
      failed += 1;
      logger.error(
        {
          error: error instanceof Error ? error.message : String(error),
          locationId: loc.id,
        },
        `Canonical venue backfill failed for ${label} (${loc.id})`
      );
    }
  }

  logger.info(
    `Backfill complete: ${ok} locations refreshed, ${failed} failed, ${venues} venue rows, ${clusters} canonical venues, ${placeholders} placeholders`
  );
  if (failed > 0) process.exit(1);
};

run().catch((error) => {
  logger.error(
    {
      error: error instanceof Error ? error.message : String(error),
    },
    "Canonical venue backfill failed"
  );
  process.exit(1);
});
