-- Apply only after the role-aware code is live: Viewers can no longer insert requests.
DROP POLICY "Venue submits requests" ON public.venue_requests;
CREATE POLICY "Venue submits requests" ON public.venue_requests FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender}') AND status = 'submitted');
