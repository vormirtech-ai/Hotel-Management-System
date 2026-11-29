// Small pieces every screen uses. Display only: nothing here does arithmetic
// on money beyond formatting what the till already worked out.
import { h } from '../core/dom.js';
import { fmt } from '../shared/money.js';
import { lineName } from '../shared/order.js';

export const rs = p => '₹' + fmt(p);
export const mins = (from, now) => Math.max(0, Math.floor((now - from) / 60000));
export const timeOf = ts => new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export const dateTimeOf = ts => new Date(ts).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const hours = ms => `${Math.floor(ms / 3600000)}h ${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}m`;
export const active = o => o.status === 'OPEN' || o.status === 'BILLED';
export const chip = (text, kind = '') => h('span.chip' + (kind ? '.' + kind : ''), text);
export const empty = text => h('p.empty', text);
export const card = (...kids) => h('section.card', ...kids);
export const btn = (label, onclick, cls = '', attrs = {}) => h('button' + (cls ? '.' + cls.split(' ').join('.') : ''), { type: 'button', onclick, ...attrs }, label);
export { lineName };
export const STATUS = { OPEN: ['Open', 'blue'], BILLED: ['Billed', 'gold'], SETTLED: ['Settled', 'green'], VOID: ['Cancelled', 'grey'] };
export const statusChip = s => chip(...STATUS[s]);
export function money(rows) {
  return h('dl.money', rows.filter(Boolean).map(([k, v, cls]) => [h('dt' + (cls ? '.' + cls : ''), k), h('dd' + (cls ? '.' + cls : ''), v)]));
}
