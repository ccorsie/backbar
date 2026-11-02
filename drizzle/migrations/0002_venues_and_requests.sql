CREATE TABLE public.venues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  menus text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.venues TO authenticated;
GRANT ALL ON public.venues TO service_role;
ALTER TABLE public.venues ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.venue_members (
  user_id uuid PRIMARY KEY,
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.venue_members TO authenticated;
GRANT ALL ON public.venue_members TO service_role;
ALTER TABLE public.venue_members ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.venue_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE CASCADE,
  venue_name text NOT NULL,
  user_id uuid NOT NULL,
  user_email text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','in_progress','fulfilled','cancelled')),
  notes text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  client_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.venue_requests TO authenticated;
GRANT ALL ON public.venue_requests TO service_role;
ALTER TABLE public.venue_requests ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.my_venue_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT m.venue_id FROM public.venue_members m JOIN public.venues v ON v.id = m.venue_id WHERE m.user_id = auth.uid() AND v.active $$;
GRANT EXECUTE ON FUNCTION public.my_venue_id() TO authenticated;

CREATE POLICY "Admins manage venues" ON public.venues FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
CREATE POLICY "Members read own venue" ON public.venues FOR SELECT TO authenticated USING (id = public.my_venue_id());

CREATE POLICY "Admins manage members" ON public.venue_members FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
CREATE POLICY "Users read own membership" ON public.venue_members FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE POLICY "Admins read requests" ON public.venue_requests FOR SELECT TO authenticated USING (public.has_role(auth.uid(),'admin'));
CREATE POLICY "Admins update requests" ON public.venue_requests FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
CREATE POLICY "Venue reads own requests" ON public.venue_requests FOR SELECT TO authenticated USING (venue_id = public.my_venue_id());
CREATE POLICY "Venue submits requests" ON public.venue_requests FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND venue_id = public.my_venue_id() AND status = 'submitted');

-- Venue users no longer read the whole bar; they get only their menus through the app server.
DROP POLICY "Signed-in users read bar" ON public.bar_state;
CREATE POLICY "Admins read bar" ON public.bar_state FOR SELECT TO authenticated USING (public.has_role(auth.uid(),'admin'));