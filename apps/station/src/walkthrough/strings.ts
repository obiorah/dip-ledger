// L10N-01: the walkthrough's English strings (ONB-07), spread into i18n/en.ts. Keys start with `tour.`.
// A button is named by its own string, put in by walkthrough/cards.ts, so the two never differ.

export const tourEn = {
  'tour.skip': 'Skip',
  'tour.next': 'Next',
  'tour.done': 'Start work',
  'tour.again': 'Show me around again',

  'tour.openShift.title': 'Start your shift',
  'tour.openShift.text': 'On Home, tap “{open}”. Pick your nozzles. Type each opening meter.',
  'tour.sell.title': 'Record each sale',
  'tour.sell.text':
    'Tap “{sell}” at the bottom. Pick the nozzle, type the amount, pick how it was paid, then save.',
  'tour.readings.title': 'When the price changes',
  'tour.readings.text': 'Home tells you to enter the meters. Read each meter and type it at once.',
  'tour.closeShift.title': 'End your shift',
  'tour.closeShift.text':
    'On Home, tap “{close}”. Type each closing meter. Then count your cash and type it.',

  'tour.openTill.title': 'Open your till',
  'tour.openTill.text':
    'Tap “{till}” at the bottom. Count the cash in the drawer, type it, then tap “{open}”.',
  'tour.charge.title': 'Sell shop items',
  'tour.charge.text':
    'Scan the item or search its name. Tap “{charge}”, take the money, then tap “{finish}”.',
  'tour.closeTill.title': 'Close your till',
  'tour.closeTill.text': 'Tap “{close}”. Count the cash in the drawer and type it.',

  'tour.glance.title': 'See your station',
  'tour.glance.text': 'Home shows “{today}” and “{shifts}”. Tap a shift to see more.',
  'tour.decide.title': 'Check cash differences',
  'tour.decide.text':
    'When cash does not match, it shows under “{needs}”. Tap “{review}” to approve it or send it back.',

  'tour.tanks.title': 'Tanks and deliveries',
  'tour.tanks.text':
    'On Home, under “{more}”: tap “{dips}” to dip a tank, and “{delivery}” when a truck comes.',
  'tour.goods.title': 'Receive shop goods',
  'tour.goods.text': 'When goods come, tap “{receive}” on Home. Count them and save.',
  'tour.count.title': 'Count the shop',
  'tour.count.text': 'Tap “{count}” on Home. Type what you see on the shelf.',

  'tour.expenses.title': 'Record an expense',
  'tour.expenses.text': 'Tap “{expenses}” on Home. Type the amount and who was paid.',
  'tour.alerts.title': 'Read your alerts',
  'tour.alerts.text': 'Tap “{alerts}” at the bottom. New messages for you are there.',
  'tour.home.title': 'Start from Home',
  'tour.home.text': 'Home shows what needs you, and the fuel prices now.',

  'tour.safe.title': 'Your work is safe',
  'tour.safe.text':
    'No network? Keep working. The phone keeps it and sends it later. Going away? Tap the lock on Home.',
} as const;
