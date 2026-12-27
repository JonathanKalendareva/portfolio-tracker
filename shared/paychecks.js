// Your paychecks, found among the transactions: which deposits make one paycheck (a direct
// deposit may be split over several accounts), how much of them is put away, and whether they
// have changed since the pre-tax income was typed in.
//
// Plaid lists transactions of bank, card and loan accounts only, so a part of the paycheck that goes
// straight to an investment account is not seen. You say how the paycheck is split (`split`,
// percents that add up to 100); the whole of it is worked out from the parts that are seen.
import { currencyOf, kindOf, primaryOf, detailedOf, isPaycheck } from './finance.js';

const DAY = 86400_000;
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

// The words that say who pays, without the ones any pay deposit has: two rows are of one employer
// when they share one (the payee's own name, INDN:, is no such word), or when either says nothing about it ("DIRECT DEPOSIT").
const PLAIN = new Set(['payroll', 'direct', 'dep', 'dir', 'deposit', 'deposits', 'salary', 'wages', 'paycheck', 'pay', 'check', 'net', 'des', 'indn', 'web', 'ppd', 'ach', 'credit', 'transfer', 'electronic', 'from', 'the', 'and', 'inc', 'llc', 'corp', 'company', 'ref', 'trace', 'reg', 'sal', 'part', 'split', 'checking', 'savings', 'account', 'employer']);
const wordsOf = (t) => new Set(`${t.merchant_name || ''} ${t.name || ''} ${t.original_description || ''}`.toLowerCase().replace(/\bindn:.*?(?=\bco id\b|$)/g, ' ').split(/[^a-z]+/).filter((w) => w.length >= 3 && !PLAIN.has(w)));
const shares = (a, b) => [...a].some((w) => b.has(w));

// paychecksOf(transactions, accounts) -> [{ date, seen, parts: [{ accountId, amount }], words }]
// oldest first. seen is what arrived in the accounts Plaid lists.
export function paychecksOf(transactions = [], accounts = []) {
  const kinds = new Map(accounts.map((a) => [a.account_id, kindOf(a)]));
  const usd = transactions.filter((t) => Number.isFinite(t.amount) && t.date && (currencyOf(t) || 'USD') === 'USD' && ['cash', 'investments'].includes(kinds.get(t.account_id)));
  const groups = [];
  const near = (t, words, named) => groups.findLast((g) => daysApart(g.date, t.date) <= 2 && (shares(g.words, words) || (!named && (!g.words.size || !words.size))));
  const add = (g, t, words) => {
    g.seen -= t.amount;
    g.parts.set(t.account_id, (g.parts.get(t.account_id) || 0) - t.amount);
    if (isPaycheck(t)) for (const w of words) g.words.add(w);
  };
  const byDate = (a, b) => a.date.localeCompare(b.date);
  for (const t of usd.filter(isPaycheck).sort(byDate)) {
    const words = wordsOf(t);
    let g = near(t, words, false);
    if (!g) { g = { date: t.date, seen: 0, parts: new Map(), words: new Set() }; groups.push(g); }
    add(g, t, words);
  }
  // another part of the same paycheck that Plaid filed as something else coming in (a deposit, a
  // transfer, other income), but not a move between your own accounts: same employer by name,
  // same days, in an account that has no part yet
  for (const t of usd.filter((x) => x.amount < 0 && !isPaycheck(x) && !x.ownMove && ['TRANSFER_IN', 'INCOME', 'OTHER'].includes(primaryOf(x)) && !/FROM_APPS|INTEREST|DIVIDEND|TAX_REFUND/.test(detailedOf(x))).sort(byDate)) {
    const words = wordsOf(t), g = near(t, words, true);
    if (g && !g.parts.has(t.account_id)) add(g, t, words);
  }
  return groups.map((g) => ({ date: g.date, seen: g.seen, words: g.words, parts: [...g.parts].map(([accountId, amount]) => ({ accountId, amount })).sort((a, b) => b.amount - a.amount) }));
}

// How many paychecks a year, from the days between them: weekly 52, every two weeks 26, twice a month
// 24, monthly 12. The spacing most of the last ones have counts, so a bonus in between does not.
// null with fewer than two, or no such spacing.
export function payPerYear(checks = []) {
  const days = checks.slice(-13).map((c) => c.date), gaps = days.slice(1).map((day, i) => daysApart(day, days[i]));
  const kinds = [[5, 9], [11, 19], [26, 35]].map(([lo, hi]) => gaps.filter((g) => g >= lo && g <= hi));
  const most = kinds.reduce((a, k) => (k.length > a.length ? k : a), []);
  if (!most.length) return null;
  if (most === kinds[0]) return 52;
  if (most === kinds[2]) return 12;
  return most.reduce((a, g) => a + g, 0) / most.length < 14.6 ? 26 : 24;
}

