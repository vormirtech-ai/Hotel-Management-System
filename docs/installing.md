# Installing Saba

## 1. The server till (for a restaurant)

One computer in the back office runs the till. Every phone, tablet and screen
in the building opens it in a browser over the restaurant's wi-fi. The internet
can be unplugged.

1. Install [Node.js](https://nodejs.org) 22.13 or later (the LTS installer is fine).
2. Copy this folder to the computer, e.g. `C:\Saba` or `/opt/saba`.
3. Start it: double-click `start-till.bat` (Windows), or run `npm start`.
4. The first start prints the **owner's PIN** once. Write it down.
5. Find the computer's address on the wi-fi (Windows: `ipconfig`; Mac/Linux:
   `ip addr` or System Settings) and open `http://<address>:8080` on each device.
   Give the till computer a fixed address in the router so this never changes.

Records live in `data/saba.db` next to the code. Back it up from the Setup
screen; restores keep a safety copy in `data/backups/` first.

**Lost the owner's PIN?** At the till computer: `npm run recover`
(or `node server/recover.js --name Owner`). It only runs on that machine, on
purpose: someone on the wi-fi cannot reset the owner.

### Start with the computer (survives a power cut)

- **Windows:** right-click `deploy\install-windows-service.bat` → *Run as
  administrator*. It registers a task that starts the till at boot, before
  anyone logs in. Undo with `schtasks /delete /tn SabaTill /f`.
- **Linux:** edit the paths and user in `deploy/saba-till.service`, then
  `sudo cp deploy/saba-till.service /etc/systemd/system/ && sudo systemctl enable --now saba-till`.
- **Mac:** add `start-till.bat`'s command (`node server/till.js`) as a Login Item,
  or use a launchd plist.

### The kitchen printer

Any ESC/POS thermal printer (Epson TM-T20/T82, TVS, most 80mm printers).

- **Network printer (recommended):** give it a fixed address and enter
  `tcp://192.168.1.50:9100` on Setup → Kitchen printer. It survives a restart.
- **USB on Linux:** `/dev/usb/lp0` (the till's user needs to be in the `lp` group).
- **USB on Windows:** share the printer (Printer properties → Sharing, e.g. as
  `Kitchen`) and enter `\\localhost\Kitchen`; or better, give the printer a
  network address and use `tcp://`. A USB share can change after Windows updates.
- 58mm paper: set Printer columns to 32.

A printer that is off or out of paper never holds up service: the docket still
shows on the Kitchen screen and the till logs the outage once.

## 2. The browser till on GitHub Pages

The `app/` folder is the whole static site. The workflow in
`.github/workflows/saba.yml` tests every branch and publishes `app/` from `main`.

Once, by hand (a workflow token is not allowed to do this):
**Settings → Pages → Build and deployment → Source: GitHub Actions.**
Then push to `main`. The site appears at `https://<owner>.github.io/<repo>/`.

Any other static host works the same way: copy `app/` (including `.nojekyll`).

## 3. Sharing the browser till between devices (optional)

1. Create a free project at [supabase.com](https://supabase.com).
2. Open its SQL editor and run `saba-setup.sql` (the same SQL is on Setup, with a
   Copy button). Running it again later is safe.
3. On the first device, Setup → Shared database: paste the **Project URL** and the
   **anon public** key (Project Settings → API). *Never the service role key.*
   **Test** names what is wrong if anything is: the URL, the key, the missing
   table, or the missing function.
4. **Connect.** If the database is empty this device's restaurant goes up
   (*founded*). If it already holds a restaurant, Saba asks first, says how many
   records on this device would be replaced, and downloads a backup before
   *joining*.
5. Setup then shows a link for the next device. Open it there and join.
6. PINs never leave the device they were set on. On a newly joined device the
   owner sets their own PIN once, then gives each person a PIN under Staff.
