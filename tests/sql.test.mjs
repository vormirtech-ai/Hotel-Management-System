// The setup SQL: the shipped file must equal what the Setup screen shows, and
// against a real PostgreSQL it must be idempotent and do what it promises as the
// `anon` role. The PostgreSQL part runs only where `psql` can reach a server
// (set SABA_PSQL, e.g. "psql postgres://user:pw@host/db"); otherwise it says so.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite } from './lib.mjs';
import { SETUP_SQL } from '../app/src/shared/setup-sql.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PSQL = process.env.SABA_PSQL || 'runuser -u postgres -- psql'; // CI: SABA_PSQL=psql with PGHOST/PGUSER/PGPASSWORD set
const DB = 'saba_test_' + process.pid;

function psql(sql, db = DB) {
  const [cmd, ...args] = PSQL.split(' ');
  return execFileSync(cmd, [...args, '-v', 'ON_ERROR_STOP=1', '-qAt', '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function available() { try { psql('select 1', 'postgres'); return true; } catch { return false; } }

suite('sql', t => {
  t('saba-setup.sql is character-for-character the SQL on the Setup screen', () => {
    assert.equal(readFileSync(join(ROOT, 'saba-setup.sql'), 'utf8'), SETUP_SQL);
  });
  if (!available()) { console.log('  sql: no PostgreSQL reachable — the real-database checks were NOT run'); return; }
  t('against real PostgreSQL: idempotent, server-stamped, numbers unique, no PINs, anon cannot delete', () => {
    psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
    try {
      psql(`do $$ begin if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if; end $$;`);
      psql(SETUP_SQL.replace("notify pgrst, 'reload schema';", ''));
      psql(`set role anon; insert into saba_sync (kind, ref, payload, updated_at) values ('orders', 'o1', '{"total": 100}', '2001-01-01');`);
      assert.equal(psql(`select extract(year from updated_at) > 2020 from saba_sync where ref = 'o1'`), 't', 'device-claimed time must be overridden');
      // Re-run the whole block with data present: nothing changes, nothing lost.
      psql(SETUP_SQL.replace("notify pgrst, 'reload schema';", ''));
      assert.equal(psql(`select payload->>'total' from saba_sync where ref = 'o1'`), '100');
      psql(`set role anon; insert into saba_sync (kind, ref, payload) values ('orders', 'o1', '{"total": 200}') on conflict (kind, ref) do update set payload = excluded.payload;`);
      assert.equal(psql(`select payload->>'total' || count(*) over () from saba_sync`), '2001');
      assert.equal(psql(`set role anon; select saba_next_no(); select saba_next_no(); select saba_peek_no();`), '1\n2\n2');
      assert.throws(() => psql(`set role anon; insert into saba_sync (kind, ref, payload) values ('staff', 's1', '{"pin": "x"}');`), /saba_no_pins/);
      assert.throws(() => psql(`set role anon; delete from saba_sync;`), /permission denied/);
    } finally { psql(`drop database if exists ${DB}`, 'postgres'); }
  });
});
