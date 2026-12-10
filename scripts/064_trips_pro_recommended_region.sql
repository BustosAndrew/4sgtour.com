-- 064: trips can be listed on the Pro-Recommended page (/pro-recommended,
-- "Golf Tours Recommended by Pro Golfer Na Yeon Choi").
--
-- trips.pro_recommended_region says which of the page's two sections the
-- trip appears in; null means it isn't on the page. Set on the first step of
-- the trip create / edit forms (4sgtour.com only). The trip keeps its normal
-- page at /trips/[slug] and still appears in the regular listings.
--
-- 4sgtour.com only: the .de / .at repos don't have this file or read the
-- column, but they share this database, so the number 064 is taken for all
-- three repos.
--
-- Run BEFORE deploying the code that ships with it: the trip forms write the
-- column, so without it creating or saving a trip fails. Safe to run more
-- than once.

alter table public.trips
  add column if not exists pro_recommended_region text;

alter table public.trips drop constraint if exists trips_pro_recommended_region_check;
alter table public.trips add constraint trips_pro_recommended_region_check
  check (pro_recommended_region in ('europe', 'americas'));

create index if not exists trips_pro_recommended_region_idx
  on public.trips (pro_recommended_region)
  where pro_recommended_region is not null;

comment on column public.trips.pro_recommended_region is
  'Section of the Pro-Recommended page the trip is listed in (europe | americas); null = not listed. Migration 064.';
