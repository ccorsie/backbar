-- Restores the "Venue submits requests" check exactly as created in migration 0002.
ALTER POLICY "Venue submits requests" ON public.venue_requests
  WITH CHECK (user_id = auth.uid() AND venue_id = public.my_venue_id() AND status = 'submitted');
