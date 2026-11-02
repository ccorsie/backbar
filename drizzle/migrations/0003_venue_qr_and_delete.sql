ALTER TABLE public.venues ADD COLUMN public_token uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.venues ADD COLUMN deleted_at timestamptz;
CREATE UNIQUE INDEX venues_public_token_key ON public.venues(public_token);
GRANT DELETE ON public.venues TO authenticated;
CREATE OR REPLACE FUNCTION public.my_venue_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ select m.venue_id from public.venue_members m join public.venues v on v.id = m.venue_id where m.user_id = auth.uid() and v.active and v.deleted_at is null $$;
CREATE POLICY "Anyone reads cocktail images" ON storage.objects FOR SELECT USING (bucket_id = 'cocktail-images');
CREATE POLICY "Admins upload cocktail images" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'cocktail-images' AND public.has_role(auth.uid(),'admin'));
CREATE POLICY "Admins update cocktail images" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'cocktail-images' AND public.has_role(auth.uid(),'admin'));
CREATE POLICY "Admins delete cocktail images" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'cocktail-images' AND public.has_role(auth.uid(),'admin'));