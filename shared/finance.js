// Portfolio Tracker: the maths of the money that comes from Plaid (accounts, spending, investments,
// debts) and the store the pages read it from. Like core.js it holds no drawing: the server uses
// the pure functions (net-worth snapshots, exports), the pages use them and the store.
//
//   import { finance, netWorth, spending, holdingRows, liabilityRows, exportTable, toCsv } from '/shared/finance.js';
//
//   finance.subscribe(fn); await finance.load(); await finance.refresh(force);
//   finance.data   what GET /api/finance answered (see server: plaid.mjs, snapshot())
//
// Plaid's signs: a transaction's amount is positive when money LEAVES the account and negative when
// it comes in. A credit card's or a loan's current balance is what is owed. Only US dollars are
// added up; an account in another currency is listed and left out of the sums.

import { call, localDay } from './common.js';

export const KINDS = {
  cash: { key: 'cash', name: 'Cash', debt: false },
  investments: { key: 'investments', name: 'Investments', debt: false },
  gold: { key: 'gold', name: 'Gold', debt: false },
  other: { key: 'other', name: 'Other assets', debt: false },
  credit: { key: 'credit', name: 'Credit cards', debt: true },
  loans: { key: 'loans', name: 'Loans', debt: true },
};

// depository -> cash, investment (and the older 'brokerage') -> investments, credit, loan, other
export function kindOf(account) {
  const t = account?.type;
  if (t === 'depository') return 'cash';
  if (t === 'investment' || t === 'brokerage') return 'investments';
  if (t === 'credit') return 'credit';
  if (t === 'loan') return 'loans';
  return 'other';
}

// Funds counted as cash rather than as an investment: SGOV (0-3 month Treasury bills) is commonly
// used to park cash, like a high-yield savings account. Wherever one is held, its value moves from
// Investments to Cash in net worth. Add a ticker here to treat another fund the same way.
export const CASH_TICKERS = new Set(['SGOV']);
export const isCashFund = (ticker) => CASH_TICKERS.has(String(ticker || '').trim().toUpperCase());

// parkedCash(holdings, securities, accounts) -> Map(account_id -> US dollars held in a cash fund)
// accounts are needed to tell a holding sent twice from two real lots (see uniqueHoldings).
export function parkedCash(holdings = [], securities = {}, accounts = []) {
  const out = new Map();
  for (const r of holdingRows(holdings, securities, accounts)) {
    if (!r.cashFund || r.value == null || (r.currency || 'USD') !== 'USD') continue;
    out.set(r.accountId, (out.get(r.accountId) || 0) + r.value);
  }
  return out;
}

// A transaction or holding carries its currency at the top; an account carries it in its balances.
export const currencyOf = (x) => x?.iso_currency_code || x?.unofficial_currency_code || (x?.balances ? currencyOf(x.balances) : null);
const isUsd = (x) => (currencyOf(x) || 'USD') === 'USD';
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// What an account is worth (an asset) or owes (a debt), as a positive number when it is what its
// kind says. A card with a credit balance owes a negative amount, which lowers the debts.
export function accountValue(account) {
  const b = account?.balances || {};
  const kind = kindOf(account);
  if (kind === 'cash') return n(b.current) ?? n(b.available);
  return n(b.current);
}

// netWorth(accounts, goldMelt, parked) -> { cash, investments, gold, other, assets, credit, loans, debts, net,
//   parked, kinds: [{ key, name, debt, value, count }],
//   foreign: [accounts in another currency], unknown: [accounts with no balance] }
// goldMelt is the gold stack's melt value (core.js compute().totals.melt), or null. parked is
// parkedCash(): what investment accounts hold in cash funds, counted as cash (out.parked is its sum).
export function netWorth(accounts = [], goldMelt = null, parked = null) {
  const out = { cash: 0, investments: 0, gold: n(goldMelt) ?? 0, other: 0, credit: 0, loans: 0, parked: 0, foreign: [], unknown: [] };
  const counts = { cash: 0, investments: 0, gold: goldMelt != null && goldMelt > 0 ? 1 : 0, other: 0, credit: 0, loans: 0 };
  for (const a of accounts) {
    if (!isUsd(a)) { out.foreign.push(a); continue; }
    const v = accountValue(a);
    if (v == null) { out.unknown.push(a); continue; }
    const kind = kindOf(a);
    const p = kind === 'investments' ? Math.min(Math.max(parked?.get(a.account_id) || 0, 0), Math.max(v, 0)) : 0;
    out[kind] += v - p;
    out.cash += p;
    out.parked += p;
    counts[kind] += 1;
  }
  out.assets = out.cash + out.investments + out.gold + out.other;
  out.debts = out.credit + out.loans;
  out.net = out.assets - out.debts;
  out.kinds = Object.values(KINDS).map((k) => ({ ...k, value: out[k.key], count: counts[k.key] })).filter((k) => k.count || k.value);
  return out;
}

// One day's figures, as the server keeps them in networth.json.
export function snapshotOf(accounts, goldMelt, parked = null) {
  const w = netWorth(accounts, goldMelt, parked);
  const r = (x) => Math.round(x * 100) / 100;
  return { cash: r(w.cash), investments: r(w.investments), gold: r(w.gold), other: r(w.other), credit: r(w.credit), loans: r(w.loans), assets: r(w.assets), debts: r(w.debts), net: r(w.net) };
}

// ---------------------------------------------------------------- the days before the app kept any

const dayAfter = (iso, by = 1) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10); };

// The price of a metal on a day from the days whose price is known: that day's, else a straight
// line between the known days either side, else the nearest one.
function priceLine(known = {}) {
  const pts = Object.entries(known).filter(([d, v]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && v > 0).sort((a, b) => a[0].localeCompare(b[0]));
  return (day) => {
    if (!pts.length) return null;
    let lo = 0, hi = pts.length - 1;
    if (day <= pts[0][0]) return pts[0][1];
    if (day >= pts[hi][0]) return pts[hi][1];
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] <= day) lo = mid; else hi = mid; }
    const [d0, p0] = pts[lo], [d1, p1] = pts[hi];
    const f = (Date.parse(day) - Date.parse(d0)) / (Date.parse(d1) - Date.parse(d0));
    return p0 + (p1 - p0) * f;
  };
}

