// The carte a fresh till starts with, so the order screen is usable on day one.
// Prices in paise. Replace it from the Menu screen; nothing reads this after the
// first run.

const d = (id, name, cat, course, station, rs, halfRs = null, mods = []) => ({
  id, name, cat, course, station, pricePaise: rs * 100, halfPricePaise: halfRs ? halfRs * 100 : null,
  mods: mods.map(([n, r]) => ({ name: n, paise: r * 100 })), out: false, archived: false,
});
const spice = [['Mild', 0], ['Extra spicy', 0]];

export const STARTER_CARTE = [
  d('m1', 'Galouti kebab', 'Kebabs', 'Starters', 'TANDOOR', 695, null, [['Extra ulte tawa paratha', 60]]),
  d('m2', 'Tandoori jhinga', 'Kebabs', 'Starters', 'TANDOOR', 1250),
  d('m3', 'Dahi ke kebab', 'Kebabs', 'Starters', 'TANDOOR', 545),
  d('m4', 'Murgh malai tikka', 'Kebabs', 'Starters', 'TANDOOR', 645, 375, spice),
  d('m5', 'Dal Saba', 'Curries', 'Mains', 'KITCHEN', 495, 295),
  d('m6', 'Nalli nihari', 'Curries', 'Mains', 'KITCHEN', 1150, null, spice),
  d('m7', 'Paneer khurchan', 'Curries', 'Mains', 'KITCHEN', 625, 375, spice),
  d('m8', 'Lamb dum biryani', 'Rice', 'Mains', 'KITCHEN', 895, 525, [['Extra raita', 75]]),
  d('m9', 'Butter naan', 'Breads', 'Mains', 'TANDOOR', 125),
  d('m10', 'Shahi tukda', 'Desserts', 'Desserts', 'KITCHEN', 395),
  d('m11', 'Kesar phirni', 'Desserts', 'Desserts', 'KITCHEN', 345),
  d('m12', 'Fresh lime soda', 'Drinks', 'Drinks', 'BAR', 195, null, [['Sweet', 0], ['Salted', 0]]),
  d('m13', 'Masala chaas', 'Drinks', 'Drinks', 'BAR', 175),
];
