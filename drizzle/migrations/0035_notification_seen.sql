-- Plan D (notifications), Task 2: which alerts each user has already seen.
--  * notification_seen: one row per user (removed with the user): keys text[] and seen_at. At most 500 keys, each at most 200 characters (table CHECKs).
--  * RLS: a user reads only their own row. Signed-in users have no insert, update or delete rights; the row is written only by mark_notifications_seen.
--  * mark_notifications_seen(_keys): the user comes from the session. It replaces that user's keys with the ones sent and sets seen_at.
--    More than 500 keys is refused (22023); a Viewer (or an account with no role) is refused (42501, "Not allowed"). Anon cannot execute it.
-- Idempotent: IF NOT EXISTS, DROP POLICY IF EXISTS, CREATE OR REPLACE.

-- CHECK constraints cannot hold a subquery, so the per-key length rule lives in an immutable helper.
CREATE OR REPLACE FUNCTION public.notification_keys_ok(_keys text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT NOT EXISTS (SELECT 1 FROM unnest(_keys) AS k WHERE k IS NULL OR char_length(k) > 200) $$;
REVOKE EXECUTE ON FUNCTION public.notification_keys_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notification_keys_ok(text[]) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.notification_seen (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  keys text[] NOT NULL DEFAULT '{}',
  seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_seen_keys_count CHECK (coalesce(cardinality(keys), 0) <= 500),
  CONSTRAINT notification_seen_keys_length CHECK (public.notification_keys_ok(keys))
);

ALTER TABLE public.notification_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_seen FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.notification_seen TO authenticated;
GRANT ALL ON public.notification_seen TO service_role;

DROP POLICY IF EXISTS "Users read own seen keys" ON public.notification_seen;
CREATE POLICY "Users read own seen keys" ON public.notification_seen FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Replaces the caller's seen keys. The user is auth.uid(), never an argument.
CREATE OR REPLACE FUNCTION public.mark_notifications_seen(_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid(); _role public.app_role := public.my_role();
BEGIN
  IF _uid IS NULL OR _role IS NULL OR _role = 'viewer' THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _keys IS NULL THEN _keys := '{}'; END IF;
  IF cardinality(_keys) > 500 THEN RAISE EXCEPTION 'Too many keys (at most 500)' USING ERRCODE = '22023'; END IF;
  IF NOT public.notification_keys_ok(_keys) THEN RAISE EXCEPTION 'Each key must be at most 200 characters' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.notification_seen (user_id, keys, seen_at) VALUES (_uid, _keys, now())
  ON CONFLICT (user_id) DO UPDATE SET keys = EXCLUDED.keys, seen_at = EXCLUDED.seen_at;
END $$;

REVOKE EXECUTE ON FUNCTION public.mark_notifications_seen(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notifications_seen(text[]) TO authenticated, service_role;
