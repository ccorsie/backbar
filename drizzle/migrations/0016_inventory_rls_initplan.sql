-- Same access rules as 0010, 0011 and 0013, rewritten so the session helpers run once per query instead of once per row. Each helper call is wrapped in a scalar subquery, which Postgres evaluates once (an InitPlan). Meaning is unchanged: Super Admin reads all; everyone else reads their own active venue or organisation only, and only for the listed roles. A venue-less user, or one at an inactive or deleted venue, still gets nothing, because my_venue_id() and my_org_id() are then null and a comparison with null is never true.

DROP POLICY "Admins and members read organisation" ON public.organisations;
CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR id = (SELECT public.my_org_id()));

DROP POLICY "Read own organisation ingredients" ON public.ingredients;
CREATE POLICY "Read own organisation ingredients" ON public.ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue inventory" ON public.venue_ingredients;
CREATE POLICY "Read own venue inventory" ON public.venue_ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue movements" ON public.stock_movements;
CREATE POLICY "Read own venue movements" ON public.stock_movements FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue requests" ON public.stock_item_requests;
CREATE POLICY "Read own venue requests" ON public.stock_item_requests FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

-- Costs: Super Admin, and Venue Managers and Supervisors for their own venue or organisation.
DROP POLICY "Read own organisation reference prices" ON public.ingredient_costs;
CREATE POLICY "Read own organisation reference prices" ON public.ingredient_costs FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (EXISTS (SELECT 1 FROM public.ingredients i WHERE i.id = ingredient_id AND i.organisation_id = (SELECT public.my_org_id())) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));

DROP POLICY "Read own venue costs" ON public.venue_ingredient_costs;
CREATE POLICY "Read own venue costs" ON public.venue_ingredient_costs FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (EXISTS (SELECT 1 FROM public.venue_ingredients vi WHERE vi.id = venue_ingredient_id AND vi.venue_id = (SELECT public.my_venue_id())) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
