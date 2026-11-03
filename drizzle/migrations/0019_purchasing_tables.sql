-- Purchasing (Plan B2, Task 1): suppliers, venue supplier details, orders, deliveries and request lines, a supplier link on each venue item's costs, and a par level next to the minimum. Additive apart from widening the stock_movements reason list and redefining set_stock_minimum and update_venue_ingredient (all existing behaviour kept).
-- Follows 0011 to 0016: RLS on every table, signed-in users get SELECT only, helpers wrapped in scalar subqueries (one InitPlan per query), every write through a security-definer function taking the person and role from the session.
-- Order, delivery and request-line functions come in later tasks; the tables carry their columns now.

-- Text caps for purchasing writes: names and short fields 200, notes 1000 (spec section 2).
CREATE OR REPLACE FUNCTION public.purchasing_check_text(_label text, _value text, _max int) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF length(_value) > _max THEN RAISE EXCEPTION '% is too long', _label USING ERRCODE = '22023'; END IF;
END $$;

-- Brand supplier list, managed by the Super Admin. Archived suppliers stay on old orders and links but can't be newly linked or ordered from.
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  phone text CHECK (length(phone) <= 200),
  email text CHECK (length(email) <= 200),
  website text CHECK (length(website) <= 200),
  notes text CHECK (length(notes) <= 1000),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One name per organisation, ignoring case and runs of spaces (the same matching as ingredients).
CREATE UNIQUE INDEX suppliers_org_name_key ON public.suppliers (organisation_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- A venue's own account with a supplier of its organisation. One row per venue and supplier.
CREATE TABLE public.venue_suppliers (
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  account_number text CHECK (length(account_number) <= 200),
  contact text CHECK (length(contact) <= 200),
  order_cutoff text CHECK (length(order_cutoff) <= 200),
  delivery_days text CHECK (length(delivery_days) <= 200),
  notes text CHECK (length(notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, supplier_id)
);
CREATE INDEX venue_suppliers_supplier_idx ON public.venue_suppliers (supplier_id);

-- Each venue item's supplier (replaces the free-text supplier, which stays until the data move has linked every item).
ALTER TABLE public.venue_ingredient_costs ADD COLUMN supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT;
CREATE INDEX venue_ingredient_costs_supplier_idx ON public.venue_ingredient_costs (supplier_id);

-- Par: the level a suggested order fills up to. Never below the minimum when both are set.
ALTER TABLE public.venue_ingredients ADD COLUMN par_qty numeric CHECK (par_qty IS NULL OR (par_qty >= 0 AND par_qty < 'Infinity'::numeric));
ALTER TABLE public.venue_ingredients ADD CONSTRAINT venue_ingredients_par_at_least_min CHECK (par_qty IS NULL OR min_qty IS NULL OR par_qty >= min_qty);

-- History gains deliveries and price changes (still append-only).
ALTER TABLE public.stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN ('migrated','count','adjustment','minimum','added','removed','restored','delivery','price'));

-- Orders: draft -> sent -> part_received -> received; cancelled from draft or sent. version starts at 1 and is bumped by every change, for conflict checks.
-- closed_by/at record who cancelled an order or closed a part-received one.
CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'part_received', 'received', 'cancelled')),
  notes text CHECK (length(notes) <= 1000),
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_by uuid,
  sent_by_email text,
  sent_at timestamptz,
  closed_by uuid,
  closed_by_email text,
  closed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT purchase_orders_draft_unsent CHECK (status <> 'draft' OR (sent_at IS NULL AND closed_at IS NULL)),
  CONSTRAINT purchase_orders_sent_has_time CHECK (status NOT IN ('sent', 'part_received', 'received') OR sent_at IS NOT NULL),
  CONSTRAINT purchase_orders_cancelled_closed CHECK (status <> 'cancelled' OR closed_at IS NOT NULL)
);
CREATE INDEX purchase_orders_venue_status_idx ON public.purchase_orders (venue_id, status);
CREATE INDEX purchase_orders_supplier_idx ON public.purchase_orders (supplier_id);

