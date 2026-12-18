-- Canonical venue identities for per-city venue pages.
-- Refreshed from the existing per-city partner fetch (not a live SQL view).
-- locations.id is bigint; an integer column cannot reference it.

CREATE TABLE IF NOT EXISTS public.canonical_venues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id bigint NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  slug text NOT NULL,
  display_name text NOT NULL,
  normalized_street text,
  address text,
  city text,
  state text,
  latitude double precision,
  longitude double precision,
  is_placeholder boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT canonical_venues_location_slug_unique UNIQUE (location_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_canonical_venues_location_id
  ON public.canonical_venues (location_id);

CREATE INDEX IF NOT EXISTS idx_canonical_venues_loc_street
  ON public.canonical_venues (location_id, normalized_street)
  WHERE normalized_street IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.prtnr_venue_canonical_map (
  venue_id uuid NOT NULL REFERENCES public.prtnr_venues(id) ON DELETE CASCADE,
  location_id bigint NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  canonical_venue_id uuid NOT NULL REFERENCES public.canonical_venues(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, location_id)
);

CREATE INDEX IF NOT EXISTS idx_prtnr_venue_canonical_map_canonical_id
  ON public.prtnr_venue_canonical_map (canonical_venue_id);

ALTER TABLE public.canonical_venues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prtnr_venue_canonical_map ENABLE ROW LEVEL SECURITY;

CREATE POLICY canonical_venues_public_read
  ON public.canonical_venues FOR SELECT USING (true);

CREATE POLICY prtnr_venue_canonical_map_public_read
  ON public.prtnr_venue_canonical_map FOR SELECT USING (true);

-- Match prtnr_venues: anon/authenticated can read; writes stay on the service role.
GRANT SELECT ON public.canonical_venues TO anon, authenticated;
GRANT SELECT ON public.prtnr_venue_canonical_map TO anon, authenticated;
