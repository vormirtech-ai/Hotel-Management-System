# How Saba is built

For whoever maintains it next. Plain HTML, CSS and ES modules; Node's own
`http`, `crypto` and `node:sqlite` on the server. No framework, no bundler, no
runtime dependency.

## Layout

```
app/                     the static site (GitHub Pages serves this folder)
  index.html             the page, with the boot watchdog
  styles.css
  src/shared/            the rules. Pure: no I/O, no DOM, no clock.
    money.js             integer paise; parse, format, pct, distribute
    order.js             the order document and every state change; costOrder; takings
    perms.js             roles, screens, abilities, and the route table
    handlers.js          the till's request handlers, over an injected `io`
    config.js            every operator default
    carte.js             the starter menu
    setup-sql.js         the shared database SQL (== saba-setup.sql, tested)
  src/db/idb.js          the only file that speaks IndexedDB
  src/net/api.js         finds the till: server over HTTP, or the browser till
  src/net/till/          the browser till: local.js, cloud.js (PostgREST), sync.js
  src/core/              app.js (boot, router, repaint), dom.js
  src/views/             the screens. They never touch storage.
server/
  till.js                the server till (entry file)
  store.js               SQLite, providing the same `io` as idb.js
  printer.js             ESC/POS
  recover.js             re-PIN the owner, at the till only
tests/                   node tests/all.mjs
saba-setup.sql           run once in Supabase
deploy/                  systemd unit, Windows start-up task
```

## One set of rules, two tills

`shared/handlers.js` is the whole application logic: `makeTill(io)` returns
`handle(user, route, body)`. The server till gives it SQLite; the browser till
gives it IndexedDB. Neither re-implements a rule. The **parity test**
(`tests/browser.test.mjs`) runs one whole service through both — a modifier
that moves the price, a half plate, a comp, a discount needing a manager, part
payment, with and without the service charge — and compares every figure. A
second test gives one side a different service rate and checks the parity test
fails with a readable diff.

`io` is: `get/all/put/del`, `tx(fn)` (atomic; resolves on commit), `now`, `id`,
`randomInt`, `hashPin/verifyPin`, and optionally `preInvoice` (network work
before the transaction) and `afterCommit` (print, broadcast, sync — never
awaited by a transaction).

**The rule that loses bills if broken:** nothing inside `io.tx` may await
anything but storage. An IndexedDB transaction that awaits a `fetch` is ended,
and every later write is silently lost. On the server, `store.js` throws if a
second transaction starts while one is open, which is what such an await
would cause there.

## Adding an order command

1. Add a `case` in `apply()` in `shared/order.js`. If money can leave the bill,
   it needs `need(ability, ctx)`, `needReason()`, and an `audit(...)` entry with
   the amount, reason and approver.
2. Add the op to `OPS` in `shared/perms.js` with the screen it belongs to.
3. Add a test in `tests/domain.test.mjs`, and check that it fails without the change.

A new HTTP route goes in `ROUTES` in `perms.js` and in the `H` table in
`handlers.js`. The server refuses to start if the two disagree.

## Sync (browser till)

Push the outbox, then pull since the cursor. The cursor is the database's
`updated_at`, stamped by a trigger. Which way each kind moves is the `FLOW`
table at the top of `src/net/till/sync.js` — read it; it is the safety argument.

Accumulating records (attendance spells, a table's payments) are merged both
ways: on pull with the local copy, and on push with the shared copy (a plain
upsert would erase another device's clock-in). A merge that comes out fuller
than what arrived is queued back up; one that changes nothing queues nothing.

## Where this build departs from its brief, and why

- **Orders sync both ways in the browser till** (the brief says up-only). With
  no back-office till, every browser is a till and the floor must show tables
  seated on another device. What the brief protects is kept: a bill is never
  replaced from the cloud on the device that raised it, and payments are
  unioned, never dropped.
- **PINs never sync**, so a newly joined device has staff but no PINs. Its owner
  sets their own PIN there once (allowed only while nobody on that device has
  one — the joining link already carries full database access, so this opens
  nothing new) and then sets everyone else's. PINs are per device.
- **The server till does not sync to Supabase.** The shared database belongs to
  the browser till. Remote reading of a server till's takings is not built.
- **Pairing is a link, not a QR code.** A QR encoder without a library is a
  few hundred lines; the link can be sent by message or typed.
- **PBKDF2 in the browser** (210,000 is the usual figure; Saba uses 100,000 so a
  phone approves in well under a second). WebCrypto has no scrypt. A backup
  moved between the two kinds of till keeps its PINs only on the kind that made them.

## Deliberate shortcuts (search for `shortcut:`)

- Server sessions do not expire on their own; signing out ends one.
- A timestamp cursor can miss a write that commits after a later-stamped one.
  Fine for a handful of devices; use a server-side sequence if many write at once.
- In the browser till, an invoice number taken from the shared database is
  spent even if the bill is then refused, leaving a gap.
- The browser till keeps the first owner PIN in local storage until the owner
  confirms they have written it down, because a browser till has no recovery
  command.

## Failures this design remembers

Most are covered by a test. Two were checked by breaking the fix and watching
the suite fail: the start guard ("exited with code 0 instead of listening")
and the push merge ("the shared copy lost a spell"). The rest have not had that
check yet.

- The entry file's start guard uses `pathToFileURL`; gluing `file://` onto a
  Windows path never matched and the till exited 0 without starting. The API
  tests spawn the entry file, as `npm start` does.
- Shutdown closes idle keep-alive connections at once (once: 70 seconds).
- Signal handlers live in the command-line branch, not in `start()`.
- One port counter for every suite.
- The printer test measures wrapped text, not escape codes; a 98-character dish
  name wraps on 48-column paper.
- Settings are read per request and passed into `costOrder`; nothing reads the
  constant.
- "No staff and no settings" is not a new device: every store must be empty.
- Pushing an accumulating record merges with the shared copy first.

## Tests

`node tests/all.mjs [suite…]`. Suites: `money order days-and-reports handlers
api printer sql sync browser`. The `sql` suite needs a PostgreSQL reachable by
`psql` (`SABA_PSQL`, default `runuser -u postgres -- psql`); the `browser` suite
needs Playwright's Chromium. Each says plainly when it could not run.
