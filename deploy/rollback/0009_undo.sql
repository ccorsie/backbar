-- Restores the "Venue submits requests" policy exactly as created in migration 0002.
DROP POLICY "Venue submits requests" ON public.venue_requests;
CREATE POLICY "Venue submits requests" ON public.venue_requests FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND venue_id = public.my_venue_id() AND status = 'submitted');