// The bank account that pays the credit cards: the one most money went to card payments from in the
// last 120 days, or null.
export function cardPayer(transactions = [], accounts = [], today) {
  const cash = new Set(accounts.filter((a) => kindOf(a) === 'cash').map((a) => a.account_id)), paid = new Map();
  for (const t of transactions) {
    const card = detailedOf(t) === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' || (t.ownMove && primaryOf(t) === 'LOAN_PAYMENTS');
    if (card && t.amount > 0 && cash.has(t.account_id) && daysApart(t.date, today) <= 120) paid.set(t.account_id, (paid.get(t.account_id) || 0) + t.amount);
  }
  return [...paid].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// The paycheck each employer pays now, and how often: [{ date, seen, parts, perYear }]. It is the
// newest that agrees within 3% with another of the last six, so a bonus or a part still missing is
// passed over; else the newest. One from the last two days waits. perYear null: not known.
export function payNow(checks = [], { perYear = null, today }) {
  const done = checks.filter((c) => c.seen > 0 && c.date <= today && daysApart(c.date, today) > 2);
  if (!done.length) return [];
  const streams = [];
  for (const c of done) {
    const s = streams.find((x) => shares(x.words, c.words) || !x.words.size || !c.words.size);
    if (s) { s.list.push(c); for (const w of c.words) s.words.add(w); } else streams.push({ words: new Set(c.words), list: [c] });
  }
  for (const s of streams) s.perYear = (streams.length === 1 && perYear) || payPerYear(s.list);
  // an employer that has missed a payday no longer pays; one deposit alone is no pace
  const newest = done.at(-1);
  let live = streams.filter((s) => s.perYear && daysApart(s.list.at(-1).date, newest.date) <= (365 / s.perYear) * 1.5);
  if (!live.length) live = streams.filter((s) => s.list.includes(newest));
  return live.map((s) => {
    const last = s.list.slice(-6), c = last.findLast((x) => last.some((o) => o !== x && steady([o, x]))) || last.at(-1);
    return { date: c.date, seen: c.seen, parts: c.parts, perYear: s.perYear };
  });
}

// An account a paycheck can go to. A 401(k) is not one: it is paid before tax, and has its own field.
export const takesPay = (a) => ['cash', 'investments', 'other'].includes(kindOf(a)) && !/^(401|403|457)/.test(a?.subtype || '');

// A first guess at the split, from the deposits: [{ accountId, percent, role }] adding up to 100.
// role is 'saved', or 'spending' for the account that pays the cards; null when that is not known.
export function guessSplit(pays = [], { transactions = [], accounts = [], today }) {
  const byId = new Map(accounts.map((a) => [a.account_id, a])), sums = new Map(), paced = pays.every((p) => p.perYear);
  for (const p of pays) for (const x of p.parts) if (x.amount > 0) sums.set(x.accountId, (sums.get(x.accountId) || 0) + x.amount * (paced ? p.perYear : 1));
  if (!sums.size) return [];
  const all = [...sums.values()].reduce((a, v) => a + v, 0), payer = cardPayer(transactions, accounts, today);
  const rows = [...sums].sort((a, b) => b[1] - a[1]).map(([accountId, v]) => {
    const exact = (v / all) * 100, whole = Math.round(exact);
    const role = kindOf(byId.get(accountId)) === 'investments' ? 'saved' : !sums.has(payer) ? null : accountId === payer ? 'spending' : 'saved';
    return { accountId, percent: whole && Math.abs(exact - whole) < 0.1 ? whole : Math.round(exact * 10) / 10, role };
  }).filter((r) => r.percent > 0);
  rows[0].percent = Math.round((rows[0].percent + 100 - rows.reduce((a, r) => a + r.percent, 0)) * 100) / 100; // what rounding left over
  return rows;
}

// Percents that make a whole paycheck, give or take rounding (33.3 three times).
export const addsUp = (split) => Math.abs(split.reduce((a, r) => a + r.percent, 0) - 100) < 0.11;

// The savings rates. No spending is looked at, only where the pay goes.
// rate: the saved percents of take-home pay. total: that a year and your own 401(k), over pre-tax
// income. The whole paycheck is what arrived in the accounts of the split, over their percents: a part
// Plaid does not list, or a deposit that was missed, changes nothing.
// -> { rate, total, share (how much of the pay was seen), seen, paycheck (one employer only),
//      takeHome, saved (both a year) }, each null when not known
export function savingsRates({ split = [], pays = [], income = null, preTax = null }) {
  if (!split.length || split.some((r) => !r.role)) return { rate: null, total: null, share: null, seen: null, paycheck: null, takeHome: null, saved: null };
  const all = split.reduce((a, r) => a + r.percent, 0), percent = new Map(split.map((r) => [r.accountId, r.percent / all]));
  const rate = split.reduce((a, r) => a + (r.role === 'saved' ? r.percent : 0), 0) / all;
  const got = new Set(pays.flatMap((p) => p.parts.map((x) => x.accountId)).filter((id) => percent.has(id)));
  const share = got.size ? [...got].reduce((a, id) => a + percent.get(id), 0) : 1;
  const seen = (p) => (got.size ? p.parts.reduce((a, x) => a + (got.has(x.accountId) ? x.amount : 0), 0) : p.seen);
  const takeHome = pays.length && pays.every((p) => p.perYear) ? pays.reduce((a, p) => a + seen(p) * p.perYear, 0) / share : null;
  const saved = takeHome == null ? null : takeHome * rate;
  return {
    rate, share, takeHome, saved, seen: pays.length === 1 ? seen(pays[0]) : null, paycheck: pays.length === 1 ? seen(pays[0]) / share : null,
    total: saved != null && income > 0 && preTax != null ? preTax + saved / income : null,
  };
}

// Have the paychecks changed since the income was typed in (`since`, a day)? The last two before it
// against the last two after it, each pair within 3% of itself, so one bonus or a missing part says
// nothing. When there was no steady pair before, the first two after stand in. A ratio (1.05 is 5%
// more) when they differ by more than 3%, else null. It is of take-home pay: a hint, not the raise.
const STEADY = 0.03;
const steady = (pair) => pair.length === 2 && Math.abs(pair[0].seen - pair[1].seen) <= STEADY * Math.min(pair[0].seen, pair[1].seen);
const mean = (pair) => (pair[0].seen + pair[1].seen) / 2;
export function payChange(checks = [], since, today) {
  if (!since) return null;
  const done = checks.filter((c) => c.seen > 0 && daysApart(c.date, today) > 2 && c.date < today);
  const before = done.filter((c) => c.date <= since).slice(-2);
  let after = done.filter((c) => c.date > since), base = before;
  if (!steady(base)) { base = after.slice(0, 2); after = after.slice(2); }
  const now = after.slice(-2);
  if (!steady(base) || !steady(now)) return null;
  const ratio = mean(now) / mean(base);
  return Math.abs(ratio - 1) > STEADY ? ratio : null;
}

// The pay the yearly figures are of. After you type in a new income (`was`: the income before
// it, and the day it changed), the paychecks are still the old ones: until new ones come, they are
// scaled by the new income over the old, so take-home keeps its share of it. The real ones take over
// once pay has moved at least half as far, the same way; or after three paydays at the old pay, when
// it was no change of pay after all.
// -> { pays (as payNow, scaled when estimated), estimated, since (what payChange compares from) }
export function payLevel(checks = [], { income = null, was = null, asOf = null, perYear = null, today }) {
  const pays = payNow(checks, { perYear, today }), real = { pays, estimated: false, since: asOf };
  if (!was || !(was.income > 0) || !(income > 0) || income === was.income || !pays.length) return real;
  const before = payNow(checks.filter((c) => c.date <= was.on), { perYear, today });
  if (!before.length) return real;
  const paced = [...pays, ...before].every((p) => p.perYear), level = (list) => list.reduce((a, p) => a + p.seen * (paced ? p.perYear : 1), 0);
  const want = income / was.income - 1, moved = (a, b) => (a / b - 1) / want >= 0.5;
  const after = checks.filter((c) => c.seen > 0 && c.date > was.on && daysApart(c.date, today) > 2 && c.date < today);
  if (moved(level(pays), level(before))) {
    // from the second paycheck at the new pay on, that pay is the one a later change is measured from
    const at = after.findIndex((c, i) => i && steady([after[i - 1], c]) && (before.length > 1 || moved(c.seen, before[0].seen)));
    return { pays, estimated: false, since: at > 0 ? after[at].date : null };
  }
  if (after.length >= 3 * before.length) return real;
  const by = 1 + want;
  return { pays: before.map((p) => ({ ...p, seen: p.seen * by, parts: p.parts.map((x) => ({ ...x, amount: x.amount * by })) })), estimated: true, since: null };
}
