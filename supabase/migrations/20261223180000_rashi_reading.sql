-- Rashi in the reader: a place can be in Rashi, and a parsha can be learned with Targum, Rashi or both.
-- Additive: older apps never ask for the new column and never write the new values.

alter table public.reader_places
  drop constraint reader_places_part_check,
  add constraint reader_places_part_check check (part in ('first', 'targum', 'rashi', 'second')),
  -- What the person picked for this parsha. Null goes by its checks, then the account's default.
  add column commentary text check (commentary in ('onkelos', 'rashi', 'both'));

alter table public.profiles
  drop constraint profiles_commentary_check,
  add constraint profiles_commentary_check check (commentary in ('onkelos', 'rashi', 'both'));
