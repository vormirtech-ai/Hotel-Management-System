// Who may do what. This file is the whole permission model: the server checks
// every request against ROUTES and OPS, and refuses to start if it serves a
// route that is not listed here — a route nobody classified is a route nobody
// protected. The interface reads the same table only to hide what you cannot use.

export const ROLES = ['admin', 'manager', 'captain', 'waiter', 'kitchen'];

const SCREENS = {
  admin:   ['floor', 'order', 'kitchen', 'bills', 'book', 'menu', 'hours', 'takings', 'staff', 'setup'],
  manager: ['floor', 'order', 'kitchen', 'bills', 'book', 'menu', 'hours'],
  captain: ['floor', 'order', 'kitchen', 'bills', 'book', 'hours'],
  waiter:  ['floor', 'order', 'hours'],
  kitchen: ['kitchen'],
};

// Abilities that let money leave a bill. Anyone else needs a holder's PIN.
const ABILITIES = { admin: ['void', 'discount', 'move'], manager: ['void', 'discount', 'move'] };

export const screensOf = role => SCREENS[role] || [];
export const canSee = (role, screen) => screen === 'any' || screensOf(role).includes(screen);
export const can = (role, ability) => (ABILITIES[role] || []).includes(ability);

// Every route the till serves -> the screen it belongs to. 'any' = any signed-in
// account; 'public' = nobody signed in (only sign-in and the boot check).
export const ROUTES = {
  'GET /api/ping': 'public',
  'POST /api/login': 'public',
  'POST /api/logout': 'any',
  'GET /api/state': 'any',
  'POST /api/cmd': 'any',          // narrowed per command by OPS below
  'POST /api/open': 'order',
  'POST /api/menu': 'menu',
  'POST /api/book': 'book',
  'POST /api/clock': 'hours',
  'GET /api/roster': 'staff',
  'POST /api/staff': 'staff',
  'POST /api/settings': 'setup',
  'GET /api/takings': 'takings',
  'POST /api/close-day': 'takings',
  'GET /api/audit': 'takings',
  'GET /api/export': 'takings',
  'GET /api/backup': 'setup',
  'POST /api/restore': 'setup',
  'GET /api/events': 'any',
};

// Order commands -> the screen needed to issue them.
export const OPS = {
  ring: 'order', qty: 'order', fire: 'order', note: 'order',
  bump: 'kitchen',
  comp: 'order', move: 'order', cancel: 'order',
  discount: 'bills', service: 'bills', bill: 'bills', split: 'bills',
  pay: 'bills', unpay: 'bills', reopen: 'bills',
};
