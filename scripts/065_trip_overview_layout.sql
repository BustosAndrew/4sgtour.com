-- 065: Structured trip overviews, laid out like a tournament event page.
--
-- Until now a trip's overview was one free-text block (overview_content, or
-- description when that was empty). The trip page now shows the same sections
-- as a tournament event: an intro, Trip Highlights (the existing
-- trips.highlights), Golf Courses (trip_golf_courses), a day-by-day Travel
-- Itinerary, What's Included / Not Included, Accommodations and Packages.
--
-- Additive only: overview_content and description are kept, and the page falls
-- back to them for a trip whose new fields are empty.
--
-- Must run BEFORE the code that reads these columns ships: the trip page
-- selects trip_itinerary_days, and the trip forms write the new columns.

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS overview_intro text[],
  ADD COLUMN IF NOT EXISTS overview_intro_ko text[],
  ADD COLUMN IF NOT EXISTS overview_intro_de text[],
  ADD COLUMN IF NOT EXISTS trip_includes text[],
  ADD COLUMN IF NOT EXISTS trip_includes_ko text[],
  ADD COLUMN IF NOT EXISTS trip_includes_de text[],
  ADD COLUMN IF NOT EXISTS trip_excludes text[],
  ADD COLUMN IF NOT EXISTS trip_excludes_ko text[],
  ADD COLUMN IF NOT EXISTS trip_excludes_de text[];

COMMENT ON COLUMN public.trips.overview_intro IS
  'Intro paragraphs at the top of the trip page (one array item per paragraph).';
COMMENT ON COLUMN public.trips.trip_includes IS
  'What''s Included list on the trip page.';
COMMENT ON COLUMN public.trips.trip_excludes IS
  'What''s Not Included list on the trip page.';

CREATE TABLE IF NOT EXISTS public.trip_itinerary_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  display_order integer NOT NULL DEFAULT 0,
  title text NOT NULL,
  title_ko text,
  title_de text,
  content text,
  content_ko text,
  content_de text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trip_itinerary_days_trip_id_idx
  ON public.trip_itinerary_days (trip_id, display_order);

ALTER TABLE public.trip_itinerary_days ENABLE ROW LEVEL SECURITY;

-- Public read, admin write — the same as the other trip child tables.
DROP POLICY IF EXISTS "trip_itinerary_days_select_all" ON public.trip_itinerary_days;
CREATE POLICY "trip_itinerary_days_select_all" ON public.trip_itinerary_days
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "trip_itinerary_days_insert_admin" ON public.trip_itinerary_days;
CREATE POLICY "trip_itinerary_days_insert_admin" ON public.trip_itinerary_days
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND user_type = 'admin')
  );

DROP POLICY IF EXISTS "trip_itinerary_days_update_admin" ON public.trip_itinerary_days;
CREATE POLICY "trip_itinerary_days_update_admin" ON public.trip_itinerary_days
  FOR UPDATE USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND user_type = 'admin')
  );

DROP POLICY IF EXISTS "trip_itinerary_days_delete_admin" ON public.trip_itinerary_days;
CREATE POLICY "trip_itinerary_days_delete_admin" ON public.trip_itinerary_days
  FOR DELETE USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND user_type = 'admin')
  );
