// Hours: everyone clocks themselves in and out. Only the owner sees the roster.
import { h } from '../core/dom.js';
import { btn, hours } from './ui.js';

export function hoursView({ S, call, refresh }) {
  return [
    h('div.head', h('h1', 'Hours')),
    h('section.card.center',
      h('p', S.clockedIn ? 'You are clocked in.' : 'You are clocked out.'),
      h('p.bigpin', hours(S.myHoursToday)), h('p.muted', 'today'),
      btn(S.clockedIn ? 'Clock out' : 'Clock in', async () => { if (await call('POST /api/clock', {})) refresh(); }, S.clockedIn ? 'ghost big' : 'primary big')),
  ];
}
