// Subscriptions and bills kept by hand (not from Plaid). The maths both the server (for
// the export) and the page use: when each is next due, what it comes to a month, what is coming up.
// Each entry: { id, name, amount, cadence, next, kind, note }. `next` is any date it is charged on;
// the next one on or after today is worked out from it, so the list never goes stale.

import { call, localDay } from './common.js';

export const CADENCES = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Every 3 months', yearly: 'Yearly' };
export const KINDS = { subscription: 'Subscription', bill: 'Bill' };
const PER_MONTH = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };
const MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

const iso = localDay;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

// The k-th charge after `anchor`: by weeks, or by months on the anchor's day of the month (the 31st
// falls on the month's last day).
function step(anchor, cadence, k) {
  const a = parse(anchor);
  if (cadence === 'weekly') return iso(new Date(a.getFullYear(), a.getMonth(), a.getDate() + 7 * k));
  const months = a.getMonth() + MONTHS[cadence] * k;
  const last = new Date(a.getFullYear(), months + 1, 0).getDate();
  return iso(new Date(a.getFullYear(), months, Math.min(a.getDate(), last)));
}

// Every charge from `from` to `to`, both included, counted on from the anchor date.
export function chargesBetween(anchor, cadence, from, to) {
  const out = [];
  if (!anchor || !CADENCES[cadence]) return out;
  for (let k = 0; k < 5000; k++) {
    const d = step(anchor, cadence, k);
    if (d > to) break;
    if (d >= from) out.push(d);
  }
  return out;
}

// The first charge on or after `today` (the anchor itself when it is not past).
export function nextCharge(anchor, cadence, today) {
  if (!anchor || !CADENCES[cadence]) return null;
  if (anchor >= today) return anchor;
  for (let k = 1; k < 5000; k++) { const d = step(anchor, cadence, k); if (d >= today) return d; }
  return null;
}

export function perMonth(x) {
  return Number.isFinite(x.amount) && PER_MONTH[x.cadence] ? x.amount * PER_MONTH[x.cadence] : null;
}

// subscriptionRows(list, today) -> { subs, bills, monthlySubs, monthlyBills, next, soon }
// Subscriptions make the headline total; bills (phone, rent, insurance) are kept apart.
export function subscriptionRows(list = [], today, soonDays = 30) {
  const rows = list.map((x) => ({ ...x, monthly: perMonth(x), due: nextCharge(x.next, x.cadence, today) }));
  const byDue = (p, q) => String(p.due).localeCompare(String(q.due)) || p.name.localeCompare(q.name);
  const subs = rows.filter((r) => r.kind !== 'bill').sort(byDue);
  const bills = rows.filter((r) => r.kind === 'bill').sort(byDue);
  const t = parse(today), end = iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() + soonDays));
  // every charge inside the window, so a weekly one shows each week
  const soon = rows.flatMap((r) => chargesBetween(r.next, r.cadence, today, end).map((on) => ({ ...r, on })));
  soon.sort((p, q) => p.on.localeCompare(q.on) || p.name.localeCompare(q.name));
  const sum = (l) => l.reduce((a, r) => a + (r.monthly || 0), 0);
  return { subs, bills, monthlySubs: sum(subs), monthlyBills: sum(bills), next: subs[0] || null, soon };
}

// ---- which transactions are charges of an entry on the list (Spending's label)

const wordsOf = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const NOISE = new Set(['the', 'and', 'inc', 'llc', 'ltd', 'co', 'corp', 'com', 'www', 'subscription', 'membership', 'monthly', 'yearly', 'annual', 'plan', 'bill']);
const nameWords = (s) => { const all = wordsOf(s), kept = all.filter((w) => !NOISE.has(w)); return kept.length ? kept : all; };
const within = (amount, x, part) => Math.abs(amount - x.amount) <= x.amount * part + 0.005;

const gap = (a, b) => Math.round((parse(a) - parse(b)) / 86400_000); // days from b to a

// Is `day` at most `early` days before or `late` days after one of the entry's charges, on either side
// of its own date?
function nearCharge(x, day, early, late = early) {
  if (!x.next || !CADENCES[x.cadence]) return false;
  const k = Math.round(gap(day, x.next) / (x.cadence === 'weekly' ? 7 : MONTHS[x.cadence] * 30.44));
  return [k - 1, k, k + 1].some((i) => { const off = gap(day, step(x.next, x.cadence, i)); return off >= -early && off <= late; });
}

