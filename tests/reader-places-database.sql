-- Run against a local Supabase database after applying the migrations.
-- All fixtures and edits are rolled back.
begin;
insert into auth.users (id, email) values
  ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 'places-test@example.invalid'),
  ('bbbbbbbb-2020-4020-8020-bbbbbbbbbbbb', 'places-other@example.invalid');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', true);

insert into public.progress (user_id, year, parsha_id, mikra1_1)
values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', true);
insert into public.progress (user_id, year, parsha_id, mikra1_2)
values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', true)
on conflict (user_id, year, parsha_id) do update set mikra1_2 = excluded.mikra1_2;
do $$ begin
  if (select (progress_revision, places_revision) from public.profiles) <> (2::bigint, 0::bigint) then
    raise exception 'Progress writes must move only the progress counter';
  end if;
end $$;
delete from public.progress;
do $$ begin
  if (select progress_revision from public.profiles) <> 3 then
    raise exception 'A delete must move the progress counter';
  end if;
end $$;

insert into public.reader_places (user_id, year, parsha_id, aliyah, ref, part, read_at_ms)
values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', 3, '8:1', 'targum', 2000);
-- An older reading arriving late is skipped, and does not move the counter.
insert into public.reader_places (user_id, year, parsha_id, aliyah, ref, read_at_ms)
values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', 1, '7:1', 1000)
on conflict (user_id, year, parsha_id) do update
set aliyah = excluded.aliyah, ref = excluded.ref, part = excluded.part, read_at_ms = excluded.read_at_ms;
do $$ begin
  if not exists (select from public.reader_places where aliyah = 3 and ref = '8:1' and read_at_ms = 2000) then
    raise exception 'An older place replaced a newer one';
  end if;
  if (select places_revision from public.profiles) <> 1 then
    raise exception 'A skipped place moved the counter';
  end if;
end $$;
-- A clock far ahead is held to the server's.
insert into public.reader_places (user_id, year, parsha_id, aliyah, read_at_ms)
values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', 5, 9999999999999)
on conflict (user_id, year, parsha_id) do update
set aliyah = excluded.aliyah, ref = excluded.ref, read_at_ms = excluded.read_at_ms;
do $$ begin
  if not exists (select from public.reader_places where aliyah = 5
    and read_at_ms <= (extract(epoch from clock_timestamp()) * 1000)::bigint) then
    raise exception 'A future place was kept as sent';
  end if;
end $$;

select set_config('request.jwt.claim.sub', 'bbbbbbbb-2020-4020-8020-bbbbbbbbbbbb', true);
do $$ begin
  if exists (select from public.reader_places) then raise exception 'Another account can read places'; end if;
  begin
    insert into public.reader_places (user_id, year, parsha_id, aliyah, read_at_ms)
    values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Balak', 1, 1);
    raise exception 'Another account can insert places';
  exception when insufficient_privilege then null;
  end;
end $$;

set local role anon;
do $$ begin
  begin
    perform * from public.reader_places;
    raise exception 'Unauthenticated access was allowed';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Deleting an account still cascades through the counters.
reset role;
insert into public.progress (user_id, year, parsha_id) values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach');
delete from auth.users where id = 'aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa';
do $$ begin
  if exists (select from public.reader_places where user_id = 'aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa')
    or exists (select from public.profiles where id = 'aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa') then
    raise exception 'Deleting an account left data behind';
  end if;
end $$;
rollback;