// The prices a metal's rebuilt days are drawn from: the price source's days (market { 'YYYY-MM-DD':
// price }, today's included) and, where the source has no day, a purchase's own purchase-day price
// (buys [{ date, price, source }]). A price typed by hand never counts: it may be what was paid, a
// total or a typo, and one wrong day would value the whole stack at it. Nor does one more than
// `within` (20%) off the source's line when the source has a day within 30 days of it.
export function metalPrices(market = {}, buys = [], { within = 0.2 } = {}) {
  const out = { ...market };
  const line = priceLine(market);
  const days = Object.keys(market).filter((d) => market[d] > 0);
  for (const b of buys) {
    if (b.source === 'manual' || !(b.price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || out[b.date] > 0) continue;
    const near = days.some((d) => daysApart(d, b.date) <= 30);
    const m = near ? line(b.date) : null;
    if (m > 0 && Math.abs(b.price / m - 1) > within) continue;
    out[b.date] = b.price;
  }
  return out;
}

// Money moved between a bank account and an investment account (or a crypto exchange), by Plaid's category.
const toInvestments = (t) => /^TRANSFER_(IN|OUT)$/.test(primaryOf(t)) && /INVESTMENT|CRYPTO/.test(detailedOf(t));
// A loan paid from a bank account (a card being paid is not a loan here).
const loanPaid = (t) => primaryOf(t) === 'LOAN_PAYMENTS' && detailedOf(t) !== 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT';
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

// Money moved between two accounts here (a card paid from a bank, savings to checking) shows as two
// rows, and the banks may date them days apart: a card can show the payment before the bank takes
// it, and for those days the money would count in both. Each row out is matched with a row in of
// the same amount on another account here within 7 days (nearest first, a pair Plaid files as a
// transfer before one it does not: banks file the two halves under different categories), and
// both are dated the later day. A wrong match only moves two rows a few days. Answers copies; rows
// not matched are kept as they are. kind: account_id -> kind.
const MOVE_DAYS = 7;
function alignMoves(txs, kind) {
  const moves = txs.filter((t) => n(t.amount) !== 0);
  const moveLike = (t) => isTransfer(t, kind.get(t.account_id));
  const ins = new Map();
  for (const t of moves) if (t.amount < 0) { const c = Math.round(-t.amount * 100); if (!ins.has(c)) ins.set(c, []); ins.get(c).push(t); }
  const pairs = [];
  for (const t of moves) {
    if (t.amount <= 0) continue;
    for (const o of ins.get(Math.round(t.amount * 100)) || []) {
      const gap = daysApart(o.date, t.date);
      if (o.account_id !== t.account_id && gap <= MOVE_DAYS) pairs.push([gap, t, o, (moveLike(t) ? 0 : 1) + (moveLike(o) ? 0 : 1)]);
    }
  }
  pairs.sort((a, b) => a[3] - b[3] || a[0] - b[0]);
  const used = new Set(), moved = new Map();
  for (const [gap, t, o] of pairs) {
    if (used.has(t) || used.has(o)) continue;
    used.add(t); used.add(o);
    if (gap) { const late = t.date > o.date ? t.date : o.date; moved.set(t, late); moved.set(o, late); }
  }
  return moved.size ? txs.map((t) => (moved.has(t) ? { ...t, date: moved.get(t) } : t)) : txs;
}

// The money that moved on bank and card accounts around a day, to show what made a day's figure:
// posted rows dated from `span` days before to `span` days after, biggest first, at most `limit`.
// -> [{ t, account, kind }]
export function movesNear(transactions = [], accounts = [], day, { span = 3, limit = 10 } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return [];
  const acct = new Map(accounts.map((a) => [a.account_id, a]));
  const lo = dayAfter(day, -span), hi = dayAfter(day, span);
  return transactions
    .filter((t) => !t.pending && n(t.amount) != null && t.date >= lo && t.date <= hi && ['cash', 'credit'].includes(acct.get(t.account_id) && kindOf(acct.get(t.account_id))))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.date.localeCompare(b.date))
    .slice(0, limit)
    .map((t) => ({ t, account: acct.get(t.account_id), kind: kindOf(acct.get(t.account_id)) }));
}

