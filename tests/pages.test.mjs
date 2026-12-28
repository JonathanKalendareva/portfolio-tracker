// The money pages (ui/wada/finance.js), drawn without a browser on made-up figures: a stand-in for
// the page's elements keeps the HTML each view writes. What a page looks like is not tested here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

// the pages import from the server's root
registerHooks({ resolve: (what, ctx, next) => next(/^\/(shared|ui)\//.test(what) ? pathToFileURL(path.join(ROOT, what)).href : what, ctx) });

function element() {
  const el = { innerHTML: '', textContent: '', hidden: false, value: '', dataset: {}, style: {}, clientWidth: 600, isConnected: true, children: [], files: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
  for (const f of ['addEventListener', 'removeEventListener', 'setAttribute', 'removeAttribute', 'append', 'focus', 'replaceWith', 'showModal', 'close', 'scrollIntoView']) el[f] = () => {};
  return Object.assign(el, { querySelector: () => element(), querySelectorAll: () => [], closest: () => null, getAttribute: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 200 }) });
}
Object.assign(globalThis, { document: Object.assign(element(), { createElement: element, documentElement: element() }), ResizeObserver: class { observe() {} disconnect() {} }, HTMLImageElement: class {}, addEventListener() {} });

const { financeViews } = await import('../ui/wada/finance.js');
const { finance } = await import('../shared/finance.js');
const { store, compute } = await import('../shared/core.js');
const { subscriptions } = await import('../shared/subscriptions.js');
const { income } = await import('../shared/income.js');
const { call, esc, localDay } = await import('../shared/common.js');

const day = (ago) => { const x = new Date(); x.setDate(x.getDate() - ago); return localDay(x); };
const usd = { iso_currency_code: 'USD' };
const acc = (account_id, type, subtype, current) => ({ account_id, itemId: 'i', institutionName: 'Made-up Bank', name: account_id, mask: '1234', type, subtype, balances: { current, available: current, limit: type === 'credit' ? 5000 : null, ...usd } });
const tx = (n, account_id, amount, primary, ago) => ({ transaction_id: `t${n}`, itemId: 'i', account_id, date: day(ago), name: `Shop ${n}`, merchant_name: `Shop ${n}`, amount, pending: false, ...usd, personal_finance_category: { primary, detailed: `${primary}_OTHER` } });
const figures = () => ({
  stamp: 'a', configured: true, why: null, env: 'production', limit: 10,
  items: [{ itemId: 'i', institutionName: 'Made-up Bank', createdAt: new Date(Date.now() - 9e8).toISOString(), lastRefresh: new Date().toISOString(), error: null, transactions: 'HISTORICAL_UPDATE_COMPLETE', products: [], billed: [] }],
  accounts: [acc('chk', 'depository', 'checking', 900), acc('card', 'credit', 'credit card', 120), acc('loan', 'loan', 'student', 700), acc('br', 'investment', 'brokerage', 3000), acc('k', 'investment', '401k', 5000)],
  transactions: [tx(1, 'chk', -1000, 'INCOME', 20), tx(2, 'chk', -1000, 'INCOME', 6), tx(3, 'card', 40, 'FOOD_AND_DRINK', 4), tx(4, 'card', 10, 'ENTERTAINMENT', 3)],
  // a fund that counts as cash beside one that does not
  holdings: [{ account_id: 'br', security_id: 's1', quantity: 10, institution_price: 100, institution_value: 1000, cost_basis: 990, ...usd }, { account_id: 'br', security_id: 's2', quantity: 10, institution_price: 200, institution_value: 2000, cost_basis: 1500, ...usd }],
  securities: { s1: { security_id: 's1', name: 'Made-up bill fund', ticker_symbol: 'SGOV', type: 'etf' }, s2: { security_id: 's2', name: 'Made-up fund', ticker_symbol: 'MADE', type: 'etf' } },
  liabilities: { credit: [{ account_id: 'card', last_statement_issue_date: day(12), last_statement_balance: 80, minimum_payment_amount: 20, next_payment_due_date: day(-9), aprs: [] }], student: [], mortgage: [] },
  networth: [{ date: day(2), cash: 1900, investments: 7000, gold: 0, other: 0, credit: 100, loans: 700, assets: 8900, debts: 800, net: 8100 }],
});
function pages(change = () => {}) {
  const data = figures();
  change(data);
  Object.assign(finance, { data, loaded: true, busy: false, error: null, budget: { payer: 'chk', card: 'card', day: null, extra: null } });
  Object.assign(store, { items: [], spot: null, loaded: true, summary: compute([], null) });
  Object.assign(subscriptions, { list: [{ id: 's', name: 'Shop 4', amount: 10, cadence: 'monthly', next: day(3), kind: 'subscription', note: '' }], loaded: true });
  Object.assign(income, { data: { income: 40000, contribution: 5, basis: 'percent', match: 2, split: [{ accountId: 'chk', percent: 100, role: 'spending' }], asOf: day(0), was: null }, error: null });
  const els = {}, $ = (id) => (els[id] ||= element());
  const views = financeViews({ $, esc, pl: (v, words) => `<span>${words}</span>`, plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, store, toast() {} });
  return (name) => { const el = element(); for (const x of Object.values(els)) x.innerHTML = ''; views[name](el); return [el, ...Object.values(els)].map((x) => x.innerHTML).join('\n'); }; // Spending fills parts of its own
}
const quietly = (t) => t.mock.method(console, 'error', () => {});

test('every money page is drawn, with a fund that counts as cash', () => {
  const draw = pages();
  for (const name of ['drawNetWorth', 'drawSpending', 'drawInvestments', 'drawLiabilities', 'drawSubscriptions', 'drawAccounts']) {
    const html = draw(name);
    assert.ok(html.length > 300 && !/Reading your|could not be/.test(html), name);
  }
  assert.match(draw('drawNetWorth'), /\$1,000 in SGOV/);
  assert.match(draw('drawInvestments'), /in SGOV is left out/);
});
test('a page that fails to draw says so, offers another try and shows the last saved figure', (t) => {
  quietly(t);
  const draw = pages((data) => { Object.defineProperty(data, 'accounts', { get() { throw new Error('a made-up fault <b>'); } }); });
  const html = draw('drawNetWorth');
  assert.match(html, /could not be shown/);
  assert.match(html, /a made-up fault &lt;b&gt;/);
  assert.match(html, /data-reload/);
  assert.match(html, /\$8,100\.00/);
  assert.match(draw('drawInvestments'), /could not be shown/);
});
test('figures that could not be read: the reason and another try, not “Reading…” for ever', () => {
  const draw = pages();
  Object.assign(finance, { data: null, error: 'Could not read the accounts: no answer' });
  for (const name of ['drawNetWorth', 'drawSpending']) {
    const html = draw(name);
    assert.match(html, /no answer/);
    assert.match(html, /data-reload/);
  }
});
test('a server that never answers is given up on', async (t) => {
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); }));
  const alive = setTimeout(() => {}, 5000);
  await assert.rejects(call('GET', '/api/finance', undefined, { wait: 30 }), /did not answer/);
  clearTimeout(alive);
});
test('no file uses a shared name it did not import', () => {
  const files = ['ui/wada/app.js', 'ui/wada/finance.js', 'ui/wada/motion.js', 'ui/connect/connect.js', 'ui/alive.js', ...fs.readdirSync(path.join(ROOT, 'shared')).map((f) => `shared/${f}`), 'server.mjs', 'plaid.mjs', 'income.mjs', 'subscriptions.mjs', 'files.mjs'];
  const code = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ .*$/gm, '')]));
  // names in capitals or of more than one word: the others are ordinary words in texts too
  const shared = new Set(Object.values(code).flatMap((s) => [...s.matchAll(/^export (?:async )?(?:const|let|function) (\w+)/gm)].map((m) => m[1])).filter((n) => /^[A-Z][A-Z_]{3,}$|^[a-z]+[A-Z]/.test(n)));
  assert.ok(shared.has('CASH_TICKERS') && shared.has('localDay'));
  const missing = [];
  for (const [f, s] of Object.entries(code)) for (const n of shared) {
    const used = new RegExp(`(?<![\\w.'"\`$/-])${n}(?![\\w'"\`-]|\\s*:)|\\.\\.\\.${n}\\b`).test(s);
    const known = new RegExp(`(?:const|let|function)\\s+${n}\\b|(?:import|const|let)\\s*\\{[^}]*\\b${n}\\b[^}]*\\}|\\(\\{[^}]*\\b${n}\\b[^}]*\\}`).test(s);
    if (used && !known) missing.push(`${f}: ${n}`);
  }
  assert.deepEqual(missing, []);
});
