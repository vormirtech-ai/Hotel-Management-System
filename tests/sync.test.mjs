import assert from 'node:assert/strict';
import { suite } from './lib.mjs';
import { cutPage, merge, mergeUp, strip, same, FLOW } from '../app/src/net/till/sync.js';
import { SYNCED } from '../app/src/shared/handlers.js';

const row = (ref, t) => ({ ref, updated_at: `2026-01-01T00:00:0${t}.000000+00:00` });
suite('sync', t => {
  t('a full page whose tail shares a timestamp leaves that tail for the next page', () => {
    assert.deepEqual(cutPage([row('a', 1), row('b', 2), row('c', 2)], 3).map(r => r.ref), ['a']);
    assert.deepEqual(cutPage([row('a', 1), row('b', 2)], 3).map(r => r.ref), ['a', 'b'], 'a short page is the end: take it all');
    assert.deepEqual(cutPage([row('a', 2), row('b', 2), row('c', 2)], 3).map(r => r.ref), ['a', 'b', 'c'], 'one timestamp: take it, or the cursor stalls');
  });
  t('every synced store has a direction, and PINs never travel', () => {
    for (const s of SYNCED) assert.ok(FLOW[s], s);
    assert.equal('pin' in strip('staff', { id: 's', name: 'A', pin: 'pbkdf2$..' }), false);
    assert.equal(merge('staff', { id: 's', pin: 'local-hash' }, { id: 's', name: 'B' }).pin, 'local-hash');
  });
  t('attendance spells union; a closed spell beats the same spell still open', () => {
    const m = merge('attendance', { id: 'x', spells: [{ in: 1, out: null }, { in: 5, out: 6 }] }, { id: 'x', spells: [{ in: 1, out: 3 }, { in: 9, out: null }] });
    assert.deepEqual(m.spells, [{ in: 1, out: 3 }, { in: 5, out: 6 }, { in: 9, out: null }]);
  });
  t('a bill this device raised is not replaced from the cloud; payments are unioned, voids win', () => {
    const local = { id: 'o', device: 'K7', invoice: { no: 'INV-1' }, status: 'SETTLED', payments: [{ id: 'p1', at: 1, void: null }] };
    const incoming = { id: 'o', device: 'K7', invoice: { no: 'INV-1' }, status: 'OPEN', payments: [{ id: 'p1', at: 1, void: { by: 'M' } }, { id: 'p2', at: 2, void: null }] };
    const m = merge('orders', local, incoming, 'K7');
    assert.equal(m.status, 'SETTLED');
    assert.deepEqual(m.payments.map(p => [p.id, !!p.void]), [['p1', true], ['p2', false]]);
    assert.equal(merge('orders', local, incoming, 'Q2').status, 'OPEN', 'another device takes the cloud copy');
  });
  t('merging what is already held changes nothing, so nothing is queued back (no ping-pong)', () => {
    const rec = { id: 'x', spells: [{ in: 1, out: 2 }] };
    assert.ok(same(merge('attendance', rec, structuredClone(rec)), rec));
    assert.ok(same({ b: 1, a: { d: 2, c: 3 } }, { a: { c: 3, d: 2 }, b: 1 }));
  });
  t('on the way up, accumulating records merge with the shared copy instead of replacing it', () => {
    assert.equal(mergeUp('attendance', { id: 'x', spells: [{ in: 2, out: null }] }, { id: 'x', spells: [{ in: 1, out: 3 }] }).spells.length, 2);
    const o = mergeUp('orders', { id: 'o', status: 'SETTLED', payments: [{ id: 'a', at: 1 }] }, { id: 'o', status: 'BILLED', payments: [{ id: 'b', at: 2 }] });
    assert.deepEqual([o.status, o.payments.length], ['SETTLED', 2]);
  });
});
