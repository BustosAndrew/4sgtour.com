-- 066: the Pro-Recommended page (/pro-recommended) gets a third section, Asia.
--
-- Widens the check on trips.pro_recommended_region (migration 064) to accept
-- 'asia' next to 'europe' and 'americas'. No existing row changes.
--
-- 4sgtour.com only, like 064, but the database is shared with the .de / .at
-- sites, so the number 066 is taken for all three repos.
--
-- Run BEFORE deploying the code that ships with it: the trip forms offer Asia
-- as a section, and saving a trip with it fails until this has run. Needs 064.
-- Safe to run more than once.

alter table public.trips drop constraint if exists trips_pro_recommended_region_check;
alter table public.trips add constraint trips_pro_recommended_region_check
  check (pro_recommended_region in ('europe', 'americas', 'asia'));

comment on column public.trips.pro_recommended_region is
  'Section of the Pro-Recommended page the trip is listed in (europe | americas | asia); null = not listed. Migrations 064, 066.';
