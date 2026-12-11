-- Campus photos bucket (campus quad archive, milestone 1).
--
-- Holds one curated, openly licensed campus photo per school, optimized to
-- 960x640 WebP and JPEG by tools/quads/. Objects are content-addressed
-- (quads/<school_id>.<hash8>.webp) and served with immutable cache headers.
-- Attribution (author, license, Commons source) lives in data/campus-quads.json.
--
-- Public read only. There are no insert/update/delete policies for anon or
-- authenticated: writes use the service_role key, which bypasses RLS.

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'campus-photos',
  'campus-photos',
  true,
  2097152,  -- 2 MB per file; optimized photos are roughly 60-200 KB
  array['image/webp', 'image/jpeg']
)
on conflict (id) do nothing;

create policy "public read campus-photos bucket"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'campus-photos');