// rebuildHistory({ accounts, transactions, parked, lots, prices, until, today, anchor }) -> day rows
// like snapshotOf()'s, each with rebuilt: true, from the oldest transaction (two years at most) to
// the day before `until` (the first day the app kept, or today).
//   Bank accounts and cards: today's balance with each later transaction undone (pending ones are
//     not in the balance yet, so they are skipped; posted ones dated after today are undone too).
//     The two rows of a move between accounts here count on the same day (alignMoves).
//   Metals: lots [{ metal, oz, date }] held on the day (one with no date counts throughout), at
//     prices { metal: { 'YYYY-MM-DD': price } } (past days, purchase days and today).
//   Investments (with the cash funds in them), loans and other assets start from `anchor`, the
//     first kept day (a snapshotOf() row with its date), or from today's figures without one.
//     Investments: less the money moved in from a bank account after each day, an estimate (market
//     moves and payroll contributions are unknown). A move whose other leg is on another bank or
//     card account here (a broker's cash account, say) is a move between cash accounts and is left
//     out. Loans: plus each loan payment made from a bank account after the day, so a payment does
//     not make the past read richer; interest accrued is not known, so this too is an estimate.
//     Other assets: flat.
export function rebuildHistory({ accounts = [], transactions = [], parked = null, lots = [], prices = {}, until, today = localDay(), maxDays = 730, anchor = null } = {}) {
  const w = netWorth(accounts, 0, parked);
  const kind = new Map();
  for (const a of accounts) if (isUsd(a) && accountValue(a) != null) kind.set(a.account_id, kindOf(a));
  const floor = dayAfter(today, -maxDays);
  const txs = alignMoves(transactions
    .filter((t) => !t.pending && isUsd(t) && n(t.amount) != null && /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') && ['cash', 'credit'].includes(kind.get(t.account_id))), kind)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!txs.length) return [];
  const start = txs.at(-1).date < floor ? floor : txs.at(-1).date;
  const last = until && until <= today ? dayAfter(until, -1) : dayAfter(today, -1);
  if (start > last) return [];

  // A bank-side investment move with an opposite leg of the same amount within 3 days on another
  // bank or card account here: the money stayed in cash, so it is not counted as moved.
  const legs = new Map();
  for (const t of txs) { const c = Math.round(t.amount * 100); if (!legs.has(c)) legs.set(c, []); legs.get(c).push(t); }
  const paired = new Set();
  for (const t of txs) {
    if (kind.get(t.account_id) !== 'cash' || !toInvestments(t) || paired.has(t)) continue;
    const other = (legs.get(-Math.round(t.amount * 100)) || []).find((o) => o !== t && !paired.has(o) && o.account_id !== t.account_id && daysApart(o.date, t.date) <= 3);
    if (other) { paired.add(t); paired.add(other); }
  }

  const bankNow = w.cash - w.parked;
  // Where investments, loans and other start from, and from which day back moves are counted.
  // With an anchor its parked cash is its cash less the bank cash worked back to its day (bank
  // balances are exact from today), kept within 0 and its cash: then the day before it matches it
  // when nothing happened. Without one, today's figures and today's parked share.
  let poolStart = w.investments + w.parked, parkedStart = w.parked, other = w.other, loans = w.loans, from = null;
  if (anchor && /^\d{4}-\d{2}-\d{2}$/.test(anchor.date || '')) {
    from = anchor.date;
    const bankThen = bankNow + txs.reduce((a, t) => a + (kind.get(t.account_id) === 'cash' && t.date > from ? t.amount : 0), 0);
    const cashThen = n(anchor.cash) ?? bankThen;
    parkedStart = Math.min(Math.max(cashThen - bankThen, 0), Math.max(cashThen, 0));
    poolStart = (n(anchor.investments) ?? w.investments) + parkedStart;
    other = n(anchor.other) ?? w.other;
    loans = n(anchor.loans) ?? w.loans;
  }
  const parkedShare = poolStart > 0 ? parkedStart / poolStart : 0;
  // only raise a loan that is here: a payment to a loan not linked has nothing to raise
  const hasLoan = accounts.some((a) => kind.get(a.account_id) === 'loans') || loans > 0;
  const lines = Object.fromEntries(Object.entries(prices).map(([m, p]) => [m, priceLine(p)]));
  const held = lots.filter((l) => l.oz > 0 && lines[l.metal]);
  const r = (x) => Math.round(x * 100) / 100;
  let bank = 0, card = 0, moved = 0, repaid = 0, i = 0;
  const out = [];
  for (let day = dayAfter(today, -1); day >= start; day = dayAfter(day, -1)) {
    // undo everything dated after this day (anything after the anchor is in its figures already)
    for (; i < txs.length && txs[i].date > day; i++) {
      const t = txs[i];
      if (kind.get(t.account_id) !== 'cash') { card += t.amount; continue; }
      bank += t.amount;
      if (from && t.date > from) continue;
      if (toInvestments(t) && !paired.has(t)) moved += t.amount;
      if (hasLoan && loanPaid(t)) repaid += t.amount;
    }
    if (day > last) continue;
    const pool = Math.max(0, poolStart - moved);
    const gold = held.reduce((a, l) => a + (!l.date || l.date <= day ? l.oz * (lines[l.metal](day) || 0) : 0), 0);
    const cash = bankNow + bank + pool * parkedShare, investments = pool * (1 - parkedShare), credit = w.credit - card, loan = loans + repaid;
    const assets = cash + investments + gold + other, debts = credit + loan;
    out.push({ date: day, cash: r(cash), investments: r(investments), gold: r(gold), other: r(other), credit: r(credit), loans: r(loan), assets: r(assets), debts: r(debts), net: r(assets - debts), rebuilt: true });
  }
  return out.reverse();
}

// ---------------------------------------------------------------- spending

// Not spending: money moved between your own accounts, a card being paid off (the purchases on the
// card are the spending), and money borrowed. Income is counted apart. Money that leaves for good
// under a transfer category is spending: cash taken out (TRANSFER_OUT_WITHDRAWAL), money sent to
// other people through an app (TRANSFER_OUT_TRANSFER_OUT_FROM_APPS) or by wire (TRANSFER_OUT_WIRE).
// Account transfers, savings and investment moves stay "between your own accounts".
const NOT_SPENDING_PRIMARY = new Set(['TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_DISBURSEMENTS']);
const NOT_SPENDING_DETAILED = new Set(['LOAN_PAYMENTS_CREDIT_CARD_PAYMENT']);
const CHARGED_LOAN = /^LOAN_PAYMENTS_(BNPL|PERSONAL_LOAN_PAYMENT|CAR_PAYMENT|STUDENT_LOAN_PAYMENT|MORTGAGE_PAYMENT)$/;
const SPENT_TRANSFER = /^TRANSFER_OUT_.*(WITHDRAWAL|FROM_APPS|WIRE)/;
const INCOME = 'INCOME';
// A deposit Plaid files as a transfer in, whose description reads like pay.
const PAY_WORDS = /payroll|direct dep|dir dep|salary|paycheck|pay check/i;

export const primaryOf = (t) => t?.personal_finance_category?.primary || 'OTHER';
export const detailedOf = (t) => t?.personal_finance_category?.detailed || '';
// The categories shown are Plaid's, except for the ones pulled out into their own: groceries out of Food and drink, gyms out of Personal care. What counts as
// spending still goes by Plaid's own (primaryOf). Add a line here to pull out another.
const OWN_CATEGORY = { FOOD_AND_DRINK_GROCERIES: 'GROCERIES', PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS: 'FITNESS' };
export const categoryOf = (t) => OWN_CATEGORY[detailedOf(t)] || primaryOf(t);
export const isIncome = (t) => primaryOf(t) === INCOME
  || (detailedOf(t) === 'TRANSFER_IN_DEPOSIT' && PAY_WORDS.test(`${t?.name || ''} ${t?.original_description || ''} ${t?.merchant_name || ''}`));
// Income that is a paycheck: Plaid's salary category (INCOME_WAGES in its older list), or income whose
// description reads like pay. Interest, dividends, tax refunds, side work and the rest are not.
const PAYCHECK = new Set(['INCOME_SALARY', 'INCOME_WAGES']);
export const isPaycheck = (t) => isIncome(t) && (PAYCHECK.has(detailedOf(t)) || PAY_WORDS.test(`${t?.name || ''} ${t?.original_description || ''} ${t?.merchant_name || ''}`));
// kind (from kindOf) is the account's (see the card rule inside).
export const isTransfer = (t, kind = null) => {
  if (isIncome(t)) return false;
  if (t?.ownMove) return true;
  // On a card's own account a loan-payment row is the card being paid, whatever its sign (some
  // issuers send "AUTOMATIC PAYMENT - THANK YOU" as a positive OTHER_PAYMENT); only a named loan's
  // instalment charged TO the card (pay-later, personal, car, student, mortgage) is spending.
  if (kind === 'credit' && primaryOf(t) === 'LOAN_PAYMENTS' && !(CHARGED_LOAN.test(detailedOf(t)) && n(t?.amount) > 0)) return true;
  if (NOT_SPENDING_DETAILED.has(detailedOf(t))) return true;
  if (SPENT_TRANSFER.test(detailedOf(t))) return false;
  return NOT_SPENDING_PRIMARY.has(primaryOf(t));
};
// Money in with no spending category (Plaid gave none, or OTHER): not a refund of anything, so it
// is kept apart from spending (spending().otherIn).
export const isOtherIn = (t, kind = null) => n(t?.amount) < 0 && primaryOf(t) === 'OTHER' && !isTransfer(t, kind) && !isIncome(t);

// Money sent to yourself that Plaid files as if it went to somebody else (a wire, Zelle, a card paid
// under another loan category): the row out is marked ownMove when the same amount comes in, as a
// transfer or a card payment, on another bank or card account here within 3 days, or when it names
// an institution here that holds investments and is not the one paying. Only rows out that could be
// such a move are looked at, never a purchase or a named loan. Answers copies.
const OWN_DAYS = 3;
const couldBeOwn = (t, kind) => n(t.amount) > 0 && kind === 'cash' && !isTransfer(t, kind)
  && (primaryOf(t) === 'TRANSFER_OUT' && !detailedOf(t).includes('WITHDRAWAL') || primaryOf(t) === 'OTHER' || detailedOf(t) === 'LOAN_PAYMENTS_OTHER_PAYMENT');
const PLAIN_BANK = new Set(['america', 'american', 'national', 'first', 'united', 'credit', 'union', 'financial', 'federal', 'savings', 'capital', 'trust', 'online', 'personal', 'investments', 'investment', 'retirement', 'services', 'invest', 'direct', 'group', 'company']);
export function markOwnMoves(transactions = [], accounts = []) {
  const acct = new Map(accounts.map((a) => [a.account_id, a])), kind = (t) => { const a = acct.get(t.account_id); return a ? kindOf(a) : null; };
  const holders = new Map(); // a word of the institution's name -> its itemId
  for (const a of accounts) if (kindOf(a) === 'investments') for (const w of String(a.institutionName || '').toLowerCase().split(/[^a-z]+/)) if (w.length >= 5 && !PLAIN_BANK.has(w)) holders.set(w, a.itemId);
  const ins = new Map(), cents = (t) => Math.round(Math.abs(t.amount) * 100);
  for (const t of transactions) if (n(t.amount) < 0 && ['cash', 'credit'].includes(kind(t)) && isTransfer(t, kind(t))) { const c = cents(t); if (!ins.has(c)) ins.set(c, []); ins.get(c).push(t); }
  // a row in that already answers a row out Plaid does file as a transfer is taken
  const taken = new Set(), match = (t) => (ins.get(cents(t)) || []).filter((o) => !taken.has(o) && o.account_id !== t.account_id && (o.iso_currency_code || 'USD') === (t.iso_currency_code || 'USD') && daysApart(o.date, t.date) <= OWN_DAYS)
    .sort((a, b) => daysApart(a.date, t.date) - daysApart(b.date, t.date))[0];
  const out = new Set();
  for (const t of transactions) if (n(t.amount) > 0 && kind(t) === 'cash' && isTransfer(t, 'cash')) { const o = match(t); if (o) { taken.add(o); out.add(o); } }
  for (const t of transactions) {
    if (!couldBeOwn(t, kind(t))) continue;
    const o = match(t);
    if (o) { taken.add(o); out.add(o); out.add(t); continue; }
    const words = `${t.merchant_name || ''} ${t.name || ''} ${t.original_description || ''}`.toLowerCase().split(/[^a-z]+/);
    if (words.some((w) => holders.has(w) && holders.get(w) !== acct.get(t.account_id).itemId)) out.add(t);
  }
  return out.size ? transactions.map((t) => (out.has(t) ? { ...t, ownMove: true } : t)) : transactions;
}

// Words Plaid writes in capitals that stay so: BANK_FEES_ATM_FEES -> ATM fees, not Atm fees.
const ACRONYMS = new Set(['atm', 'tv', 'bnpl', 'ach', 'ira', 'hsa', 'cd', 'irs', 'dmv']);
// FOOD_AND_DRINK -> Food and drink; LOAN_PAYMENTS_CAR_PAYMENT under LOAN_PAYMENTS -> Car payment
export function categoryName(code, primary = '') {
  if (!code) return 'Uncategorized';
  let s = String(code);
  if (primary && s.startsWith(primary + '_')) s = s.slice(primary.length + 1);
  s = s.toLowerCase().replace(/_/g, ' ').split(' ').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// A row's category in full: "Food and drink: fast food", "Bank fees: ATM fees" (an acronym stays as
// it is), or the category alone when there is no more to say ("Groceries").
export function categoryLine(t) {
  const code = categoryOf(t), name = categoryName(code);
  const det = code === primaryOf(t) && detailedOf(t) ? categoryName(detailedOf(t), code) : '';
  if (!det || det.toLowerCase() === name.toLowerCase()) return name;
  return `${name}: ${/^[A-Z]{2,}\b/.test(det) ? det : det.charAt(0).toLowerCase() + det.slice(1)}`;
}

// An account's kind as people write it: Plaid's subtype (ira, roth, 401k, hsa, cd, sep ira) -> IRA,
// Roth IRA, 401(k), HSA, CD, SEP IRA. One not listed reads as a sentence: "crypto exchange" ->
// Crypto exchange. Wherever an account's subtype is shown.
const SUBTYPES = {
  // banks
  checking: 'Checking', savings: 'Savings', hsa: 'HSA', cd: 'CD', 'money market': 'Money market', 'cash management': 'Cash management',
  paypal: 'PayPal', prepaid: 'Prepaid', ebt: 'EBT',
  // cards and loans
  'credit card': 'Credit card', mortgage: 'Mortgage', student: 'Student loan', auto: 'Auto loan', 'home equity': 'Home equity',
  'line of credit': 'Line of credit', business: 'Business loan', commercial: 'Commercial loan', construction: 'Construction loan',
  consumer: 'Consumer loan', loan: 'Loan', overdraft: 'Overdraft',
  // investments and retirement
  brokerage: 'Brokerage', 'non-taxable brokerage account': 'Non-taxable brokerage', ira: 'IRA', roth: 'Roth IRA', 'roth 401k': 'Roth 401(k)',
  '401a': '401(a)', '401k': '401(k)', '403b': '403(b)', '457b': '457(b)', '529': '529', 'sep ira': 'SEP IRA', 'simple ira': 'SIMPLE IRA',
  sarsep: 'SARSEP', keogh: 'Keogh', 'thrift savings plan': 'Thrift Savings Plan', tsp: 'TSP', 'profit sharing plan': 'Profit sharing plan',
  pension: 'Pension', retirement: 'Retirement', 'education savings account': 'Education savings account', 'health reimbursement arrangement': 'Health reimbursement arrangement',
  'mutual fund': 'Mutual fund', 'stock plan': 'Stock plan', trust: 'Trust', ugma: 'UGMA', utma: 'UTMA', 'crypto exchange': 'Crypto exchange',
  'fixed annuity': 'Fixed annuity', 'variable annuity': 'Variable annuity', 'other annuity': 'Other annuity', 'other insurance': 'Other insurance',
  isa: 'ISA', 'cash isa': 'Cash ISA', sipp: 'SIPP', gic: 'GIC', tfsa: 'TFSA', rrsp: 'RRSP', rrif: 'RRIF', resp: 'RESP', rdsp: 'RDSP',
  lif: 'LIF', lira: 'LIRA', lrif: 'LRIF', lrsp: 'LRSP', prif: 'PRIF', rlif: 'RLIF', qshr: 'QSHR',
  // the type, when there is no subtype
  depository: 'Bank account', investment: 'Investment', credit: 'Credit', other: 'Other',
};
export function subtypeName(subtype) {
  const k = String(subtype || '').trim().toLowerCase();
  if (!k) return '';
  return SUBTYPES[k] || categoryName(k);
}

// Who or what a transaction was with, for a person: the merchant, else the description.
export const payee = (t) => t?.merchant_name || t?.name || t?.original_description || 'Unknown';

// An account as it is shown: its name and the last digits of its number, unless the bank already
// put them in the name (some send a name like "Example Credit Card **1234").
export const hasMaskInName = (a) => !!(a?.mask && String(a?.name || '').includes(a.mask));
export const accountLabel = (a) => { const name = a?.name || 'Account'; return a?.mask && !hasMaskInName(a) ? `${name} ••${a.mask}` : name; };

// The cardholder on a row, on an account with more than one card (an authorized user's card, say),
// when the bank sends it (Plaid's account_owner; most leave it empty): a name, or ''.
export const cardholderOf = (t) => String(t?.account_owner || '').replace(/\s+/g, ' ').trim();
// The names on the rows given (of one account when accountId is given), sorted.
export function cardholders(transactions = [], accountId = null) {
  return [...new Set(transactions.filter((t) => !accountId || t.account_id === accountId).map(cardholderOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
// Some banks send a card number there rather than a name, on every row, even with one cardholder.
// A number reads as "Card ending 1234".
export const holderLabel = (v) => { const digits = String(v || '').replace(/\D/g, ''); return /^[\sXx*•#.\d-]+$/.test(v || '') && digits.length >= 2 ? `Card ending ${digits.slice(-4)}` : v; };
// The accounts whose rows really tell cardholders apart: two values or more, or one value with
// some rows that have none (a bank that names only the authorized user's card). An account whose
// every row carries the same value has one cardholder, and nothing to split.
export function splitAccounts(transactions = []) {
  const seen = new Map(); // account_id -> { values, blank }
  for (const t of transactions) {
    const v = cardholderOf(t), e = seen.get(t.account_id) || { values: new Set(), blank: false };
    if (v) e.values.add(v); else e.blank = true;
    seen.set(t.account_id, e);
  }
  return new Set([...seen].filter(([, e]) => e.values.size >= 2 || (e.values.size === 1 && e.blank)).map(([id]) => id));
}
// The cardholder that counts on a row: its value on an account in `split`, else ''.
export const holderOf = (t, split) => (split.has(t?.account_id) ? cardholderOf(t) : '');

// Money in is positive here, as on a statement: the reverse of Plaid's sign.
export const signedAmount = (t) => (n(t?.amount) == null ? null : -t.amount);

// The months that have transactions, newest first: ['2026-12', '2026-11', ...]
export function monthsOf(transactions = []) {
  return [...new Set(transactions.map((t) => String(t.date || '').slice(0, 7)).filter(Boolean))].sort().reverse();
}

// spending(transactions, accounts, month) -> { month, spent, income, refunds, otherIn, count,
//   categories: [{ code, name, amount, count, share }], biggest first }
// spent is net of refunds; refunds is the money back in a spending category (a positive figure);
// otherIn is money in with no spending category, in neither. share is of the categories with a
// positive amount (they add up to 1); a category of refunds only has share 0.
// Only cash and card accounts count: a loan's own ledger would count a payment twice.
export function spending(transactions = [], accounts = [], month = null) {
  const kinds = new Map(accounts.map((a) => [a.account_id, kindOf(a)]));
  const mine = transactions.filter((t) => (!month || String(t.date).startsWith(month)) && isUsd(t) && ['cash', 'credit'].includes(kinds.get(t.account_id)));
  let spent = 0, income = 0, refunds = 0, otherIn = 0, count = 0;
  const cats = new Map();
  for (const t of mine) {
    const amt = n(t.amount);
    if (amt == null || isTransfer(t, kinds.get(t.account_id))) continue;
    if (isIncome(t)) { income -= amt; continue; }
    if (isOtherIn(t, kinds.get(t.account_id))) { otherIn -= amt; continue; }
    // what is left is spending; a refund in a spending category comes off it
    spent += amt;
    if (amt < 0) refunds -= amt;
    count += 1;
    const code = categoryOf(t);
    const c = cats.get(code) || { code, name: categoryName(code), amount: 0, count: 0 };
    c.amount += amt;
    c.count += 1;
    cats.set(code, c);
  }
  const categories = [...cats.values()].filter((c) => Math.abs(c.amount) >= 0.005).sort((a, b) => b.amount - a.amount);
  const positive = categories.reduce((a, c) => a + (c.amount > 0 ? c.amount : 0), 0);
  for (const c of categories) c.share = c.amount > 0 && positive > 0 ? c.amount / positive : 0;
  return { month, spent, income, refunds, otherIn, count, categories };
}

// ---------------------------------------------------------------- investments

// The fresher of the broker's price and the last close, by their dates (INV-007).
function priceOf(h, sec) {
  const inst = n(h.institution_price), close = n(sec?.close_price);
  const instAt = h.institution_price_datetime || h.institution_price_as_of || '';
  const closeAt = sec?.update_datetime || sec?.close_price_as_of || '';
  if (close != null && closeAt && instAt && String(closeAt).slice(0, 10) > String(instAt).slice(0, 10)) return { price: close, at: closeAt, from: 'close' };
  if (inst != null) return { price: inst, at: instAt || null, from: 'institution' };
  if (close != null) return { price: close, at: closeAt || null, from: 'close' };
  return { price: null, at: null, from: null };
}

// What a holding is worth. A fresher close moves the institution's value by the change in price
// (value x close / its price), which holds for a bond quoted per 100 or a rounded quantity too;
// close x quantity only when the institution gave no value.
function valueOf(h, p) {
  const qty = n(h.quantity), inst = n(h.institution_price), instValue = n(h.institution_value);
  if (p.from === 'institution' && instValue != null) return instValue;
  if (p.from === 'close' && instValue != null && inst > 0) return instValue * p.price / inst;
  if (p.price != null && qty != null) return p.price * qty;
  return instValue;
}

// Some institutions send one holding several times over: the same account, security, quantity,
// price and value (a 401(k) provider has been seen sending its one fund four times). But two real lots
// can look the same too (one fund under two money sources, two equal SGOV buys). So the repeats in
// an account are counted once only when its balance is known and the holdings without them come
// closer to it than with them; otherwise every row is kept. repeats says how many times it came.
function uniqueHoldings(holdings, securities, accounts = []) {
  const balance = new Map(accounts.map((a) => [a.account_id, n(a?.balances?.current)]));
  const seen = new Map(), sums = new Map();
  for (const h of holdings) {
    const sec = securities[h.security_id] || {};
    // by what the security is called, not its id: such repeats may each carry their own id
    // (INV-008: ids are not stable). The balance test below keeps genuinely separate lots apart.
    const who = sec.name || sec.ticker_symbol ? `name:${sec.name || ''}|${sec.ticker_symbol || ''}` : `id:${h.security_id}`;
    const key = [h.account_id, who, sec.type || '', h.quantity, h.institution_price, h.institution_value, h.cost_basis].join('|');
    const v = valueOf(h, priceOf(h, sec)) || 0;
    const s = sums.get(h.account_id) || { all: 0, once: 0 };
    s.all += v;
    const had = seen.get(key);
    if (had) had.list.push(h); else { seen.set(key, { list: [h] }); s.once += v; }
    sums.set(h.account_id, s);
  }
  const collapse = (id) => {
    const b = balance.get(id), s = sums.get(id);
    return b != null && Math.abs(s.once - b) < Math.abs(s.all - b);
  };
  return [...seen.values()].flatMap(({ list }) => (collapse(list[0].account_id) ? [{ h: list[0], repeats: list.length }] : list.map((h) => ({ h, repeats: 1 }))));
}

// holdingRows(holdings, securities, accounts) -> [{ key, accountId, account, institutionName, name, ticker,
//   type, cash, quantity, price, priceAt, value, costBasis, gain, gainPct, currency, repeats }], biggest first
// A cash position has no gain.
export function holdingRows(holdings = [], securities = {}, accounts = []) {
  const acct = new Map(accounts.map((a) => [a.account_id, a]));
  return uniqueHoldings(holdings, securities, accounts).map(({ h, repeats }) => {
    const sec = securities[h.security_id] || {};
    const p = priceOf(h, sec);
    const qty = n(h.quantity);
    const value = valueOf(h, p);
    const cash = Boolean(sec.is_cash_equivalent) || sec.type === 'cash';
    const cost = n(h.cost_basis);
    const gain = !cash && value != null && cost != null && cost !== 0 ? value - cost : null;
    const a = acct.get(h.account_id);
    return {
      key: `${h.account_id}:${h.security_id}`,
      accountId: h.account_id,
      account: a ? a.name : 'Account',
      mask: a?.mask || '',
      institutionName: a?.institutionName || '',
      name: sec.name || sec.ticker_symbol || 'Unknown security',
      ticker: sec.ticker_symbol || '',
      type: sec.type === 'etf' ? 'ETF' : sec.type || '',
      cash,
      cashFund: isCashFund(sec.ticker_symbol),
      quantity: qty,
      price: p.price,
      priceAt: p.at,
      value,
      costBasis: cost,
      gain,
      gainPct: gain == null || !(cost > 0) ? null : gain / cost,
      currency: currencyOf(h),
      repeats,
    };
  }).sort((a, b) => (b.value || 0) - (a.value || 0));
}

// Retirement accounts by Plaid's subtype; with a subtype that does not tell (none, other, brokerage,
// a mutual fund, an annuity), by the account's name.
const GENERIC = new Set(['', 'other', 'brokerage', 'non-taxable brokerage account', 'mutual fund', 'fixed annuity', 'variable annuity', 'other annuity', 'annuity']);
const RETIREMENT = new Set(['401a', '401k', '403b', '457b', 'ira', 'keogh', 'pension', 'profit sharing plan', 'retirement', 'roth', 'roth 401k', 'sarsep', 'sep ira', 'simple ira', 'thrift savings plan', 'tsp', 'qshr', 'lif', 'lira', 'lrif', 'lrsp', 'prif', 'rlif', 'rrif', 'rrsp', 'sipp']);
export function isRetirement(account) {
  const sub = String(account?.subtype || '').toLowerCase();
  if (RETIREMENT.has(sub)) return true;
  if (!GENERIC.has(sub)) return false;
  return /\b(401|403|457)\s*\(?[abk]\)?|\bira\b|\broth\b|retirement|pension|thrift savings/i.test(`${account?.name || ''} ${account?.official_name || ''}`);
}

// The holdings of each investment account, with its totals. A holding in another currency is
// listed but left out of the totals (foreign counts them). A cash fund (SGOV) is cash, not an
// investment: listed, but left out of value, cost and gain; parked is what the account holds in
// them and parkedTickers which they are.
export function holdingsByAccount(rows = []) {
  const map = new Map();
  for (const r of rows) {
    const g = map.get(r.accountId) || { accountId: r.accountId, account: r.account, mask: r.mask, institutionName: r.institutionName, rows: [], value: 0, cost: 0, gain: 0, costed: 0, foreign: 0, parked: 0, parkedTickers: [] };
    g.rows.push(r);
    map.set(r.accountId, g);
    if ((r.currency || 'USD') !== 'USD') { g.foreign += 1; continue; }
    if (r.cashFund) {
      g.parked += r.value || 0;
      if (!g.parkedTickers.includes(r.ticker)) g.parkedTickers.push(r.ticker);
      continue;
    }
    g.value += r.value || 0;
    if (r.gain != null) { g.gain += r.gain; g.cost += r.costBasis; g.costed += 1; }
  }
  return [...map.values()].map((g) => ({ ...g, gain: g.costed ? g.gain : null, gainPct: g.costed && g.cost > 0 ? g.gain / g.cost : null })).sort((a, b) => b.value - a.value);
}

// ---------------------------------------------------------------- debts

// A card's APR of one type: Plaid gives a list, and it may be empty (LIAB-003).
export function aprOf(card, type = 'purchase_apr') {
  const list = Array.isArray(card?.aprs) ? card.aprs : [];
  return n(list.find((a) => a.apr_type === type)?.apr_percentage);
}

// liabilityRows(liabilities, accounts) -> { cards: [...], loans: [...] }. Every field may be null.
export function liabilityRows(liabilities = {}, accounts = []) {
  const acct = new Map(accounts.map((a) => [a.account_id, a]));
  const base = (l) => {
    const a = acct.get(l.account_id) || {};
    return { accountId: l.account_id, name: a.name || 'Account', mask: a.mask || '', institutionName: a.institutionName || '', subtype: a.subtype || '', balance: accountValue(a), currency: currencyOf(a?.balances) };
  };
  const cards = (liabilities.credit || []).map((c) => {
    const a = acct.get(c.account_id) || {};
    const limit = n(a.balances?.limit);
    const b = base(c);
    return {
      ...b,
      limit,
      used: limit > 0 && b.balance != null ? Math.max(0, b.balance) / limit : null, // a card in credit has used none
      apr: aprOf(c, 'purchase_apr') ?? n(c.aprs?.[0]?.apr_percentage),
      minimum: n(c.minimum_payment_amount),
      due: c.next_payment_due_date || null,
      overdue: c.is_overdue === true,
      statement: n(c.last_statement_balance),
      statementDate: c.last_statement_issue_date || null,
      lastPayment: n(c.last_payment_amount),
      lastPaymentDate: c.last_payment_date || null,
    };
  });
  const student = (liabilities.student || []).map((l) => ({
    ...base(l),
    kind: 'Student loan',
    rate: n(l.interest_rate_percentage),
    minimum: n(l.minimum_payment_amount),
    due: l.next_payment_due_date || null,
    overdue: l.is_overdue === true,
    payoff: l.expected_payoff_date || null,
    original: n(l.origination_principal_amount),
    lender: l.loan_name || '',
  }));
  const mortgage = (liabilities.mortgage || []).map((l) => ({
    ...base(l),
    kind: 'Mortgage',
    rate: n(l.interest_rate?.percentage),
    rateType: l.interest_rate?.type || '',
    minimum: n(l.next_monthly_payment),
    due: l.next_payment_due_date || null,
    overdue: (n(l.past_due_amount) || 0) > 0,
    payoff: l.maturity_date || null,
    original: n(l.origination_principal_amount),
    lender: l.loan_type_description || '',
  }));
  // loan accounts Plaid has no details for still count, with their balance only
  const detailed = new Set([...student, ...mortgage].map((l) => l.accountId));
  const bare = accounts.filter((a) => kindOf(a) === 'loans' && !detailed.has(a.account_id)).map((a) => ({
    accountId: a.account_id, name: a.name, mask: a.mask || '', institutionName: a.institutionName || '', subtype: a.subtype || '', balance: accountValue(a), currency: currencyOf(a.balances),
    kind: subtypeName(a.subtype || 'loan'), rate: null, minimum: null, due: null, overdue: false, payoff: null, original: null, lender: '',
  }));
  // cards Plaid has no details for, likewise
  const carded = new Set(cards.map((c) => c.accountId));
  const bareCards = accounts.filter((a) => kindOf(a) === 'credit' && !carded.has(a.account_id)).map((a) => ({
    accountId: a.account_id, name: a.name, mask: a.mask || '', institutionName: a.institutionName || '', subtype: a.subtype || '', balance: accountValue(a), currency: currencyOf(a.balances),
    limit: n(a.balances?.limit), used: null, apr: null, minimum: null, due: null, overdue: false, statement: null, statementDate: null, lastPayment: null, lastPaymentDate: null,
  }));
  return { cards: [...cards, ...bareCards].sort((a, b) => (b.balance || 0) - (a.balance || 0)), loans: [...student, ...mortgage, ...bare].sort((a, b) => (b.balance || 0) - (a.balance || 0)) };
}

// ---------------------------------------------------------------- export

// A spreadsheet cell: quoted when it needs to be; a text that a spreadsheet would run as a formula
// gets a leading apostrophe.
function cell(v) {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns, rows) {
  const head = columns.map(([label]) => cell(label)).join(',');
  const body = rows.map((r) => columns.map(([, get]) => cell(get(r))).join(','));
  return [head, ...body].join('\r\n') + '\r\n';
}

export const EXPORTS = ['transactions', 'holdings', 'accounts', 'liabilities', 'networth'];

// exportTable(what, data) -> { columns: [[label, getter]], rows } for one of EXPORTS, where data is
// what GET /api/finance answers.
export function exportTable(what, data) {
  const accounts = data.accounts || [];
  const acct = new Map(accounts.map((a) => [a.account_id, a]));
  const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
  if (what === 'transactions') {
    const rows = [...(data.transactions || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return {
      rows,
      columns: [
        ['date', (t) => t.date], ['authorized_date', (t) => t.authorized_date], ['institution', (t) => acct.get(t.account_id)?.institutionName],
        ['account', (t) => acct.get(t.account_id)?.name], ['account_mask', (t) => acct.get(t.account_id)?.mask], ['cardholder', cardholderOf], ['payee', payee], ['description', (t) => t.original_description || t.name],
        ['amount_in_plus_out_minus', (t) => signedAmount(t)], ['currency', currencyOf], ['category', categoryOf], ['category_detail', detailedOf],
        ['pending', (t) => (t.pending ? 'yes' : 'no')], ['transaction_id', (t) => t.transaction_id],
      ],
    };
  }
  if (what === 'holdings') {
    const rows = holdingRows(data.holdings, data.securities, accounts);
    return {
      rows,
      columns: [
        ['institution', (h) => h.institutionName], ['account', (h) => h.account], ['account_mask', (h) => h.mask], ['security', (h) => h.name], ['ticker', (h) => h.ticker], ['type', (h) => h.type], ['counted_as', (h) => (h.cashFund ? 'cash' : 'investment')],
        ['quantity', (h) => h.quantity], ['price', (h) => h.price], ['price_as_of', (h) => h.priceAt], ['value', (h) => r2(h.value)], ['cost_basis', (h) => h.costBasis], ['gain', (h) => r2(h.gain)], ['currency', (h) => h.currency],
      ],
    };
  }
  if (what === 'accounts') {
    return {
      rows: accounts,
      columns: [
        ['institution', (a) => a.institutionName], ['account', (a) => a.name], ['official_name', (a) => a.official_name], ['mask', (a) => a.mask], ['type', (a) => a.type], ['subtype', (a) => a.subtype],
        ['kind', (a) => KINDS[kindOf(a)].name], ['current', (a) => a.balances?.current], ['available', (a) => a.balances?.available], ['limit', (a) => a.balances?.limit], ['currency', (a) => currencyOf(a.balances)],
      ],
    };
  }
  if (what === 'liabilities') {
    const { cards, loans } = liabilityRows(data.liabilities, accounts);
    const rows = [...cards.map((c) => ({ ...c, kind: 'Credit card', rate: c.apr })), ...loans];
    return {
      rows,
      columns: [
        ['institution', (l) => l.institutionName], ['account', (l) => l.name], ['mask', (l) => l.mask], ['kind', (l) => l.kind], ['balance', (l) => l.balance], ['limit', (l) => l.limit],
        ['rate_percent', (l) => l.rate], ['minimum_payment', (l) => l.minimum], ['next_due', (l) => l.due], ['overdue', (l) => (l.overdue ? 'yes' : 'no')], ['currency', (l) => l.currency],
      ],
    };
  }
  if (what === 'networth') {
    const rows = [...(data.networth || [])].sort((a, b) => a.date.localeCompare(b.date));
    return {
      rows,
      columns: [['date', (s) => s.date], ['net_worth', (s) => s.net], ['assets', (s) => s.assets], ['debts', (s) => s.debts], ['cash', (s) => s.cash], ['investments', (s) => s.investments], ['gold', (s) => s.gold], ['other', (s) => s.other], ['credit_cards', (s) => s.credit], ['loans', (s) => s.loans]],
    };
  }
  throw new Error(`nothing to export called ${what}`);
}

// ---------------------------------------------------------------- the store

const listeners = new Set();

// A list in a saved order of ids. What the order does not name (a bank added since) keeps its place
// among the others like it, after everything named.
export function byOrder(list, ids, idOf) {
  const at = new Map(ids.map((id, i) => [id, i]));
  const rank = (x) => at.get(idOf(x)) ?? ids.length;
  return [...list].sort((a, b) => rank(a) - rank(b));
}
// What GET /api/finance answers, with the institutions and, inside each, its accounts as you
// arranged them (dragged on Accounts).
export function arranged(data, order) {
  if (!data?.items) return data;
  const items = byOrder(data.items, order.items, (it) => it.itemId);
  const accounts = byOrder(byOrder(data.accounts || [], order.accounts, (a) => a.account_id), items.map((it) => it.itemId), (a) => a.itemId);
  return { ...data, items, accounts, transactions: markOwnMoves(data.transactions, accounts) };
}

export const finance = {
  data: null, // GET /api/finance
  loaded: false,
  busy: false, // a refresh is running
  error: null,
  budget: { payer: null, card: null, day: null, extra: null }, // the budget on Spending (shared/budget.js), kept there too
  order: { items: [], accounts: [] }, // your own order, kept in the server's settings

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  _emit() { for (const fn of listeners) { try { fn(this); } catch (err) { console.error(err); } } },

  // What the server has, then (when it is due) a refresh from Plaid in the background.
  async load() {
    try {
      const [data, settings] = await Promise.all([call('GET', '/api/finance'), call('GET', '/api/settings').catch(() => null)]);
      if (settings?.order) this.order = settings.order;
      if (settings?.budget) this.budget = settings.budget;
      this.data = arranged(data, this.order);
      this.error = null;
    } catch (err) {
      this.error = err.status === 404 ? null : `Could not read the accounts: ${err.message}`;
    }
    this.loaded = true;
    this._emit();
    if (this.data?.configured && this.data.items?.length) this.refresh(false);
    return this;
  },

  // force: read Plaid again even if the last read was recent.
  async refresh(force = false) {
    if (this.busy) return this.data;
    this.busy = true;
    this._emit();
    try {
      // have: the figures this page holds. When they are still the newest, they are not sent again.
      const got = await call('POST', '/api/finance/refresh', { force, have: this.data?.stamp }, { wait: 15 * 60_000 }); // a bank's first read can take minutes
      if (!got.same) this.data = arranged(got, this.order);
      this.error = null;
    } catch (err) {
      this.error = `Could not update from Plaid: ${err.message}`;
    } finally {
      this.busy = false;
      this._emit();
    }
    return this.data;
  },

  async disconnect(itemId) {
    this.data = arranged(await call('DELETE', `/api/plaid/items/${encodeURIComponent(itemId)}`), this.order);
    this._emit();
    return this.data;
  },

  // Puts an institution, or an account among those of its own institution, at place `to` (from 0).
  // Drawn at once, then saved; saves run one after another, so quick moves end on the last one.
  async place(what, id, to) {
    const { items, accounts } = this.data;
    const mine = accounts.find((a) => a.account_id === id)?.itemId;
    const near = what === 'item' ? items.map((it) => it.itemId) : accounts.filter((a) => a.itemId === mine).map((a) => a.account_id);
    const from = near.indexOf(id);
    if (from === -1 || to === from || to < 0 || to >= near.length) return;
    near.splice(to, 0, ...near.splice(from, 1));
    this.order = what === 'item' ? { ...this.order, items: near }
      : { ...this.order, accounts: accounts.map((a) => (a.itemId === mine ? near.shift() : a.account_id)) };
    this.data = arranged(this.data, this.order);
    this._emit();
    const save = () => call('PUT', '/api/settings', { order: this.order });
    this._saving = (this._saving || Promise.resolve()).then(save, save);
    await this._saving;
  },

  async saveBudget(budget) {
    this.budget = (await call('PUT', '/api/settings', { budget })).budget;
    if (this.data) this.data = { ...this.data }; // a new object: the page draws again only for new data
    this._emit();
  },

  // Past prices of a metal for the rebuilt days: { metal: { 'YYYY-MM-DD': price } }. Asked for once
  // a session per metal and span; until they come the line uses the purchase days' prices.
  past: {},
  _pastAsked: new Set(),
  async loadPast(metal, from, to) {
    const key = `${metal}:${from}:${to}`;
    if (this._pastAsked.has(key)) return;
    this._pastAsked.add(key);
    try {
      const got = await call('GET', `/api/spot/past?metal=${encodeURIComponent(metal)}&from=${from}&to=${to}`, undefined, { wait: 180_000 });
      this.past[metal] = { ...this.past[metal], ...got.prices };
      this._emit();
    } catch { /* the line keeps the purchase days' prices */ }
  },

  exportUrl(what, format = 'csv') { return `/api/finance/export?what=${encodeURIComponent(what)}&format=${format}`; },
};
