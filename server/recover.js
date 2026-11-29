// Recovery, run at the till itself:  node server/recover.js [--data ./data] [--name Owner]
// Gives the named owner (created if missing) a fresh PIN and prints it once.
//
// Why a command and not an endpoint: somebody standing at this machine can
// already do anything to the database file, but somebody merely on the
// restaurant's wi-fi must not be able to reset the owner.

import { resolve, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore } from './store.js';
import { makeTill } from '../app/src/shared/handlers.js';

export async function recover(dataDir, name = 'Owner') {
  const io = openStore(dataDir), till = makeTill(io);
  try {
    const staff = await io.all('staff');
    let owner = staff.find(s => s.role === 'admin' && s.name.toLowerCase() === name.toLowerCase());
    if (!owner) owner = { id: io.id(), name, role: 'admin', active: true, pin: null };
    owner.active = true;
    const pin = await till.newPin(owner);
    owner.pin = await io.hashPin(pin);
    await io.tx(async t => {
      await t.put('staff', owner);
      for (const l of await t.all('locks')) await t.del('locks', l.id); // a locked-out owner is the usual reason to be here
    });
    return { name: owner.name, pin };
  } finally { io.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = (n, f) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : f; };
  const here = dirname(fileURLToPath(import.meta.url));
  const r = await recover(resolve(arg('data', process.env.SABA_DATA || join(here, '..', 'data'))), arg('name', 'Owner'));
  console.log(`\n  ${r.name} can now sign in with PIN ${r.pin}\n  It is shown this once.\n`);
}
