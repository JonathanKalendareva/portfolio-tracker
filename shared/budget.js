// The budget on Spending: what is left to spend in the main card's statement cycle.
//
//   left = money in the account that pays the cards − owed on every card − subscriptions still to come
//
// The limit is the account's live balance, so raises and money sent to people
// are in it by themselves. Only the main card's dates are used: every other card counts by what is
// owed on it, whenever its own statement closes, so its cycle does not matter. One second card,
// paid from another account, can have a budget of its own (budgetsOf()).

import { kindOf, isTransfer, isIncome, isOtherIn, liabilityRows, detailedOf, primaryOf, currencyOf } from './finance.js';
import { chargesBetween, subscriptionCharges } from './subscriptions.js';

const DAY = 86400_000;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cents = (v) => Math.round(v * 100) / 100;
const gap = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY); // days from b to a
const plus = (day, k) => new Date(Date.parse(day) + k * DAY).toISOString().slice(0, 10);
const same = (a, b) => Math.abs(a - b) < 0.015;
const isUsd = (x) => (currencyOf(x) || 'USD') === 'USD';
const boughtOn = (t) => t.authorized_date || t.date; // the day of the purchase, not of its posting

// The day `day` of the month k months from ym's, or that month's last day when it is shorter.
function monthDay(ym, k, day) {
  const [y, m] = ym.split('-').map(Number), last = new Date(Date.UTC(y, m + k, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + k, Math.min(day, last))).toISOString().slice(0, 10);
}

// Can a card that closes on `day` of the month have had this statement?
export const fitsStatement = (statementDate, day) => monthDay(statementDate.slice(0, 7), 0, day) === statementDate;

// The cycle today is in: { start, end, from }. It starts the day after a statement and ends with the
// next one, taken to come on the same day of the month (banks do not send the next date; it can be a
// day or two off). from is 'bank' or 'typed' (day, 1 to 31), or null when neither is known. A
// statement on the last day of a short month may be of a card that closes on the 29th, 30th or 31st:
// the typed day then says which, when it fits that statement (fitsStatement).
export function cycleOf({ statementDate = null, day = null, today }) {
  const typed = !statementDate || (day != null && fitsStatement(statementDate, day));
  const on = typed ? day : Number(statementDate.slice(8, 10));
  if (!on) return null;
  const from = typed ? 'typed' : 'bank', ym = today.slice(0, 7);
  // a statement dated today closes the last cycle once the bank has sent it
  let k = monthDay(ym, 0, on) < today || statementDate === today ? 1 : 0;
  return { start: plus(monthDay(ym, k - 1, on), 1), end: monthDay(ym, k, on), from };
}

// What is owed on a card, pending charges included once. Plaid's balance usually leaves pending ones
// out, but some banks count them. Which it is shows when the last statement and the rows since add up
// to the balance with them or without. When that cannot be told they are added: better to show too
// little left than too much.
function owedOn(a, rows, bill) {
  const balance = num(a.balances?.current);
  if (balance == null) return null;
  const sum = (l) => cents(l.reduce((s, t) => s + t.amount, 0));
  const waiting = rows.filter((t) => t.pending), pending = sum(waiting);
  let counted = false;
  if (waiting.length && !same(pending, 0) && bill?.statement != null && bill.statementDate) {
    // a row of the statement's own day may be on it or not
    const posted = [(t) => t.date > bill.statementDate, (t) => t.date >= bill.statementDate].map((since) => bill.statement + sum(rows.filter((t) => !t.pending && since(t))));
    counted = !posted.some((v) => same(v, balance)) && posted.some((v) => same(v + pending, balance));
  }
  return { balance, pending, counted, owed: cents(counted ? balance : balance + pending) };
}

