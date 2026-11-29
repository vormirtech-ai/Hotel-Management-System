# What Saba is

Saba runs the floor, the kitchen pass and the till of a fine-dining
restaurant. Everything a member of staff does mid-service takes seconds.

## Who uses it

| Role | Opens | Never |
|---|---|---|
| **Owner** (admin) | everything: the takings, Setup, staff, backups | — |
| **Manager** | floor, orders, kitchen, bills, the book, the menu, hours | the takings |
| **Captain** | floor, orders, kitchen, bills, the book, hours | the menu, Setup, the takings |
| **Waiter** | floor, orders, hours | the rest |
| **Kitchen** | the kitchen display | everything else |

A manager can also approve something for a captain by typing their PIN on the
captain's screen.

## What it does

- **Floor.** Every table at a glance: free, seated (with what is held and what is
  cooking), or billed. Tap to seat; bookings due now are offered.
- **Order.** Ring dishes against a seat. Half plates have their own price. Options
  ("extra raita") and a note for the kitchen. Dishes are **held** until you fire
  a course; firing sends one ticket per kitchen station.
- **Kitchen.** The tickets, oldest first, turning amber and then red as they wait.
  The pass bumps each one Ready, then Served.
- **Bills.** Discount, service charge, raise and print the bill, split it, take
  payment by cash, card or UPI, in parts or per share.
- **Corrections, with a manager.** Comp a dish, move a dish to the right table,
  remove a payment, reopen a bill, cancel a table. Each needs a reason and lands
  in the audit trail.
- **Book.** Reservations, seated straight onto a table.
- **Menu.** Prices, half prices, options, and 86-ing a dish for the night.
- **Hours.** Everyone clocks themselves in and out. The owner sees the roster.
- **Takings.** The day's bills, by tender; GST; comps and cancellations; closing
  the day against the counted cash; the audit trail; an export for Excel.

## What it deliberately does not do

- No public page, no QR menu, no online ordering: a restaurant's bills do not
  belong on the open internet.
- No stock or recipe costing, no loyalty programme, no accounting export beyond
  the spreadsheet.
- The browser till does not drive a ticket printer (a web page cannot open a
  printer socket). The server till does.
