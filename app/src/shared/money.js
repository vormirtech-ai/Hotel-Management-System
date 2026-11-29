// Money. Every amount is an integer number of paise; rates are integer basis
// points (1000 = 10%). Invariant: whenever a total is cut into parts, the parts
// add back to the total exactly — a split bill that is a paisa short is a
// drawer that never balances.

export function isPaise(n) { return Number.isSafeInteger(n); }

// "1,234.5" / "1234.50" / "₹ 12" -> paise. Returns null for anything that is
// not a plain amount, so a typo cannot become a price.
export function parse(text) {
  const s = String(text ?? '').replace(/[₹,\s]/g, '');
  const m = /^(-?)(\d+)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const p = Number(m[2]) * 100 + Number((m[3] || '').padEnd(2, '0'));
  return m[1] ? -p : p;
}

// Indian grouping (12,34,567.89). Decimals appear here and nowhere else.
export function fmt(paise) {
  const neg = paise < 0, a = Math.abs(paise);
  const r = String(Math.floor(a / 100));
  const head = r.length > 3 ? r.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',') + ',' + r.slice(-3) : r;
  return (neg ? '-' : '') + head + '.' + String(a % 100).padStart(2, '0');
}

// amount × bp / 10000, rounded half away from zero, in integers only.
export function pct(paise, bp) {
  const n = paise * bp, s = Math.sign(n);
  return s * Math.floor((Math.abs(n) + 5000) / 10000);
}

// Cut `total` in proportion to `weights` (non-negative integers) by largest
// remainder. Zero weights get nothing; all-zero weights split evenly.
export function distribute(total, weights) {
  if (!weights.length) return [];
  let w = weights.map(x => Math.max(0, Math.trunc(x)));
  let sum = w.reduce((a, b) => a + b, 0);
  if (sum === 0) { w = w.map(() => 1); sum = w.length; }
  const sign = total < 0 ? -1 : 1, t = Math.abs(total);
  // BigInt for the products: a day's takings × a large weight can pass 2^53.
  const parts = w.map((x, i) => {
    const num = BigInt(t) * BigInt(x);
    return { i, q: Number(num / BigInt(sum)), r: Number(num % BigInt(sum)) };
  });
  let left = t - parts.reduce((a, p) => a + p.q, 0);
  [...parts].sort((a, b) => b.r - a.r || a.i - b.i).forEach(p => { if (left > 0 && w[p.i] > 0) { p.q++; left--; } });
  return parts.map(p => sign * p.q);
}

export const split = (total, n) => distribute(total, Array(Math.max(1, n)).fill(1));