// subscriptionCharges(list, transactions) -> Map of transaction_id -> the entry it is a charge of.
// Give it the rows that count as spending; money coming in is never a charge. The entries are typed
// by hand, so the names rarely agree letter for letter. A row is a charge when
//   - its description has every word of the entry's name, and the amount is the same to 1%, or near
//     (within 25%: tax, a price rise) on about the day it is due, or near with the same amount again
//     one or more periods away (a new price on a day of its own). Another amount on any other day is
//     an ordinary purchase from that company, except for a bill: those differ every month, and little
//     else is bought from a power company; or
//   - the names share some words only ("Main Street gym", "Amazon Prime" at Amazon), and the amount is the
//     same to 1%, or near (12%) on about the day it is due.
// An entry whose name is found nowhere ("Gym") goes by its amount to the cent on about the day it is
// due, but only for a payee that did so at least twice. The nearest amount wins between entries.
export function subscriptionCharges(list = [], transactions = []) {
  const entries = list.filter((x) => x.amount > 0).map((x) => { const words = nameWords(x.name); return { x, words, joined: words.join('') }; });
  const out = new Map(), named = new Set(), maybe = [];
  if (!entries.length) return out;
  const rows = transactions.filter((t) => t.amount > 0 && t.date);
  const onTime = (x, t, early, late) => [t.date, t.authorized_date].some((day) => day && (x.cadence === 'weekly' ? nearCharge(x, day, 2) : nearCharge(x, day, early, late)));
  for (const t of rows) {
    if (!entries.some(({ x }) => within(t.amount, x, 0.25))) continue; // most rows: no need to read the name
    const text = [t.merchant_name, t.name, t.original_description].filter(Boolean).join(' ');
    const said = wordsOf(text), has = new Set(said), run = said.join('');
    let best = null;
    for (const { x, words, joined } of entries) {
      const all = words.length > 0 && (words.every((w) => has.has(w)) || (words.length > 1 && run.includes(joined)));
      const some = all || words.some((w) => w.length >= 4 && has.has(w));
      const hit = some && (within(t.amount, x, 0.01) || (within(t.amount, x, 0.12) && onTime(x, t, 4, 4)) || (all && within(t.amount, x, 0.25) && (x.kind === 'bill' || onTime(x, t, 3, 5))));
      const off = Math.abs(t.amount - x.amount);
      if (hit && (!best || off < best.off)) best = { x, off };
      else if (!hit && all && within(t.amount, x, 0.25)) maybe.push({ t, x, off });
    }
    if (best) { out.set(t.transaction_id, best.x); named.add(best.x.id); }
  }
  // a new price on a day of its own: the same amount again, whole periods away
  const again = (p, q) => p.x === q.x && p.t !== q.t && Math.abs(p.t.amount - q.t.amount) <= 0.01 * p.t.amount + 0.005 && Math.abs(gap(p.t.date, q.t.date)) > 5 && nearCharge({ next: q.t.date, cadence: p.x.cadence }, p.t.date, p.x.cadence === 'weekly' ? 1 : 3);
  for (const p of maybe.sort((a, b) => a.off - b.off)) if (!out.has(p.t.transaction_id) && maybe.some((q) => again(p, q))) { out.set(p.t.transaction_id, p.x); named.add(p.x.id); }
  for (const { x } of entries) {
    if (named.has(x.id)) continue;
    const byPayee = new Map();
    for (const t of rows) {
      if (out.has(t.transaction_id) || Math.abs(t.amount - x.amount) > 0.005 || !nearCharge(x, t.date, 3)) continue;
      const who = wordsOf(t.merchant_name || t.name || t.original_description).join(' ');
      byPayee.set(who, [...(byPayee.get(who) || []), t]);
    }
    for (const l of byPayee.values()) if (new Set(l.map((t) => t.date)).size >= 2) for (const t of l) out.set(t.transaction_id, x);
  }
  return out;
}

// The export's columns, for toCsv() in shared/finance.js.
export function subscriptionColumns() {
  const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
  return [
    ['name', (r) => r.name], ['kind', (r) => r.kind], ['amount', (r) => r.amount], ['cadence', (r) => r.cadence], ['per_month', (r) => r2(r.monthly)],
    ['next_charge', (r) => r.due], ['note', (r) => r.note],
  ];
}

// ---------------------------------------------------------------- the page's store

const listeners = new Set();

export const subscriptions = {
  list: [],
  loaded: false,
  error: null,
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  _emit() { for (const fn of listeners) { try { fn(this); } catch (err) { console.error(err); } } },
  async load() {
    try {
      this.list = (await call('GET', '/api/subscriptions')).list;
      this.error = null;
    } catch (err) {
      this.error = `Could not read the subscriptions: ${err.message}`;
    }
    this.loaded = true;
    this._emit();
  },
  async add(input) { const x = await call('POST', '/api/subscriptions', input); this.list = [...this.list, x]; this._emit(); return x; },
  async update(id, input) { const x = await call('PUT', `/api/subscriptions/${encodeURIComponent(id)}`, input); this.list = this.list.map((y) => (y.id === id ? x : y)); this._emit(); return x; },
  async remove(id) { const x = await call('DELETE', `/api/subscriptions/${encodeURIComponent(id)}`); this.list = this.list.filter((y) => y.id !== id); this._emit(); return x; },
  exportUrl(format = 'csv') { return `/api/subscriptions/export?format=${format}`; },
};
