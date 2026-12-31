-- Progressive Wikipedia artist bios, read and written server-side by events-api only.
-- Applying this migration to production Supabase requires Misha's explicit approval.

CREATE TABLE IF NOT EXISTS public.artist_bios (
  edmtrain_id integer PRIMARY KEY,
  artist_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('matched', 'no_match')),
  title text,
  excerpt text,
  source_url text,
  license text NOT NULL DEFAULT 'CC BY-SA 4.0',
  fetched_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT artist_bios_status_fields_check CHECK (
    (status = 'matched' AND excerpt IS NOT NULL AND source_url IS NOT NULL)
    OR (status = 'no_match' AND excerpt IS NULL AND source_url IS NULL)
  )
);

ALTER TABLE public.artist_bios ENABLE ROW LEVEL SECURITY;

-- No anon/authenticated policies or GRANTs: service_role (events-api) only.
REVOKE ALL ON public.artist_bios FROM anon, authenticated;
