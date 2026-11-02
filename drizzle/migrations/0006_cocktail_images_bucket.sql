-- Private photo bucket. On Lovable Cloud this was created by hand outside the
-- migrations; Back Bar 2.0 creates it here. 2 MiB per object, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cocktail-images', 'cocktail-images', false, 2097152, array['image/webp','image/jpeg','image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
