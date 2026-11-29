// The kitchen display at the pass. Late tickets come to the front, coloured by
// how long they have waited; the pass bumps each one READY, then SERVED.
import { h } from '../core/dom.js';
import { mins, empty, btn, chip } from './ui.js';

let station = null;

export function kitchen(ctx) {
  const { S, act } = ctx;
  const [amber, red] = S.settings.lateKotMinutes;
  const kots = S.orders.filter(o => o.status !== 'VOID').flatMap(o => o.kots.filter(k => k.state !== 'SERVED').map(k => ({ k, o })))
    .filter(({ k }) => !station || k.station === station)
    .sort((a, b) => (a.k.state === 'READY') - (b.k.state === 'READY') || a.k.firedAt - b.k.firedAt);
  return [
    h('div.head', h('h1', 'Kitchen'), h('span.muted', `${kots.length} on the board`)),
    h('div.scroller.cats', btn('All', () => { station = null; ctx.paint(); }, station ? 'pill' : 'pill on'),
      S.settings.stations.map(s => btn(s, () => { station = s; ctx.paint(); }, station === s ? 'pill on' : 'pill'))),
    kots.length ? h('div.grid.kots', kots.map(({ k, o }) => {
      const age = mins(k.firedAt, S.now), late = k.state === 'FIRED' ? (age >= red ? 'red' : age >= amber ? 'amber' : '') : 'ready';
      return h('article.kot' + (late ? '.' + late : ''), { 'data-kot': k.no },
        h('header', h('b', `Table ${k.table}`), h('span', `${k.station} · ${k.no}`), h('span.age', `${age}m`)),
        h('ul', k.items.map(it => h('li', h('b', `${it.qty} × ${it.name}`), it.seat ? chip(`seat ${it.seat}`) : null,
          [...it.mods, it.note].filter(Boolean).map(x => h('small', x))))),
        h('footer', h('small', `${k.course} · ${k.captain}`),
          btn(k.state === 'FIRED' ? 'Ready' : 'Served', () => act({ op: 'bump', orderId: o.id, kotId: k.id }, { quiet: true }), k.state === 'FIRED' ? 'primary' : 'ghost')));
    })) : empty('Nothing on the board. Fired courses appear here.'),
  ];
}