-- Request lines: one row per line of a venue_requests basket. The item link is set when the line matches the venue's list; cocktails and unmatched lines stay as notes.
-- venue_requests gets a (id, venue_id) key so a line's venue must be its request's venue.
ALTER TABLE public.venue_requests ADD CONSTRAINT venue_requests_id_venue_key UNIQUE (id, venue_id);
CREATE TABLE public.venue_request_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ingredient', 'wine', 'cocktail')),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200), -- a copy of the line's name, as sent
  venue_ingredient_id uuid,
  qty_requested numeric NOT NULL CHECK (qty_requested > 0 AND qty_requested < 'Infinity'::numeric),
  qty_approved numeric CHECK (qty_approved IS NULL OR (qty_approved > 0 AND qty_approved < 'Infinity'::numeric)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'ordered', 'received')),
  note text CHECK (length(note) <= 1000), -- the requester's
  reason text CHECK (length(reason) <= 1000), -- the reviewer's
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  order_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_request_lines_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT venue_request_lines_request_fkey FOREIGN KEY (request_id, venue_id) REFERENCES public.venue_requests (id, venue_id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT venue_request_lines_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT venue_request_lines_reviewed_together CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT venue_request_lines_approved_quantity CHECK (status NOT IN ('approved', 'ordered', 'received') OR qty_approved IS NOT NULL),
  CONSTRAINT venue_request_lines_ordered_has_line CHECK (status NOT IN ('ordered', 'received') OR order_line_id IS NOT NULL)
);
CREATE INDEX venue_request_lines_request_idx ON public.venue_request_lines (request_id);
CREATE INDEX venue_request_lines_venue_status_idx ON public.venue_request_lines (venue_id, status);
CREATE INDEX venue_request_lines_vi_idx ON public.venue_request_lines (venue_ingredient_id);

