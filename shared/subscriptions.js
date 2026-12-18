// Subscriptions and bills kept by hand (not from Plaid). The maths both the server (for
// the export) and the page use: when each is next due, what it comes to a month, what is coming up.
// Each entry: { id, name, amount, cadence, next, kind, note }. `next` is any date it is charged on;
// the next one on or after today is worked out from it, so the list never goes stale.

export const CADENCES = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Every 3 months', yearly: 'Yearly' };
export const KINDS = { subscription: 'Subscription', bill: 'Bill' };
const PER_MONTH = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };
const MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

// The export's columns, for toCsv() in shared/finance.js.
export function subscriptionColumns() {
  const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
  return [
    ['name', (r) => r.name], ['kind', (r) => r.kind], ['amount', (r) => r.amount], ['cadence', (r) => r.cadence], ['per_month', (r) => r2(r.monthly)],
    ['next_charge', (r) => r.due], ['note', (r) => r.note],
  ];
}

// ---------------------------------------------------------------- the page's store

async function call(method, url, body) {
  const res = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || `The server answered ${res.status}`), { status: res.status, data });
  return data;
}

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
  async add(input) { const x = await call('POST', '/api/subscriptions', input); this.list.push(x); this._emit(); return x; },
  async update(id, input) { const x = await call('PUT', `/api/subscriptions/${encodeURIComponent(id)}`, input); this.list = this.list.map((y) => (y.id === id ? x : y)); this._emit(); return x; },
  async remove(id) { const x = await call('DELETE', `/api/subscriptions/${encodeURIComponent(id)}`); this.list = this.list.filter((y) => y.id !== id); this._emit(); return x; },
  exportUrl(format = 'csv') { return `/api/subscriptions/export?format=${format}`; },
};
