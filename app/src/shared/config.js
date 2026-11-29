// Every default an operator might want to change, in one place. Settings saved
// from the Setup screen override these key by key; code must read the merged
// object passed to it (cfg(settings)), never these constants directly — that
// exact mistake once made the service charge "configurable" while bills kept
// costing at 10%.

export const DEFAULTS = {
  restaurant: 'Saba Fine Dine',
  address: '',
  gstin: '',
  serviceChargeBp: 1000,        // 10%, on the bill after discount
  cgstBp: 250, sgstBp: 250,     // 5% GST on restaurant service, split CGST/SGST
  discountApprovalBp: 1000,     // a discount above 10% needs a manager
  tenders: ['CASH', 'CARD', 'UPI'],
  tables: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'P1', 'P2'],
  stations: ['KITCHEN', 'TANDOOR', 'BAR'],
  courses: ['Starters', 'Mains', 'Desserts', 'Drinks'],
  dayRolloverHour: 4,           // a 1am bill belongs to the evening before
  tzOffsetMinutes: 330,         // IST; the business day is local to the restaurant
  lateKotMinutes: [10, 20],     // amber, then red, on the kitchen board
  pinAttempts: 5, pinLockMinutes: 15,
  printer: '',                  // tcp://192.168.1.50:9100 or /dev/usb/lp0; blank = no printer
  printerColumns: 48,
  syncSeconds: 20,
};

export const cfg = settings => ({ ...DEFAULTS, ...(settings || {}) });

export const INVOICE_PREFIX = 'INV-';
export const CANCEL_POLICY = [
  'A settled bill is never cancelled. A manager reopens it, with a reason, and that is recorded.',
  'Before the kitchen has seen anything and before a bill is printed, a captain may cancel a table as their own correction.',
  'Once any course has been fired, or the bill has been printed, cancelling needs a manager\'s approval and a reason.',
  'A cancelled table is kept, marked VOID with its reason, and is not counted in the takings.',
];
