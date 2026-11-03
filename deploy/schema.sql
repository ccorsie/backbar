-- Back Bar database schema. Run once against a fresh Supabase (hosted or self-hosted) project.
-- Same order as the migrations, because my_role() picks by enum order.
create type public.app_role as enum ('admin', 'viewer', 'venue_manager', 'supervisor', 'bartender');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users read own roles" on public.user_roles for select to authenticated using (user_id = auth.uid());

create table public.bar_state (
  id integer primary key default 1,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.bar_state to authenticated;
grant all on public.bar_state to service_role;
alter table public.bar_state enable row level security;

create or replace function public.has_role(_user_id uuid, _role public.app_role) returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;

create or replace function public.admin_exists() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where role = 'admin') $$;
grant execute on function public.admin_exists() to anon, authenticated;

create policy "Signed-in users read bar" on public.bar_state for select to authenticated using (true);
create policy "Admins insert bar" on public.bar_state for insert to authenticated with check (public.has_role(auth.uid(), 'admin'));
create policy "Admins update bar" on public.bar_state for update to authenticated
  using (public.has_role(auth.uid(), 'admin')) with check (public.has_role(auth.uid(), 'admin'));

-- First account becomes admin; every later account is read-only.
-- Close public sign-up in auth settings (GOTRUE_DISABLE_SIGNUP=true) after the admin exists.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where role = 'admin') then
    insert into public.user_roles (user_id, role) values (new.id, 'admin');
  else
    insert into public.user_roles (user_id, role) values (new.id, 'viewer');
  end if;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

alter publication supabase_realtime add table public.bar_state;

-- ===== Venues, venue menus and supply requests =====
create table public.venues (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  menus text[] not null default '{}',
  created_at timestamptz not null default now()
);
grant select, insert, update on public.venues to authenticated;
grant all on public.venues to service_role;
alter table public.venues enable row level security;

create table public.venue_members (
  user_id uuid primary key,
  venue_id uuid not null references public.venues(id) on delete cascade,
  created_at timestamptz not null default now()
);
grant select, insert, update, delete on public.venue_members to authenticated;
grant all on public.venue_members to service_role;
alter table public.venue_members enable row level security;

create table public.venue_requests (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  venue_name text not null,
  user_id uuid not null,
  user_email text not null default '',
  status text not null default 'submitted' check (status in ('submitted','in_progress','fulfilled','cancelled')),
  notes text not null default '',
  items jsonb not null default '[]'::jsonb,
  client_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.venue_requests to authenticated;
grant all on public.venue_requests to service_role;
alter table public.venue_requests enable row level security;

create or replace function public.my_venue_id() returns uuid
language sql stable security definer set search_path = public
as $$ select m.venue_id from public.venue_members m join public.venues v on v.id = m.venue_id where m.user_id = auth.uid() and v.active $$;
grant execute on function public.my_venue_id() to authenticated;

create or replace function public.my_role() returns public.app_role
language sql stable security definer set search_path = public
as $$ select r.role from public.user_roles r where r.user_id = auth.uid() order by r.role limit 1 $$;

create or replace function public.has_venue_role(_venue uuid, _roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.has_role(auth.uid(), 'admin') or (_venue is not null and public.my_venue_id() = _venue and public.my_role() = any(_roles)), false) $$;

revoke execute on function public.my_role() from public, anon;
grant execute on function public.my_role() to authenticated, service_role;
revoke execute on function public.has_venue_role(uuid, public.app_role[]) from public, anon;
grant execute on function public.has_venue_role(uuid, public.app_role[]) to authenticated, service_role;

create policy "Admins manage venues" on public.venues for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Members read own venue" on public.venues for select to authenticated using (id = public.my_venue_id());
create policy "Admins manage members" on public.venue_members for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Users read own membership" on public.venue_members for select to authenticated using (user_id = auth.uid());
create policy "Managers read own venue members" on public.venue_members for select to authenticated
  using (public.has_venue_role(venue_id, '{venue_manager}'));
create policy "Admins read requests" on public.venue_requests for select to authenticated using (public.has_role(auth.uid(),'admin'));
create policy "Admins update requests" on public.venue_requests for update to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Venue reads own requests" on public.venue_requests for select to authenticated using (venue_id = public.my_venue_id());
create policy "Venue submits requests" on public.venue_requests for insert to authenticated
  with check (user_id = auth.uid() and public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender}') and status = 'submitted');

-- Venue accounts no longer read the whole bar; the app server hands them only their menus.
drop policy "Signed-in users read bar" on public.bar_state;
create policy "Admins read bar" on public.bar_state for select to authenticated using (public.has_role(auth.uid(),'admin'));

-- ===== Customer QR menus, venue delete/archive, cocktail photos =====
alter table public.venues add column public_token uuid not null default gen_random_uuid();
alter table public.venues add column deleted_at timestamptz;
create unique index venues_public_token_key on public.venues(public_token);
grant delete on public.venues to authenticated;
create or replace function public.my_venue_id() returns uuid
language sql stable security definer set search_path = public
as $$ select m.venue_id from public.venue_members m join public.venues v on v.id = m.venue_id where m.user_id = auth.uid() and v.active and v.deleted_at is null $$;
-- Create a PRIVATE storage bucket named "cocktail-images" (2 MB limit) first, then:
create policy "Admins read cocktail images" on storage.objects for select to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins upload cocktail images" on storage.objects for insert to authenticated with check (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins update cocktail images" on storage.objects for update to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins delete cocktail images" on storage.objects for delete to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));

-- ===== Phase 1A narrowly scoped function privileges =====
revoke execute on function public.admin_exists() from public;
grant execute on function public.admin_exists() to anon, authenticated, service_role;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;
revoke execute on function public.my_venue_id() from public, anon;
grant execute on function public.my_venue_id() to authenticated, service_role;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.handle_new_user() to service_role;
