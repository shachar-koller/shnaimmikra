-- Where each account last read in each parsha, so the reader opens there on any device,
-- and counters that let an open app see that nothing changed without downloading everything.
-- Additive: older apps never ask for any of this and keep working.

alter table public.profiles
  add column progress_revision bigint not null default 0,
  add column places_revision bigint not null default 0;

create table public.reader_places (
  user_id uuid not null references auth.users (id) on delete cascade,
  year integer not null,
  parsha_id text not null check (char_length(parsha_id) <= 40),
  aliyah smallint not null check (aliyah between 0 and 6),
  ref text check (char_length(ref) <= 12),
  part text not null default 'first' check (part in ('first', 'targum', 'second')),
  at_end boolean not null default false,
  -- How long before the upload the person was there. Devices send this rather than a time,
  -- so one whose clock is wrong neither locks out the others nor is locked out.
  age_ms bigint not null default 0,
  -- When that was by the server's clock, in epoch milliseconds. Always set by the trigger.
  read_at_ms bigint not null,
  primary key (user_id, year, parsha_id)
);

-- The latest reading wins, not the latest upload: a phone that was offline
-- must not pull the place back. Returning null skips the write.
create function public.keep_latest_place()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.read_at_ms = (extract(epoch from clock_timestamp()) * 1000)::bigint - greatest(new.age_ms, 0);
  if tg_op = 'UPDATE' then
    -- A slow upload makes its place look that much later than it was, so one read just
    -- after it can seem older. That close together, the last upload is the latest reading.
    if new.read_at_ms < old.read_at_ms - 15000 then
      return null;
    end if;
    new.read_at_ms = greatest(new.read_at_ms, old.read_at_ms);
  end if;
  return new;
end $$;
create trigger reader_places_keep_latest before insert or update on public.reader_places
  for each row execute function public.keep_latest_place();

-- Both counters move in the same transaction as the change they count, so a device
-- that reads the counter first can never miss a change; at worst it downloads one twice.
create function public.bump_revision()
returns trigger language plpgsql set search_path = '' as $$
declare
  owner uuid := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
begin
  if tg_table_name = 'progress' then
    update public.profiles set progress_revision = progress_revision + 1 where id = owner;
  else
    update public.profiles set places_revision = places_revision + 1 where id = owner;
  end if;
  return null;
end $$;
create trigger progress_bump after insert or update or delete on public.progress
  for each row execute function public.bump_revision();
create trigger reader_places_bump after insert or update or delete on public.reader_places
  for each row execute function public.bump_revision();

alter table public.reader_places enable row level security;
create policy "reader_places_select_own" on public.reader_places
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "reader_places_insert_own" on public.reader_places
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "reader_places_update_own" on public.reader_places
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "reader_places_delete_own" on public.reader_places
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.reader_places from anon, authenticated;
grant select, insert, update, delete on public.reader_places to authenticated;
