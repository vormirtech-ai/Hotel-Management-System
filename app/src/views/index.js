// Route name -> screen. The permission table (shared/perms.js) decides who sees which.
import { floor } from './floor.js';
import { order } from './order.js';
import { bills, bill } from './bill.js';
import { kitchen } from './kitchen.js';
import { book } from './book.js';
import { menu } from './menu.js';
import { hoursView } from './hours.js';
import { takingsView } from './takings.js';
import { staffView } from './staff.js';
import { setup, join } from './setup.js';

export const VIEWS = { floor, order, bills, bill, kitchen, book, menu, hours: hoursView, takings: takingsView, staff: staffView, setup, join };
export const TITLES = { floor: 'Floor', order: 'Order', kitchen: 'Kitchen', bills: 'Bills', book: 'Book', menu: 'Menu', hours: 'Hours',
                        takings: 'Takings', staff: 'Staff', setup: 'Setup' };
