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

-- As the app uploads: only these columns, and an age instead of a time.
create function pg_temp.upload(aliyah int, ref text, age bigint) returns void language sql as $$
  insert into public.reader_places (user_id, year, parsha_id, aliyah, ref, part, age_ms)
  values ('aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa', 5787, 'Noach', aliyah, ref, 'first', age)
  on conflict (user_id, year, parsha_id) do update
  set aliyah = excluded.aliyah, ref = excluded.ref, part = excluded.part, age_ms = excluded.age_ms;
$$;
create function pg_temp.expect(want int, want_revision bigint, message text) returns void language plpgsql as $$ begin
  if (select aliyah from public.reader_places) <> want or (select places_revision from public.profiles) <> want_revision then
    raise exception '%', message;
  end if;
end $$;
select pg_temp.upload(3, '8:1', 60000);
do $$ begin
  if (select abs((extract(epoch from clock_timestamp()) * 1000)::bigint - 60000 - read_at_ms) > 5000 from public.reader_places) then
    raise exception 'The age was not taken from the server clock';
  end if;
end $$;
select pg_temp.upload(1, '7:1', 3600000);
select pg_temp.expect(3, 1, 'An older reading arriving late must be skipped without moving the counter');
select pg_temp.upload(4, '8:15', 62000);
select pg_temp.expect(4, 2, 'A reading just after a slow upload must count');
select pg_temp.upload(5, '9:8', -86400000);
select pg_temp.expect(5, 3, 'A clock that is behind must still upload');
do $$ begin
  if (select read_at_ms > (extract(epoch from clock_timestamp()) * 1000)::bigint from public.reader_places) then
    raise exception 'A place was kept in the future';
  end if;
end $$;
select pg_temp.upload(6, '11:1', 0);
select pg_temp.expect(6, 4, 'The newest reading wins');
-- A clock that ran a day ahead sends the same age again after a lost response.
select pg_temp.upload(5, '9:8', 60000);
select pg_temp.expect(6, 4, 'A repeated upload must not replace a later reading');

-- A pick travels with the place, and reading on without one keeps it.
update public.reader_places set part = 'rashi', commentary = 'both', age_ms = 0;
select pg_temp.upload(6, '11:2', 0);
do $$ begin
  if (select commentary from public.reader_places) is distinct from 'both' then
    raise exception 'Reading on must keep the commentary picked for the parsha';
  end if;
  begin
    update public.reader_places set commentary = 'other', age_ms = 0;
    raise exception 'An unknown commentary was accepted';
  exception when check_violation then null;
  end;
end $$;
update public.profiles set commentary = 'both';

select set_config('request.jwt.claim.sub', 'bbbbbbbb-2020-4020-8020-bbbbbbbbbbbb', true);
do $$ begin
  if exists (select from public.reader_places) then raise exception 'Another account can read places'; end if;
  begin
    insert into public.reader_places (user_id, year, parsha_id, aliyah, age_ms)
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
