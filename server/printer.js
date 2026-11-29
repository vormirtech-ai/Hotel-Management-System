// The kitchen printer: ESC/POS over a network socket (tcp://host:9100) or a
// device file (/dev/usb/lp0, \\.\COM3, or a Windows share \\PC\Printer).
//
// Invariant: print() never rejects and is never awaited by a transaction. A
// printer that is off, out of paper or unplugged costs one log line per outage
// — not one per docket — and never takes a table's order down with it.

import net from 'node:net';
import { appendFile } from 'node:fs/promises';

// The printer's code page has no ₹, no curly quotes, no accents. Fold to ASCII.
export const fold = s => String(s ?? '').replace(/₹/g, 'Rs').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\x20-\x7e]/g, '?');

export function wrap(text, cols, indent = '') {
  const out = []; let line = '';
  for (let w of fold(text).split(/\s+/).filter(Boolean)) {
    while (w) {
      if (!line.trim()) {               // start of a line: a word longer than the paper is cut
        const room = cols - line.length;
        if (w.length <= room) { line += w; w = ''; } else { out.push(line + w.slice(0, room)); w = w.slice(room); line = indent; }
      } else if (line.length + 1 + w.length <= cols) { line += ' ' + w; w = ''; }
      else { out.push(line); line = indent; }
    }
  }
  if (line.trim()) out.push(line);
  return out;
}

// The docket as plain lines: [{ text, big }]. Big lines are double width, so
// they get half the columns. Laying out separately from encoding is what lets
// a test measure what lands on the paper, not the escape codes around it.
export function layoutKot(kot, cols = 48) {
  const L = [], big = t => wrap(t, Math.floor(cols / 2)).forEach(text => L.push({ text, big: true }));
  big(`TABLE ${kot.table}  ${kot.station}`);
  wrap(`KOT ${kot.no}  ${kot.course}  covers ${kot.covers}  by ${kot.captain}`, cols).forEach(text => L.push({ text }));
  wrap(new Date(kot.firedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }), cols).forEach(text => L.push({ text }));
  L.push({ text: '-'.repeat(cols) });
  for (const it of kot.items) {
    wrap(`${it.qty} x ${it.name}${it.seat ? `  [seat ${it.seat}]` : ''}`, Math.floor(cols / 2), '    ').forEach(text => L.push({ text, big: true }));
    for (const extra of [...(it.mods || []), it.note].filter(Boolean)) wrap(`  > ${extra}`, cols, '    ').forEach(text => L.push({ text }));
  }
  L.push({ text: '-'.repeat(cols) });
  return L;
}

const ESC = 0x1b, GS = 0x1d;
export function encode(lines) {
  const parts = [Buffer.from([ESC, 0x40])];
  for (const l of lines) {
    parts.push(Buffer.from([GS, 0x21, l.big ? 0x11 : 0x00]), Buffer.from(l.text + '\n', 'ascii'));
  }
  parts.push(Buffer.from([GS, 0x21, 0x00]), Buffer.from('\n\n\n'), Buffer.from([GS, 0x56, 0x42, 0x00]));
  return Buffer.concat(parts);
}

function send(target, bytes) {
  if (target.startsWith('tcp://')) {
    const u = new URL(target);
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: u.hostname, port: Number(u.port) || 9100 });
      sock.setTimeout(4000, () => sock.destroy(new Error('printer timed out')));
      sock.on('error', reject);
      sock.on('connect', () => sock.end(bytes));
      sock.on('close', err => (err ? null : resolve()));
    });
  }
  return appendFile(target, bytes);
}

let down = false;
export async function print(target, lines, log = console) {
  if (!target) return false;
  try {
    await send(target, encode(lines));
    if (down) { log.log(`printer ${target} is back`); down = false; }
    return true;
  } catch (e) {
    if (!down) { log.log(`printer ${target} is not printing (${e.message}); dockets will show on the kitchen screen only`); down = true; }
    return false;
  }
}
export const resetPrinterState = () => { down = false; };
