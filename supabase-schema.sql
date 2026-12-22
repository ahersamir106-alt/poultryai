create table if not exists public.user_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  created_at timestamptz not null default now(),
  constraint user_profiles_username_format
    check (username ~ '^[a-z0-9][a-z0-9._-]{2,31}$')
);

create table if not exists public.farm_data (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{"batches":[],"entries":[],"liftings":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.touch_farm_data_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists touch_farm_data_updated_at on public.farm_data;
create trigger touch_farm_data_updated_at
  before update on public.farm_data
  for each row execute procedure public.touch_farm_data_updated_at();

alter table public.user_profiles enable row level security;
alter table public.farm_data enable row level security;

drop policy if exists "Users can read their own profile" on public.user_profiles;
create policy "Users can read their own profile"
  on public.user_profiles for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Users can read their own farm data" on public.farm_data;
create policy "Users can read their own farm data"
  on public.farm_data for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own farm data" on public.farm_data;
create policy "Users can create their own farm data"
  on public.farm_data for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own farm data" on public.farm_data;
create policy "Users can update their own farm data"
  on public.farm_data for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select on public.user_profiles to authenticated;
grant select, insert, update on public.farm_data to authenticated;

create or replace function public.create_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  login_name text;
begin
  login_name := lower(split_part(new.email, '@', 1));
  insert into public.user_profiles (id, username)
  values (new.id, login_name)
  on conflict (id) do update set username = excluded.username;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute procedure public.create_user_profile();
