# Saba Restaurant Suite

Billing and kitchen order tickets for a fine-dining restaurant. A captain seats
a table, rings dishes against seats, fires a course to the kitchen and settles
the bill. The kitchen watches the pass on a screen (and a ticket printer). The
owner reads the takings.

It comes in two forms, built from **one** set of rules (`app/src/shared/`):

| | **The server till** | **The browser till** |
|---|---|---|
| What runs | `npm start` on one computer in the back office | the `app/` folder on any static host (GitHub Pages) |
| Where records live | `data/saba.db` on that computer (SQLite) | each browser (IndexedDB), optionally shared through a free Supabase project |
| Who connects | every phone, tablet and screen in the building, over the restaurant's wi-fi | each device is a till of its own |
| Needs the internet | no | no — sharing is optional, and works offline then catches up |
| Kitchen printer | yes (ESC/POS over the network or a device file) | no (bills print from the browser) |

The page always says which one you are looking at: the indicator in the header
reads **Till connected**, **Shared**, or **This device only** (amber).

**For a restaurant, use the server till.** The browser till is for trying Saba
out, for a very small place, or for a phone that has to keep working away from
the building.

## Quick start

Needs [Node.js](https://nodejs.org) 22.13 or later. Nothing else: there is
nothing to `npm install`.

```bash
npm start
```

The first start prints the owner's PIN **once**. Write it down. Then open
`http://<this computer's address>:8080` on every device in the building.

To try the browser till instead: `node serve.js`, or double-click `start.bat`
(Windows) / `start.command` (Mac), then open `http://localhost:8000`. Opening
`app/index.html` directly from the folder does not work — browsers block what
Saba needs on a `file://` page — and the page says so.

Lost the owner's PIN? On the till computer: `npm run recover`.

## Documents

- [What Saba is](docs/what-it-is.md)
- [Installing it](docs/installing.md) — the till, the printer, starting with the computer, GitHub Pages, the shared database
- [Running it](docs/running.md) — for the restaurant: a service from seating to closing the day
- [How it is built](docs/how-it-is-built.md) — for whoever maintains it next

## Settings an operator can change

Every default lives in **`app/src/shared/config.js`**: service charge, GST
rates, the discount a captain may give without a manager, tables, ways to pay,
kitchen stations, courses, the business day's 4am rollover, ticket lateness,
PIN lockout, the printer. Most can also be changed by the owner on the Setup
screen, which overrides the file.

## The security model, plainly

- PINs are hashed with a salt each (scrypt on the server till, PBKDF2 in the
  browser). Nobody can read one back. There is no default PIN: each install
  generates the owner's and shows it once. Guessable PINs (runs, repeats,
  years) are refused, and five wrong tries lock the account and the device's
  address for 15 minutes.
- Permissions are enforced by the till, not the screen. A waiter who types the
  takings address gets a refusal. The whole model is one table in
  `app/src/shared/perms.js`, and the server refuses to start if it serves a
  route that table does not classify.
- Removing a payment, removing the service charge, a discount over the
  threshold, comps, moves and cancellations after the kitchen has seen a table
  need a manager (or a manager's PIN) and a reason, and each writes an audit
  entry with the actor, the amount, the reason and the approver.
- **The shared database (browser till only).** The Supabase *anon* key is
  public by design: any device holding it — including anyone you give the
  pairing link — can read and write the shared records. Saba keeps PINs out of
  it entirely (stripped before sending, refused by a check constraint), and a
  bill can only be changed by the device that raised it. Never put the
  *service role* key anywhere: not in the app, not in the repository, not in a
  message. Nothing a stranger can reach is published: there is no public page.

## Tests

```bash
npm test
```

**73 tests** (plus two steps that start and stop the browser), all passing, in
about 30 seconds. No test runner, nothing to install. They cover the money
arithmetic, every order rule, the API against the real entry file spawned as a
process with a real SQLite file and real HTTP, the printer layout, the setup
SQL against a real PostgreSQL, and — in a real Chromium — storage that survives
the tab, the outbox, sync between devices through a mock Supabase, the parity
of the two tills, and the layout at 360, 390, 820 and 1440 pixels. Run one
suite with `node tests/all.mjs api`.

The PostgreSQL checks need a reachable server (`SABA_PSQL`), and the browser
checks need Playwright; where either is missing the suite says the checks were
**not** run rather than passing quietly.

## Manual checklist before a restaurant goes live

1. Sign in as the owner; set the restaurant's name, GSTIN, tables and printer on Setup.
2. Add each member of staff; hand each their PIN in person.
3. Seat a table, ring a starter and a main, fire the starter. The docket prints and shows on the Kitchen screen.
4. Bump it Ready, then Served. Fire the main.
5. Raise the bill; it prints from the browser. Take part in cash, the rest by card.
6. As a captain, try to remove the cash payment: it asks for a manager's PIN and a reason.
7. Unplug the printer and fire a course: the table carries on; the till logs the printer once.
8. Pull the wi-fi from a tablet mid-order; ring two dishes and fire. Reconnect: the kitchen gets both, in order.
9. Close the day with the cash counted. Download a backup and keep it off the till.
