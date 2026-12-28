// What the tests share. Everything here is made up; nothing reads data/, .env or the Keychain, and
// nothing reaches Plaid or the price sources.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);

// An empty data folder of its own, removed when the test ends.
export function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portfolio-tracker-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// The real server on a free port and that folder: { ask(method, url, body) -> { status, body }, log(), port }
export async function server(t, dir) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: dir, AUTO_STOP: '', PLAID_ENV: 'sandbox', PLAID_ENV_FILE: '/nonexistent/env', PLAID_CLIENT_ID: '', PLAID_SECRET: '', PLAID_KEY_SOURCE: 'file' } });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  child.stdout.on('data', (x) => { out += x; });
  child.stderr.on('data', (x) => { out += x; });
  const ask = (method, url, body) => new Promise((ok, no) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: body === undefined ? {} : { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (x) => { text += x; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* a page */ } ok({ status: res.statusCode, body: json, text }); });
    });
    req.on('error', no);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  for (let i = 0; ; i++) {
    if (/is running at/.test(out)) break;
    if (i > 200) throw new Error(`the test server did not start: ${out}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  return { ask, port, log: () => out };
}

// plaid.mjs with Plaid itself played by answer(endpoint, body): return the answer, { error_code } for
// one of Plaid's errors, or 'down' for no network. -> { ask(method, url, body), dir, calls }
export async function fakePlaid(t, dir, answer) {
  Object.assign(process.env, { PLAID_ENV: 'sandbox', PLAID_CLIENT_ID: 'made-up', PLAID_SECRET: 'made-up', PLAID_KEY_SOURCE: 'file' });
  const { createPlaid } = await import('../plaid.mjs');
  const real = globalThis.fetch, log = console.log, calls = [], logs = [];
  globalThis.fetch = async (url, init) => {
    const at = new URL(url);
    if (at.host !== 'sandbox.plaid.com') throw new Error(`a test asked for ${at.host}`);
    calls.push(at.pathname);
    const got = answer(at.pathname, JSON.parse(init.body));
    if (got === 'down') throw new Error('no network');
    return { ok: !got.error_code, status: got.error_code ? 400 : 200, json: async () => structuredClone(got) };
  };
  console.log = (...a) => logs.push(a.join(' '));
  t.after(() => { globalThis.fetch = real; console.log = log; });
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const make = () => createPlaid({ dataDir: dir, fail, localDay: () => '2026-12-27', goldMelt: async () => 0 });
  const asker = (plaid) => async (method, url, body) => {
    let out;
    await plaid.handle({ method }, {}, new URL(`http://x${url}`), { readJson: async () => body, send: (_, status, data) => { out = { status, body: typeof data === 'string' ? JSON.parse(data) : data }; } });
    return out;
  };
  return { ask: asker(make()), again: () => asker(make()), dir: path.join(dir, 'plaid-sandbox'), calls, logs };
}

// A bank with one card and two purchases; set .login to an error code to break the sign-in.
export function madeUpBank() {
  const bank = {
    login: null,
    sync: { added: [], modified: [], removed: [], next_cursor: 'c1', has_more: false, transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' },
    answer(endpoint) {
      const broken = { error_type: 'ITEM_ERROR', error_code: bank.login, display_message: null };
      if (endpoint === '/item/public_token/exchange') return { access_token: 'access-made-up', item_id: 'item1' };
      if (endpoint === '/institutions/get_by_id') return { institution: { name: 'Made-up Bank' } };
      if (endpoint === '/item/get') return { item: { error: bank.login ? broken : null } };
      if (endpoint === '/accounts/get') return bank.login ? broken : { accounts: [{ account_id: 'card', name: 'Card', type: 'credit', subtype: 'credit card', balances: { current: 100, iso_currency_code: 'USD' } }] };
      if (endpoint === '/transactions/sync') return bank.sync;
      if (endpoint === '/liabilities/get') return { liabilities: { credit: [] } };
      return {};
    },
  };
  return bank;
}
export const row = (id, o = {}) => ({ transaction_id: id, account_id: 'card', amount: 10, date: '2026-12-20', name: id, pending: false, iso_currency_code: 'USD', unofficial_currency_code: null, ...o });
export const connect = (ask) => ask('POST', '/api/plaid/exchange', { public_token: 'public-made-up', metadata: { institution: { institution_id: 'ins', name: 'Made-up Bank' } } });