-- Order lines: product, item code and expected price are copies taken when the line is added, so later catalogue edits don't rewrite the order.
CREATE TABLE public.purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  venue_ingredient_id uuid NOT NULL,
  qty_ordered numeric NOT NULL CHECK (qty_ordered > 0 AND qty_ordered < 'Infinity'::numeric AND qty_ordered = trunc(qty_ordered)),
  expected_price numeric CHECK (expected_price IS NULL OR (expected_price >= 0 AND expected_price < 'Infinity'::numeric)),
  product text CHECK (length(product) <= 200),
  item_code text CHECK (length(item_code) <= 200),
  request_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_order_lines_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT purchase_order_lines_id_order_venue_key UNIQUE (id, order_id, venue_id),
  CONSTRAINT purchase_order_lines_order_fkey FOREIGN KEY (order_id, venue_id) REFERENCES public.purchase_orders (id, venue_id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT purchase_order_lines_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT purchase_order_lines_request_line_fkey FOREIGN KEY (request_line_id, venue_id) REFERENCES public.venue_request_lines (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_order_lines_order_idx ON public.purchase_order_lines (order_id);
CREATE INDEX purchase_order_lines_vi_idx ON public.purchase_order_lines (venue_ingredient_id);
-- A request line goes into at most one order line.
CREATE UNIQUE INDEX purchase_order_lines_request_line_key ON public.purchase_order_lines (request_line_id) WHERE request_line_id IS NOT NULL;
ALTER TABLE public.venue_request_lines ADD CONSTRAINT venue_request_lines_order_line_fkey FOREIGN KEY (order_line_id, venue_id) REFERENCES public.purchase_order_lines (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX venue_request_lines_order_line_idx ON public.venue_request_lines (order_line_id);

-- Deliveries. The client key makes a retried submit a no-op: unique per order.
CREATE TABLE public.goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  client_key text NOT NULL CHECK (btrim(client_key) <> '' AND length(client_key) <= 200),
  note text CHECK (length(note) <= 1000),
  received_by uuid NOT NULL,
  received_by_email text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goods_receipts_order_client_key UNIQUE (order_id, client_key),
  CONSTRAINT goods_receipts_id_order_venue_key UNIQUE (id, order_id, venue_id),
  CONSTRAINT goods_receipts_order_fkey FOREIGN KEY (order_id, venue_id) REFERENCES public.purchase_orders (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX goods_receipts_venue_idx ON public.goods_receipts (venue_id);

-- A receipt line's order line must belong to the receipt's order (both keys carry order and venue).
CREATE TABLE public.goods_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL,
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  qty_received numeric NOT NULL CHECK (qty_received >= 0 AND qty_received < 'Infinity'::numeric),
  invoice_price numeric CHECK (invoice_price IS NULL OR (invoice_price >= 0 AND invoice_price < 'Infinity'::numeric)),
  CONSTRAINT goods_receipt_lines_receipt_line_key UNIQUE (receipt_id, order_line_id),
  CONSTRAINT goods_receipt_lines_receipt_fkey FOREIGN KEY (receipt_id, order_id, venue_id) REFERENCES public.goods_receipts (id, order_id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT goods_receipt_lines_order_line_fkey FOREIGN KEY (order_line_id, order_id, venue_id) REFERENCES public.purchase_order_lines (id, order_id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX goods_receipt_lines_order_line_idx ON public.goods_receipt_lines (order_line_id);
CREATE INDEX goods_receipt_lines_venue_idx ON public.goods_receipt_lines (venue_id);

-- A venue only deals with its own organisation's suppliers, whoever writes (service key included). FOR SHARE keeps the venue and supplier from changing organisation until this write commits.
CREATE OR REPLACE FUNCTION public.purchasing_supplier_org_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _venue_org uuid; _supplier_org uuid;
BEGIN
  IF NEW.supplier_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'venue_ingredient_costs' THEN
    SELECT vi.venue_id INTO _venue FROM public.venue_ingredients vi WHERE vi.id = NEW.venue_ingredient_id;
  ELSE
    _venue := NEW.venue_id;
  END IF;
  SELECT v.organisation_id INTO _venue_org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  SELECT s.organisation_id INTO _supplier_org FROM public.suppliers s WHERE s.id = NEW.supplier_id FOR SHARE;
  IF _venue_org IS NULL OR _venue_org IS DISTINCT FROM _supplier_org THEN
    RAISE EXCEPTION 'A venue can only use suppliers from its own organisation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER venue_suppliers_org_check BEFORE INSERT OR UPDATE OF venue_id, supplier_id ON public.venue_suppliers FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
CREATE TRIGGER purchase_orders_org_check BEFORE INSERT OR UPDATE OF venue_id, supplier_id ON public.purchase_orders FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
CREATE TRIGGER venue_ingredient_costs_supplier_org_check BEFORE INSERT OR UPDATE OF venue_ingredient_id, supplier_id ON public.venue_ingredient_costs FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
REVOKE EXECUTE ON FUNCTION public.purchasing_supplier_org_guard() FROM PUBLIC, anon, authenticated;

-- A supplier in use can't move to another organisation; neither can a venue that has suppliers or orders (org_change_guard covers venues holding inventory).
CREATE OR REPLACE FUNCTION public.purchasing_org_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF NEW.organisation_id IS DISTINCT FROM OLD.organisation_id AND (
    (TG_TABLE_NAME = 'suppliers' AND (EXISTS (SELECT 1 FROM public.venue_suppliers WHERE supplier_id = OLD.id) OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE supplier_id = OLD.id) OR EXISTS (SELECT 1 FROM public.venue_ingredient_costs WHERE supplier_id = OLD.id)))
    OR (TG_TABLE_NAME = 'venues' AND (EXISTS (SELECT 1 FROM public.venue_suppliers WHERE venue_id = OLD.id) OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE venue_id = OLD.id)))
  ) THEN
    RAISE EXCEPTION 'Cannot change organisation while suppliers or orders use it' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suppliers_org_change BEFORE UPDATE OF organisation_id ON public.suppliers FOR EACH ROW EXECUTE FUNCTION public.purchasing_org_change_guard();
CREATE TRIGGER venues_purchasing_org_change BEFORE UPDATE OF organisation_id ON public.venues FOR EACH ROW EXECUTE FUNCTION public.purchasing_org_change_guard();
REVOKE EXECUTE ON FUNCTION public.purchasing_org_change_guard() FROM PUBLIC, anon, authenticated;

-- Grants: read only for signed-in users, through the policies below.
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_request_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines TO authenticated;
GRANT ALL ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines TO service_role;

-- Super Admin reads all; Venue Managers and Supervisors read their own organisation's suppliers and their own venue's rows. Bartenders and Viewers read none.
CREATE POLICY "Read own organisation suppliers" ON public.suppliers FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue supplier details" ON public.venue_suppliers FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue orders" ON public.purchase_orders FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue order lines" ON public.purchase_order_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue receipts" ON public.goods_receipts FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue receipt lines" ON public.goods_receipt_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue request lines" ON public.venue_request_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));

-- Super Admin only. A null _id creates a supplier in _org; otherwise edits it (_org, if given, must be its organisation). Fields: name, phone, email, website, notes. Returns the id.
CREATE OR REPLACE FUNCTION public.save_supplier(_id uuid, _org uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.suppliers; _name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['name', 'phone', 'email', 'website', 'notes']);
  PERFORM public.purchasing_check_text('Phone', _fields ->> 'phone', 200);
  PERFORM public.purchasing_check_text('Email', _fields ->> 'email', 200);
  PERFORM public.purchasing_check_text('Website', _fields ->> 'website', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  IF _id IS NULL OR _fields ? 'name' THEN
    _name := btrim(regexp_replace(coalesce(_fields ->> 'name', ''), '\s+', ' ', 'g'));
    IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.suppliers (organisation_id, name, phone, email, website, notes)
      VALUES (_org, _name, _fields ->> 'phone', _fields ->> 'email', _fields ->> 'website', _fields ->> 'notes') RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.suppliers WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row.organisation_id THEN RAISE EXCEPTION 'A supplier cannot move to another organisation' USING ERRCODE = '22023'; END IF;
      UPDATE public.suppliers SET
        name = CASE WHEN _fields ? 'name' THEN _name ELSE name END,
        phone = CASE WHEN _fields ? 'phone' THEN _fields ->> 'phone' ELSE phone END,
        email = CASE WHEN _fields ? 'email' THEN _fields ->> 'email' ELSE email END,
        website = CASE WHEN _fields ? 'website' THEN _fields ->> 'website' ELSE website END,
        notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
        updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A supplier with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Super Admin only. Archiving keeps the supplier on old orders and links; restoring clears it.
CREATE OR REPLACE FUNCTION public.archive_supplier(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  UPDATE public.suppliers SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
END $$;

-- Venue Manager at the venue, or Super Admin. Creates or edits the venue's details with one of its organisation's suppliers. Fields: account_number, contact, order_cutoff, delivery_days, notes.
CREATE OR REPLACE FUNCTION public.save_venue_supplier(_venue uuid, _supplier uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['account_number', 'contact', 'order_cutoff', 'delivery_days', 'notes']);
  PERFORM public.purchasing_check_text('Account number', _fields ->> 'account_number', 200);
  PERFORM public.purchasing_check_text('Contact', _fields ->> 'contact', 200);
  PERFORM public.purchasing_check_text('Order cut-off', _fields ->> 'order_cutoff', 200);
  PERFORM public.purchasing_check_text('Delivery days', _fields ->> 'delivery_days', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = _supplier AND s.organisation_id = _org) THEN
    RAISE EXCEPTION 'No such supplier for this venue''s organisation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_suppliers (venue_id, supplier_id) VALUES (_venue, _supplier) ON CONFLICT DO NOTHING;
  UPDATE public.venue_suppliers SET
    account_number = CASE WHEN _fields ? 'account_number' THEN _fields ->> 'account_number' ELSE account_number END,
    contact = CASE WHEN _fields ? 'contact' THEN _fields ->> 'contact' ELSE contact END,
    order_cutoff = CASE WHEN _fields ? 'order_cutoff' THEN _fields ->> 'order_cutoff' ELSE order_cutoff END,
    delivery_days = CASE WHEN _fields ? 'delivery_days' THEN _fields ->> 'delivery_days' ELSE delivery_days END,
    notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
    updated_at = now()
  WHERE venue_id = _venue AND supplier_id = _supplier;
END $$;

-- Supervisor and above, like minimums. null clears the par; a par needs no minimum, but is never below one. Recorded as a 'minimum' movement whose note starts with "par".
CREATE OR REPLACE FUNCTION public.set_stock_par(_vi uuid, _par numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _par IS NOT NULL AND NOT (_par >= 0 AND _par < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Par must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _par IS NOT NULL AND _row.min_qty IS NOT NULL AND _par < _row.min_qty THEN RAISE EXCEPTION 'Par cannot be below the minimum' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET par_qty = _par, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'par ' || coalesce(_row.par_qty::text, 'none') || ' to ' || coalesce(_par::text, 'none'));
END $$;

-- As 0012, plus: a minimum above the item's par is refused, so the par check holds both ways.
CREATE OR REPLACE FUNCTION public.set_stock_minimum(_vi uuid, _min numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _min IS NOT NULL AND _row.par_qty IS NOT NULL AND _min > _row.par_qty THEN RAISE EXCEPTION 'Minimum cannot be above the par' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

-- As 0012, plus the supplier_id cost field: null unlinks; otherwise it must be a non-archived supplier of the venue's organisation.
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients; _supplier uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code', 'supplier_id']);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before editing it' USING ERRCODE = '22023'; END IF;
  IF _fields ->> 'supplier_id' IS NOT NULL THEN
    BEGIN
      _supplier := (_fields ->> 'supplier_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023';
    END;
    -- FOR SHARE keeps the supplier from being archived until this link commits.
    PERFORM 1 FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id
    WHERE s.id = _supplier AND v.id = _row.venue_id AND s.archived_at IS NULL FOR SHARE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.venue_ingredients SET
    product = CASE WHEN _fields ? 'product' THEN _fields ->> 'product' ELSE product END,
    unit = CASE WHEN _fields ? 'unit' THEN _fields ->> 'unit' ELSE unit END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    updated_at = now()
  WHERE id = _vi;
  IF _fields ?| ARRAY['price', 'supplier', 'item_code', 'supplier_id'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END,
      supplier_id = CASE WHEN _fields ? 'supplier_id' THEN _supplier ELSE supplier_id END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps the grants on set_stock_minimum and update_venue_ingredient.
REVOKE EXECUTE ON FUNCTION public.purchasing_check_text(text, text, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.save_supplier(uuid, uuid, jsonb), public.archive_supplier(uuid, boolean), public.save_venue_supplier(uuid, uuid, jsonb), public.set_stock_par(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_supplier(uuid, uuid, jsonb), public.archive_supplier(uuid, boolean), public.save_venue_supplier(uuid, uuid, jsonb), public.set_stock_par(uuid, numeric) TO authenticated, service_role;
