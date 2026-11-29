// The shared database's setup SQL, as shown and copied on the Setup screen.
// saba-setup.sql at the repository root must be character-for-character this
// text; a test checks it. Two copies of anything drift.
export const SETUP_SQL = `-- Saba Restaurant Suite: shared database setup.
-- Paste into the Supabase SQL editor and run. Safe to run again on a live
-- database: it changes nothing and loses nothing.

-- One table for every kind of record. A new kind needs no schema change.
create table if not exists saba_sync (
  kind       text        not null,
  ref        text        not null,
  payload    jsonb       not null default '{}'::jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (kind, ref)
);
create index if not exists saba_sync_changed_idx on saba_sync (updated_at);

-- The database stamps the time, never the device: a till with a wrong date
-- must not be able to skip or hide work.
create or replace function saba_touch() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists saba_sync_touch on saba_sync;
create trigger saba_sync_touch before insert or update on saba_sync
  for each row execute function saba_touch();

-- PIN hashes never come here. Refuse any staff record that carries one.
alter table saba_sync drop constraint if exists saba_no_pins;
alter table saba_sync add constraint saba_no_pins check (not (payload ? 'pin'));

-- Invoice numbers: two devices billing in the same moment cannot both take one.
create table if not exists saba_counters (
  key   text   primary key,
  value bigint not null default 0
);

create or replace function saba_next_no() returns bigint as $$
  insert into saba_counters (key, value) values ('invoice', 1)
  on conflict (key) do update set value = saba_counters.value + 1
  returning value;
$$ language sql;

create or replace function saba_peek_no() returns bigint as $$
  select coalesce((select value from saba_counters where key = 'invoice'), 0);
$$ language sql;

alter table saba_sync     enable row level security;
alter table saba_counters enable row level security;

drop policy if exists "saba app access" on saba_sync;
create policy "saba app access" on saba_sync for all using (true) with check (true);

drop policy if exists "saba app counters" on saba_counters;
create policy "saba app counters" on saba_counters for all using (true) with check (true);

grant usage on schema public to anon;
grant select, insert, update on saba_sync, saba_counters to anon;
grant execute on function saba_next_no(), saba_peek_no() to anon;

-- PostgREST caches the schema; until it reloads, the app is told the table
-- does not exist.
notify pgrst, 'reload schema';
`;
