// The pre-tax side of the savings rates on Net worth: what you type in (income.mjs keeps it) and the rate
// it makes. Plaid is not asked for it: the app reads balances and holdings only, and a 401(k)'s
// balance moves with the market and the employer's match too.

// How the 401(k) contribution is given, and how many of it make a year (null: a percent of pay).
export const BASES = { percent: null, year: 1, weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };

// Your own contributions as a part of pre-tax income (0.1 is 10%), or null when not known.
export function preTaxRate({ income, contribution, basis } = {}) {
  if (contribution == null) return null;
  if (basis === 'percent') return contribution / 100;
  return income > 0 ? (contribution * BASES[basis]) / income : null;
}

// ---------------------------------------------------------------- the page's store

async function call(method, body) {
  const res = await fetch('/api/income', { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data?.error || `The server answered ${res.status}`);
  return data;
}

const listeners = new Set();

export const income = {
  data: null, // { income, contribution, basis, match, split, asOf, was } or null until it is read
  error: null,
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  _emit() { for (const fn of listeners) { try { fn(this); } catch (err) { console.error(err); } } },
  async load() {
    try { this.data = await call('GET'); this.error = null; } catch (err) { this.error = `Could not be read: ${err.message}`; }
    this._emit();
  },
  async save(x) { this.data = await call('PUT', x); this.error = null; this._emit(); },
};
