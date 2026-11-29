import assert from 'node:assert/strict';
import { suite } from './lib.mjs';
import { layoutKot, encode, fold, wrap } from '../server/printer.js';

const kot = name => ({ table: '12', station: 'KITCHEN', no: '12/3', course: 'Mains', covers: 4, captain: 'Asha', firedAt: Date.UTC(2026, 10, 20, 14),
  items: [{ name, qty: 2, seat: 3, note: 'no onion, no garlic, gravy on the side please — guest is allergic', mods: ['Extra spicy'] }] });

suite('printer', t => {
  t('a 98-character dish name wraps on 48-column paper (measured as text, not escape codes)', () => {
    const name = 'Slow-braised Awadhi lamb shank in saffron and cardamom korma with caramelised shallots and mint';
    assert.ok(name.length >= 95);
    const lines = layoutKot(kot(name), 48);
    for (const l of lines) assert.ok(l.text.length <= (l.big ? 24 : 48), `"${l.text}" (${l.text.length}) is wider than the paper`);
    const printed = lines.map(l => l.text).join(' ').replace(/\s+/g, ' ');
    for (const w of name.split(' ')) assert.ok(printed.includes(w), `lost "${w}"`);
  });
  t('the encoded bytes carry no line wider than the paper once escape codes are removed', () => {
    const bytes = encode(layoutKot(kot('x'.repeat(98)), 48));
    const text = bytes.toString('latin1').replace(/\x1b\x40|\x1d\x21[\s\S]|\x1d\x56\x42\x00/g, '');
    for (const line of text.split('\n')) assert.ok(line.length <= 48, line);
  });
  t('Unicode folds to the printer character set', () => {
    assert.equal(fold('Crème brûlée ₹450 — “chef’s”'), 'Creme brulee Rs450 - "chef\'s"');
    assert.match(fold('ढाबा'), /^\?+$/);
    assert.deepEqual(wrap('a b c', 3), ['a b', 'c']);
  });
});
