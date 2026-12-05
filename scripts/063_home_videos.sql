-- 063: homepage videos become admin-managed (Admin → Videos).
--
-- The homepage shows one large "featured" video and a row of "journey"
-- videos. The files live in Vercel Blob (they used to be in the repo, under
-- public/videos); each row here points at a video and its poster image.
-- All three sites share this table, so a change in any site's admin shows on
-- all three homepages.
--
-- Seeds the four videos that were hard-coded in app/page.tsx, so the homepage
-- looks the same before and after. Until this runs, the homepage falls back to
-- those same four (lib/home-videos.ts), but Admin → Videos can't load or save.
-- Safe to run more than once.

create table if not exists public.home_videos (
  id uuid primary key default gen_random_uuid(),
  -- 'featured': the single large video; 'journey': the row beneath it.
  section text not null check (section in ('featured', 'journey')),
  position integer not null default 0,
  video_url text not null,
  poster_url text,
  -- Admin-facing name (usually the uploaded file's name); not shown publicly.
  label text,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

-- At most one featured video.
create unique index if not exists home_videos_one_featured
  on public.home_videos (section)
  where section = 'featured';

create index if not exists home_videos_section_position
  on public.home_videos (section, position);

alter table public.home_videos enable row level security;

drop policy if exists "Anyone can read home videos" on public.home_videos;
create policy "Anyone can read home videos" on public.home_videos
  for select
  using (true);

drop policy if exists "Admins can create home videos" on public.home_videos;
create policy "Admins can create home videos" on public.home_videos
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.profiles
      where profiles.id = auth.uid()
      and profiles.user_type = 'admin'
    )
  );

drop policy if exists "Admins can update home videos" on public.home_videos;
create policy "Admins can update home videos" on public.home_videos
  for update
  to authenticated
  using (
    exists (
      select 1 from public.profiles
      where profiles.id = auth.uid()
      and profiles.user_type = 'admin'
    )
  )
  with check (
    exists (
      select 1 from public.profiles
      where profiles.id = auth.uid()
      and profiles.user_type = 'admin'
    )
  );

drop policy if exists "Admins can delete home videos" on public.home_videos;
create policy "Admins can delete home videos" on public.home_videos
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.profiles
      where profiles.id = auth.uid()
      and profiles.user_type = 'admin'
    )
  );

comment on table public.home_videos is
  'Homepage videos (files in Vercel Blob), managed at Admin → Videos. Migration 063.';

-- Seed the videos the homepage already shows, only into an empty table.
insert into public.home_videos (section, position, video_url, poster_url, label)
select v.section, v.position, v.video_url, v.poster_url, v.label
from (
  values
    ('featured', 0,
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid1.mp4',
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid1-poster.jpg',
      'vid1.mp4'),
    ('journey', 0,
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid2.mp4',
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid2-poster.jpg',
      'vid2.mp4'),
    ('journey', 1,
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid3.mp4',
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid3-poster.jpg',
      'vid3.mp4'),
    ('journey', 2,
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid4.mp4',
      'https://93cn3sisackjeqxo.public.blob.vercel-storage.com/home-videos/vid4-poster.jpg',
      'vid4.mp4')
) as v (section, position, video_url, poster_url, label)
where not exists (select 1 from public.home_videos);
