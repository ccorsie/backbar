-- Apply only after the role-aware code is live: Viewers can no longer insert requests. ALTER rather than drop and recreate, so there is no moment without the policy.
ALTER POLICY "Venue submits requests" ON public.venue_requests
  WITH CHECK (user_id = auth.uid() AND public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender}') AND status = 'submitted');
