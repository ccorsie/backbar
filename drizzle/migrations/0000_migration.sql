create type public.app_role as enum ('admin', 'viewer');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users read own roles" on public.user_roles for select to authenticated using (user_id = auth.uid());

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;

create or replace function public.admin_exists()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where role = 'admin') $$;
grant execute on function public.admin_exists() to anon, authenticated;

-- First account ever becomes admin. After that, only accounts created by the admin are allowed (read-only viewers).
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where role = 'admin') then
    insert into public.user_roles (user_id, role) values (new.id, 'admin');
  elsif coalesce(new.raw_app_meta_data->>'created_by_admin', 'false') = 'true' then
    insert into public.user_roles (user_id, role) values (new.id, 'viewer');
  else
    raise exception 'Sign-up is closed. Ask the bar admin for an account.';
  end if;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.bar_state (
  id int primary key default 1 check (id = 1),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.bar_state to authenticated;
grant all on public.bar_state to service_role;
alter table public.bar_state enable row level security;
create policy "Signed-in users read bar" on public.bar_state for select to authenticated using (true);
create policy "Admins insert bar" on public.bar_state for insert to authenticated with check (public.has_role(auth.uid(), 'admin'));
create policy "Admins update bar" on public.bar_state for update to authenticated using (public.has_role(auth.uid(), 'admin')) with check (public.has_role(auth.uid(), 'admin'));
insert into public.bar_state (id, data) values (1, '{}'::jsonb);
alter publication supabase_realtime add table public.bar_state;