// Card payments seen on one side only, in the last week, per card: { left, coming }, two Maps of card -> amount.
// left has gone from the bank account but the card does not show it, so it is no longer owed; coming is
// on the card but has not gone from the bank account, so that money is spoken for. pairs is
// [{ payer, money, cards: Set of ids }]: which account pays which cards. A payment whose card cannot be
// told (an amount equal to its balance or statement, else its bank's name) is left alone, except that
// the second account's goes to its one card.
function paymentsUnderway(cards, txs, kinds, pairs, today) {
  const recent = (t) => gap(today, t.date) <= 7;
  const out = txs.filter((t) => kinds.get(t.account_id) === 'cash' && t.amount > 0 && (detailedOf(t) === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' || (primaryOf(t) === 'LOAN_PAYMENTS' && t.ownMove)));
  const into = txs.filter((t) => kinds.get(t.account_id) === 'credit' && t.amount < 0 && isTransfer(t, 'credit'));
  const used = new Set(), answered = new Set(), left = new Map(), coming = new Map();
  const add = (map, id, v) => map.set(id, cents((map.get(id) || 0) + v));
  // the two sides of one payment: from the account that pays the card first, then from any other
  for (const own of [true, false]) for (const t of into) {
    if (answered.has(t)) continue;
    const payer = pairs.find((p) => p.cards.has(t.account_id))?.payer.account_id, off = (o) => Math.abs(gap(o.date, t.date));
    const m = out.filter((o) => !used.has(o) && same(o.amount, -t.amount) && off(o) <= 7 && (!own || o.account_id === payer)).sort((a, b) => off(a) - off(b))[0];
    if (m) { used.add(m); answered.add(t); } else if (!own && recent(t)) add(coming, t.account_id, -t.amount);
  }
  for (const t of out) {
    const pair = pairs.find((p) => p.payer.account_id === t.account_id);
    // a pending one that the account's balance does not show yet has not left it
    if (!pair || used.has(t) || !recent(t) || (t.pending && pair.money > num(pair.payer.balances?.current) - t.amount + 0.01)) continue;
    const text = `${t.name || ''} ${t.original_description || ''} ${t.merchant_name || ''}`.toLowerCase();
    const open = cards.filter((c) => c.owed - (left.get(c.id) || 0) >= t.amount - 0.015), mine = open.filter((c) => pair.cards.has(c.id));
    const exact = (c) => same(c.balance, t.amount) || (c.statement != null && same(c.statement, t.amount));
    const named = (c) => c.institution.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.length >= 4 && !/^(bank|card|cards|credit|union|financial|national)$/.test(w) && text.includes(w));
    const one = (l) => (l.length === 1 ? l[0] : null);
    const hit = one(mine.filter(exact)) || one(open.filter(exact)) || one(mine.filter(named)) || one(open.filter(named)) || (pair.extra ? one(mine) : null);
    // the bank may already say it got it, before listing the row
    if (!hit || (hit.lastPayment != null && same(hit.lastPayment, t.amount) && hit.lastPaymentDate >= plus(t.date, -2))) continue;
    add(left, hit.id, t.amount);
  }
  return { left, coming };
}

// The charges of the list due by `end` that no row shows yet: [{ id, name, kind, amount, on, late }].
// One due in the last 5 days with no row is late rather than missed; an older one is taken as charged
// under a name the matching does not know. Each row answers one charge, the nearest. of is
// subscriptionCharges()'s, when it is at hand.
export function stillToCome(list, rows, today, end, of = subscriptionCharges(list, rows)) {
  const out = [];
  for (const x of list) {
    if (!(x.amount > 0)) continue;
    const slack = x.cadence === 'weekly' ? 3 : 10;
    const seen = rows.filter((t) => of.get(t.transaction_id)?.id === x.id).map(boughtOn);
    // from further back, so an older charge takes its own row and leaves the newer one's
    const due = chargesBetween(x.next, x.cadence, plus(today, -5 - slack * 2), end).map((on) => ({ on, paid: false }));
    const pairs = due.flatMap((c) => seen.map((day, i) => ({ c, i, off: Math.abs(gap(day, c.on)) }))).filter((p) => p.off <= slack).sort((a, b) => a.off - b.off);
    const taken = new Set();
    for (const { c, i } of pairs) if (!c.paid && !taken.has(i)) { c.paid = true; taken.add(i); }
    for (const c of due) if (!c.paid && gap(today, c.on) <= 5) out.push({ id: x.id, name: x.name, kind: x.kind, amount: x.amount, on: c.on, late: c.on < today });
  }
  return out.sort((a, b) => a.on.localeCompare(b.on) || a.name.localeCompare(b.name));
}

// Paydays after today, up to `end`, and what reaches the account: [{ on, amount }]. pays is payNow()'s.
export function paydaysBefore(pays, accountId, today, end) {
  const out = [];
  for (const p of pays) {
    const amount = p.parts.find((x) => x.accountId === accountId)?.amount;
    if (!(amount > 0) || !p.perYear) continue;
    const on = Number(p.date.slice(8, 10)), ym = p.date.slice(0, 7), days = [];
    if (p.perYear >= 26) for (let day = p.date; day <= end; day = plus(day, p.perYear === 52 ? 7 : 14)) days.push(day);
    else for (let k = 0; monthDay(ym, k, 1) <= end; k++) {
      days.push(monthDay(ym, k, on));
      if (p.perYear === 24) days.push(on <= 15 ? monthDay(ym, k, on + 15) : monthDay(ym, k + 1, on - 15)); // twice a month: half a month on
    }
    for (const day of new Set(days)) if (day > today && day <= end) out.push({ on: day, amount });
  }
  return out.sort((a, b) => a.on.localeCompare(b.on));
}

// The card most was charged to in the last 90 days: the first guess at the main one.
export function busiestCard(transactions, accounts, today) {
  const by = new Map(accounts.filter((a) => kindOf(a) === 'credit').map((a) => [a.account_id, 0]));
  for (const t of transactions) if (by.has(t.account_id) && t.amount > 0 && gap(today, t.date) <= 90 && !isTransfer(t, 'credit')) by.set(t.account_id, by.get(t.account_id) + t.amount);
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// The entries only ever charged to that one card: a Set of their ids. charges is subscriptionCharges()'s.
function onlyOn(card, charges, rows) {
  const on = new Map(), byId = new Map(rows.map((t) => [t.transaction_id, t.account_id]));
  for (const [id, x] of charges) on.set(x.id, (on.get(x.id) || new Set()).add(byId.get(id)));
  return new Set([...on].filter(([, cards]) => cards.size === 1 && cards.has(card)).map(([id]) => id));
}

// The cycle's own money, once subscriptions are out of it: { flex, spent, charged, chargedIds, before }.
// flex is what can be spent freely in the cycle, spent + left; spent is every charge but those of a
// subscription, which are in charged. before is what the account owes from before the cycle (below
// zero when some of this cycle is paid already): money − before − charged − still to come = flex.
function flexOf(rows, charges, { left, subs, money }) {
  const isSub = (t) => charges.has(t.transaction_id), sum = (l) => cents(l.reduce((s, t) => s + t.amount, 0));
  const ofSubs = rows.filter(isSub), charged = sum(ofSubs), spent = sum(rows.filter((t) => !isSub(t))), flex = cents(spent + left);
  return { flex, spent, charged, chargedIds: ofSubs.map((t) => t.transaction_id), before: cents(money - flex - charged - subs) };
}

// budgetsOf(data, set, { list, pays, today }) -> one or two budgets, the main one first. set is
// { payer, card, day, extra: { payer, card, day } or null }. The second card, paid from an account
// of its own, is a budget apart: its debt, its spending and the subscriptions only ever charged to it
// are out of the main one, which has every other card. A budget is { missing } when something has to
// be set first ('payer', 'card', 'day' or 'balance'), else every figure on the page.
export function budgetsOf(data, set, { list = [], pays = [], today }) {
  const { accounts } = data, account = (id) => accounts.find((a) => a.account_id === id);
  const bills = new Map(liabilityRows(data.liabilities, accounts).cards.map((c) => [c.accountId, c]));
  const kinds = new Map(accounts.map((a) => [a.account_id, kindOf(a)]));
  // a pending row stays out once the one that replaced it is here
  const replaced = new Set(data.transactions.map((t) => t.pending_transaction_id).filter(Boolean));
  const txs = data.transactions.filter((t) => num(t.amount) != null && t.date && isUsd(t) && !(t.pending && replaced.has(t.transaction_id)));
  const spends = (t) => ['cash', 'credit'].includes(kinds.get(t.account_id)) && !isTransfer(t, kinds.get(t.account_id)) && !isIncome(t) && !isOtherIn(t, kinds.get(t.account_id));
  const rows = txs.filter(spends);

  const cards = [], skipped = [];
  for (const a of accounts.filter((x) => kindOf(x) === 'credit')) {
    const bill = bills.get(a.account_id), o = isUsd(a) ? owedOn(a, txs.filter((t) => t.account_id === a.account_id), bill) : null;
    if (!o) { skipped.push(a); continue; }
    cards.push({ id: a.account_id, account: a, institution: a.institutionName || '', ...o, statement: bill?.statement ?? null, statementDate: bill?.statementDate || null, due: bill?.due || null, lastPayment: bill?.lastPayment ?? null, lastPaymentDate: bill?.lastPaymentDate || null });
  }

  // Money: the balance, or what the bank says is available when that is less (it takes off pending
  // payments and holds); with no such figure, the pending rows are taken off here.
  const moneyIn = (payer) => {
    const { current, available } = payer.balances || {};
    if (!isUsd(payer)) return null;
    if (num(current) == null) return num(available);
    if (num(available) != null) return Math.min(current, available);
    return cents(current - txs.filter((t) => t.account_id === payer.account_id && t.pending && t.amount > 0).reduce((s, t) => s + t.amount, 0));
  };

  const extra = set?.extra?.card ? set.extra : null;
  const pairs = [set, extra].filter(Boolean).map((p) => {
    const payer = account(p.payer), main = account(p.card), isExtra = p === extra;
    const has = (id) => (isExtra ? id === extra.card : id !== extra?.card);
    return { payer, main, day: p.day, extra: isExtra, has, money: payer ? moneyIn(payer) : null, cards: new Set(cards.filter((c) => has(c.id)).map((c) => c.id)) };
  });
  const { left: paid, coming: later } = paymentsUnderway(cards, txs, kinds, pairs.filter((p) => p.payer && p.money != null), today);
  for (const c of cards) {
    c.paid = paid.get(c.id) || 0;
    // a card in credit does not pay another card
    c.owed = Math.max(0, cents(c.owed - c.paid));
    // what is left of the last statement: payments and refunds since come off it
    if (c.statement != null) {
      const off = c.statementDate ? txs.filter((t) => t.account_id === c.id && t.amount < 0 && t.date > c.statementDate).reduce((s, t) => s - t.amount, 0) : 0;
      c.unpaid = Math.min(c.owed, Math.max(0, cents(c.statement - off - c.paid)));
    } else c.unpaid = null;
  }
  const charges = subscriptionCharges(list, rows);
  const extras = extra ? onlyOn(extra.card, charges, rows) : new Set();

  return pairs.map((p) => {
    const missing = (why) => ({ missing: why, extra: p.extra });
    if (!p.payer) return missing('payer');
    if (!p.main) return missing('card');
    const cycle = cycleOf({ statementDate: bills.get(p.main.account_id)?.statementDate, day: p.day, today });
    if (!cycle) return missing('day');
    if (p.money == null) return missing('balance');
    const { payer, main, money } = p, mine = cards.filter((c) => p.has(c.id)), sum = (l, of) => cents(l.reduce((s, x) => s + of(x), 0));
    const coming = sum(mine, (c) => later.get(c.id) || 0);
    // the statements are paid in the order they are due, from the same money
    let rest = money - coming;
    for (const c of mine.filter((x) => x.unpaid > 0).sort((a, b) => String(a.due || '9').localeCompare(String(b.due || '9')))) { rest = cents(rest - c.unpaid); c.covered = rest >= -0.005; }
    const cycleRows = rows.filter((t) => mine.some((c) => c.id === t.account_id) && boughtOn(t) >= cycle.start && boughtOn(t) <= cycle.end);
    // matched against the whole list, so an entry of the other budget keeps its own charges
    const upcoming = stillToCome(list, rows, today, cycle.end, charges).filter((x) => extras.has(x.id) === p.extra), subs = sum(upcoming, (x) => x.amount);
    const owed = sum(mine, (c) => c.owed), left = cents(money - coming - owed - subs), days = gap(cycle.end, today) + 1;
    return { extra: p.extra, cycle, payer, main, money, coming, cards: mine, skipped: skipped.filter((a) => p.has(a.account_id)), upcoming, subs, left, days, ...flexOf(cycleRows, charges, { left, subs, money }), paydays: paydaysBefore(pays, payer.account_id, today, cycle.end) };
  });
}
