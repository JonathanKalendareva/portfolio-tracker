// Portfolio Tracker: the connections to banks and brokerages through Plaid, and what is read through them.
// No dependencies: Plaid's API is called with fetch. server.mjs creates one of these and hands it
// the requests under /api/plaid/ and /api/finance.
//
// Keys come from .env (written by the Plaid CLI): PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV
// ('sandbox' or 'production'). PLAID_ENV is the one place the environment is decided, and each
// environment keeps its data in its own folder, DATA_DIR/plaid-<env>/:
//   items.json         the connections (Items). An access token is kept encrypted (AES-256-GCM) with
//                      a key held in the macOS Keychain ("Portfolio Tracker Plaid"), never in a file here
//   accounts.json      each Item's accounts and their balances
//   transactions.json  each Item's transactions with its /transactions/sync cursor, written together
//   holdings.json      each Item's investment holdings and securities
//   liabilities.json   each Item's card and loan details
//   networth.json      one net-worth snapshot a day, taken whenever the accounts are read
//   link-events.json   what Plaid Link reported (session ids, errors), the last 300
// No token or secret is ever logged, written outside items.json, or sent to a page.
//
// Updates are pulled, not pushed: there is no webhook receiver because the server runs only while
// a page is open. A page asks for a refresh when it opens; Plaid itself checks institutions one to
// four times a day, so reading more often than every 15 minutes gains nothing.

import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { snapshotOf, parkedCash, exportTable, toCsv, EXPORTS, kindOf } from './shared/finance.js';
import { readJsonFile, writeSafely, inTurn, setAside, newestCopy, isRecord } from './files.mjs';

const run = promisify(execFile);
const PLAID_VERSION = '2020-09-14';
const HOSTS = { sandbox: 'https://sandbox.plaid.com', production: 'https://production.plaid.com' };
const ITEM_LIMIT = 10; // Production Items on the free Trial plan; removing one does not free it
const DUE_MS = 15 * 60_000; // a page opening reads Plaid again only after this long
const IMPORTING_DUE_MS = 60_000; // or after a minute while a new connection's history is still arriving
const FORCE_GAP_MS = 60_000; // and the Refresh button no more than once a minute
const KEYCHAIN = { service: 'Portfolio Tracker Plaid', account: 'access-token-key' };
const NEEDS_USER = new Set(['ITEM_LOGIN_REQUIRED', 'INVALID_CREDENTIALS', 'ITEM_LOCKED', 'ACCESS_NOT_GRANTED', 'USER_SETUP_REQUIRED', 'MFA_NOT_SUPPORTED', 'NO_ACCOUNTS', 'ITEM_NOT_SUPPORTED']);
const RETRY = new Set(['INSTITUTION_DOWN', 'INSTITUTION_NOT_RESPONDING', 'INSTITUTION_NOT_AVAILABLE', 'INTERNAL_SERVER_ERROR', 'PLANNED_MAINTENANCE']);
const LINK_USER = 'portfolio-tracker-user'; // one person: the same id on every Link session

const text = (v, max = 200) => (v == null ? null : String(v).slice(0, max));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// capped exponential backoff with jitter (ITEM-004, ITEM-013)
const backoff = (attempt) => sleep(Math.min(8000, 600 * 2 ** attempt) * (0.5 + Math.random()));

export function createPlaid({ dataDir, fail, localDay, goldMelt }) {
  const env = String(process.env.PLAID_ENV || 'sandbox').trim().toLowerCase();
  const host = HOSTS[env] || null;
  const clientId = process.env.PLAID_CLIENT_ID || '';
  const secret = process.env.PLAID_SECRET || '';
  const configured = Boolean(host && clientId && secret);
  const why = !host ? 'PLAID_ENV in .env must be sandbox or production.' : !configured ? 'No Plaid keys yet: run `plaid keys write --env sandbox --gitignore` in the Portfolio Tracker folder, then restart Portfolio Tracker (see README.md).' : null;
  const dir = path.join(dataDir, `plaid-${host ? env : 'unset'}`);

  // ------------------------------------------------------------ files

  const FILES = { items: { list: [], created: 0, keySource: null }, accounts: {}, transactions: {}, holdings: {}, liabilities: {}, networth: {}, events: [] };
  const NAMES = { items: 'items.json', accounts: 'accounts.json', transactions: 'transactions.json', holdings: 'holdings.json', liabilities: 'liabilities.json', networth: 'networth.json', events: 'link-events.json' };
  let db = null, opening = null;
  let lostAccounts = false; // the accounts file was damaged: they are being read again

  // Requests that come while the files are being read wait for the same reading.
  function open() {
    opening ||= readAll().catch((err) => { opening = null; throw err; });
    return opening;
  }

  // The connections cannot be had again, so a damaged items.json stops here and is left as it is. Any
  // other damaged file is set aside: the net-worth history goes on from its newest daily copy, and
  // what came from the banks is read again at the next refresh.
  async function readAll() {
    const out = {};
    let lost = false;
    for (const [k, fallback] of Object.entries(FILES)) {
      const file = path.join(dir, NAMES[k]);
      const fits = k === 'items' ? (x) => isRecord(x) && Array.isArray(x.list) : k === 'events' ? Array.isArray : isRecord;
      try {
        out[k] = await readJsonFile(file, k === 'items' ? 'bank connections' : NAMES[k], fits);
      } catch (err) {
        if (err.code !== 'DAMAGED' || k === 'items') throw err;
        const aside = path.basename(await setAside(file));
        const copy = k === 'networth' ? await newestCopy(dataDir, `networth-${env}`) : null;
        out[k] = copy?.data;
        if (k === 'accounts') lostAccounts = true;
        if (!['networth', 'events'].includes(k)) lost = true;
        console.log(`${NAMES[k]} was damaged and is kept as ${aside}. ${copy ? `The copy of ${copy.day} is used.` : k === 'events' || k === 'networth' ? 'It starts again empty.' : 'It is read again from Plaid.'}`);
      }
      out[k] ??= structuredClone(fallback);
    }
    if (lost) for (const it of out.items.list) it.lastTried = null; // due at the next refresh
    db = out;
    return db;
  }

  // Writes of one file run one after another: Link sends its events in a burst when it closes.
  // stamp names the figures as they are: a page that has the newest is not sent them again.
  const writing = new Map(), born = Date.now().toString(36);
  let writes = 0;
  const stamp = () => `${born}-${writes}`;
  async function writeOne(k) {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await writeSafely(path.join(dir, NAMES[k]), JSON.stringify(db[k], null, k === 'transactions' ? 0 : 2));
  }
  function save(...keys) {
    if (keys.some((k) => k !== 'events')) writes++;
    return Promise.all(keys.map((k) => {
      if (!writing.has(k)) writing.set(k, inTurn());
      return writing.get(k)(() => writeOne(k));
    }));
  }

  // ------------------------------------------------------------ the access tokens, sealed

  // The key lives in the Keychain. Where there is none (another system), or when
  // PLAID_KEY_SOURCE=file is set (the tests do), it is a file beside the data, readable by this
  // user only. Which one a data folder uses is written in items.json, so it is never mixed up.
  let keyPromise = null;
  function tokenKey() {
    keyPromise ||= (async () => {
      const keyFile = path.join(dir, '.token-key');
      const fromFile = async () => {
        try {
          return Buffer.from((await fsp.readFile(keyFile, 'utf8')).trim(), 'hex');
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
          // a new key would not open the tokens already saved, and they would be written over with it
          if ((await open()).items.list.some((it) => it.accessToken)) throw fail(500, `The key for the saved Plaid connections is missing (${keyFile}). Put the file back; until then the saved connections cannot be read.`);
          const key = crypto.randomBytes(32);
          await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
          await fsp.writeFile(keyFile, key.toString('hex'), { mode: 0o600, flag: 'wx' });
          return key;
        }
      };
      // A new key is made only when the Keychain says there is no such item (security exits 44). Any
      // other failure (a prompt denied or timed out, a locked Keychain) stops here, and an item that
      // is there is never written over (no -U): it holds the key to every token already saved.
      const fromKeychain = async (create) => {
        try {
          const { stdout } = await run('security', ['find-generic-password', '-s', KEYCHAIN.service, '-a', KEYCHAIN.account, '-w']);
          if (/^[0-9a-f]{64}$/.test(stdout.trim())) return Buffer.from(stdout.trim(), 'hex');
          throw fail(500, `The Keychain item "${KEYCHAIN.service}" does not hold a key this app can use. It was left as it is.`);
        } catch (err) {
          if (err.status) throw err;
          if (!create || err.code !== 44) throw fail(500, 'The key for the saved Plaid connections could not be read from the Keychain.');
        }
        const hex = crypto.randomBytes(32).toString('hex');
        await run('security', ['add-generic-password', '-s', KEYCHAIN.service, '-a', KEYCHAIN.account, '-w', hex]);
        return Buffer.from(hex, 'hex');
      };
      const items = (await open()).items;
      if (items.keySource === 'file') return fromFile();
      if (items.keySource === 'keychain') return fromKeychain(false);
      // the first token in this folder decides
      if (process.env.PLAID_KEY_SOURCE !== 'file' && process.platform === 'darwin') {
        try {
          const key = await fromKeychain(true);
          items.keySource = 'keychain';
          return key;
        } catch {
          console.log('The Keychain could not be used: the Plaid token key is kept in a file in the data folder instead.');
        }
      }
      items.keySource = 'file';
      return fromFile();
    })().catch((err) => { keyPromise = null; throw err; });
    return keyPromise;
  }

  async function seal(token) {
    const key = await tokenKey();
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(token, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  }

  async function reveal(item) {
    const [v, iv, tag, body] = String(item.accessToken || '').split('.');
    if (v !== 'v1') throw fail(500, 'A saved connection has no readable token.');
    const d = crypto.createDecipheriv('aes-256-gcm', await tokenKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
  }

  // ------------------------------------------------------------ calling Plaid

  // One call. Errors keep Plaid's error_type and error_code to branch on (ITEM-002); the log line
  // carries the request_id and never a token.
  async function plaid(endpoint, body, { timeout = 30_000, tries = 3 } = {}) {
    if (!configured) throw fail(409, why);
    for (let attempt = 1; ; attempt++) {
      let res, data;
      try {
        res = await fetch(host + endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'Plaid-Version': PLAID_VERSION },
          body: JSON.stringify({ client_id: clientId, secret, ...body }),
          signal: AbortSignal.timeout(timeout),
        });
        // a good answer whose body was cut off or is not JSON is no answer: it is retried like a
        // lost connection (the exchange too: re-exchanging returns the same Item, GUIDE-015)
        data = await res.json().catch((err) => { if (res.ok) throw err; return {}; });
        if (res.ok && (!data || typeof data !== 'object')) throw new Error('Plaid sent an answer that could not be read.');
      } catch (err) {
        if (attempt < tries) { await backoff(attempt); continue; }
        throw Object.assign(fail(502, err.name === 'TimeoutError' ? 'Plaid took too long to answer.' : res?.ok ? 'Plaid\'s answer was cut off on the way.' : 'Plaid could not be reached.'), { code: 'NETWORK' });
      }
      if (res.ok) return data;
      // a person sees Plaid's display_message, or our own words with the code; error_message is for the log (ITEM-002)
      const own = `Plaid could not do this (${data.error_code || `HTTP ${res.status}`}${data.request_id ? `, request ${data.request_id}` : ''}).`;
      const e = Object.assign(fail(res.status >= 500 ? 502 : 400, data.display_message || own), {
        plaid: true, type: data.error_type || null, code: data.error_code || null, display: data.display_message || null, requestId: data.request_id || null,
      });
      console.log(`Plaid ${endpoint}: ${e.type}/${e.code}, request ${e.requestId}${data.error_message ? `: ${String(data.error_message).slice(0, 200)}` : ''}`);
      if ((e.type === 'RATE_LIMIT_EXCEEDED' || RETRY.has(e.code)) && attempt < tries) { await backoff(attempt); continue; }
      throw e;
    }
  }

  // Calls about one Item run one at a time (ITEM-013).
  const queues = new Map();
  function serial(itemId, fn) {
    const next = (queues.get(itemId) || Promise.resolve()).catch(() => {}).then(fn);
    // the map holds the settled-either-way tail, and drops it once nothing is queued after it, so an
    // idle server is not taken for a busy one (it would never stop by itself)
    const tail = next.catch(() => {}).finally(() => { if (queues.get(itemId) === tail) queues.delete(itemId); });
    queues.set(itemId, tail);
    return next;
  }

  const itemsOf = () => db.items.list;
  const findItem = (id) => {
    const it = itemsOf().find((x) => x.itemId === id);
    if (!it) throw fail(404, 'No such connection.');
    return it;
  };
  const errorOf = (err) => ({ type: err.type || null, code: err.code || null, message: text(err.display || err.message, 300), at: new Date().toISOString() });

  // ------------------------------------------------------------ reading one Item

  // A logo as a data URL of the type its bytes are (Plaid says PNG; the bytes decide), or null when
  // they are not an image a page can show.
  function logoUrl(b64) {
    if (typeof b64 !== 'string' || !b64) return null;
    const clean = b64.replace(/\s+/g, '');
    const head = Buffer.from(clean.slice(0, 24), 'base64');
    const type = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
      : head[0] === 0xff && head[1] === 0xd8 ? 'jpeg'
      : head.subarray(0, 3).toString() === 'GIF' ? 'gif'
      : head.subarray(0, 4).toString() === 'RIFF' && head.subarray(8, 12).toString() === 'WEBP' ? 'webp' : null;
    return type ? `data:image/${type};base64,${clean}` : null;
  }

  // Name, logo, colour and site from Plaid's institution record. A lookup that fails (or finds no
  // logo) is tried again later: an hour after a failure, a week after a record with no logo.
  const INSTITUTION_RETRY = { failed: 3600_000, noLogo: 7 * 86400_000 };
  const institutionDue = (item) => !item.logo && Date.now() - Date.parse(item.institutionTriedAt || 0) > (item.institutionRead ? INSTITUTION_RETRY.noLogo : INSTITUTION_RETRY.failed);
  async function readInstitution(item) {
    if (!item.institutionId) return;
    item.institutionTriedAt = new Date().toISOString();
    try {
      const { institution: i } = await plaid('/institutions/get_by_id', { institution_id: item.institutionId, country_codes: ['US'], options: { include_optional_metadata: true } });
      item.institutionRead = true;
      item.institutionName = text(i.name, 120) || item.institutionName;
      item.logo = logoUrl(i.logo);
      item.color = /^#[0-9a-f]{6}$/i.test(i.primary_color || '') ? i.primary_color : null;
      item.url = text(i.url, 300);
      item.oauth = i.oauth === true;
    } catch { /* the name from Link stays */ }
  }

  const ACCOUNT_KEYS = ['account_id', 'persistent_account_id', 'name', 'official_name', 'mask', 'type', 'subtype', 'balances', 'holder_category', 'verification_status'];
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

  async function readAccounts(item, token) {
    const data = await plaid('/accounts/get', { access_token: token || (await reveal(item)) });
    db.accounts[item.itemId] = { at: new Date().toISOString(), list: data.accounts.map((a) => pick(a, ACCOUNT_KEYS)) };
    await save('accounts');
  }

  const TX_KEYS = ['transaction_id', 'account_id', 'amount', 'iso_currency_code', 'unofficial_currency_code', 'date', 'authorized_date', 'datetime', 'name', 'merchant_name', 'original_description',
    'pending', 'pending_transaction_id', 'personal_finance_category', 'payment_channel', 'website', 'counterparties', 'account_owner'];
  // Which fields the kept rows have: 2 added account_owner (the cardholder, on an account with more
  // than one card, when the bank sends it; 2026-12-16). Rows kept before lack it, so an Item kept at
  // an older version has its whole history read again once (a sync from no cursor), into a fresh set
  // that replaces the old one only once every page is in.
  const TX_FIELDS = 2;

  // /transactions/sync: every page is read before anything is kept, and the cursor is written in
  // the same file as what it covers (TXN-002); a change during paging starts the loop again from
  // the cursor it began with (TXN-007).
  async function syncTransactions(item, token) {
    const had = db.transactions[item.itemId] || { cursor: '', status: null, byId: {} };
    const again = Boolean(had.cursor) && (had.fields || 1) < TX_FIELDS;
    const kept = again ? { cursor: '', status: had.status, byId: {} } : had;
    for (let restart = 0; restart < 3; restart++) {
      let cursor = kept.cursor, data;
      const added = [], modified = [], removed = [];
      try {
        do {
          data = await plaid('/transactions/sync', {
            access_token: token,
            ...(cursor ? { cursor } : {}),
            count: 500,
            options: { include_original_description: true, personal_finance_category_version: 'v2' },
          }, { timeout: 120_000 });
          added.push(...data.added);
          modified.push(...data.modified);
          removed.push(...data.removed);
          cursor = data.next_cursor;
        } while (data.has_more);
      } catch (err) {
        if (err.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') continue;
        throw err;
      }
      for (const t of [...added, ...modified]) kept.byId[t.transaction_id] = pick(t, TX_KEYS);
      for (const r of removed) delete kept.byId[r.transaction_id];
      kept.cursor = cursor;
      kept.status = data.transactions_update_status || kept.status;
      kept.at = new Date().toISOString();
      kept.fields = TX_FIELDS;
      db.transactions[item.itemId] = kept;
      await save('transactions');
      return;
    }
    throw fail(502, 'Transactions kept changing while they were read; try again in a minute.');
  }

  const HOLDING_KEYS = ['account_id', 'security_id', 'quantity', 'institution_price', 'institution_price_as_of', 'institution_price_datetime', 'institution_value', 'cost_basis', 'iso_currency_code', 'unofficial_currency_code', 'vested_quantity', 'vested_value'];
  const SECURITY_KEYS = ['security_id', 'name', 'ticker_symbol', 'type', 'subtype', 'close_price', 'close_price_as_of', 'update_datetime', 'is_cash_equivalent', 'iso_currency_code', 'unofficial_currency_code', 'market_identifier_code', 'option_contract', 'fixed_income'];

  async function readHoldings(item, token) {
    // the first call after linking can block for a minute or two (INV-003)
    const data = await plaid('/investments/holdings/get', { access_token: token }, { timeout: 180_000 });
    db.holdings[item.itemId] = {
      at: new Date().toISOString(),
      holdings: data.holdings.map((h) => pick(h, HOLDING_KEYS)),
      securities: Object.fromEntries(data.securities.map((s) => [s.security_id, pick(s, SECURITY_KEYS)])),
    };
    await save('holdings');
  }

  async function readLiabilities(item, token) {
    const data = await plaid('/liabilities/get', { access_token: token }, { timeout: 60_000 });
    const l = data.liabilities || {};
    db.liabilities[item.itemId] = { at: new Date().toISOString(), credit: l.credit || [], student: l.student || [], mortgage: l.mortgage || [] };
    await save('liabilities');
  }

  // One product read that may not apply to this Item: its failure is noted, not thrown, unless the
  // login itself broke.
  async function optional(fn) {
    try {
      await fn();
      return { state: 'ok', at: new Date().toISOString() };
    } catch (err) {
      if (NEEDS_USER.has(err.code)) throw err;
      if (err.code === 'PRODUCT_NOT_READY') return { state: 'importing' };
      if (['PRODUCTS_NOT_SUPPORTED', 'NO_INVESTMENT_ACCOUNTS', 'NO_INVESTMENT_AUTH_ACCOUNTS', 'NO_LIABILITY_ACCOUNTS', 'PRODUCT_NOT_ENABLED'].includes(err.code)) return { state: 'none', code: err.code };
      if (err.code === 'ADDITIONAL_CONSENT_REQUIRED') return { state: 'consent', code: err.code };
      return { state: 'error', code: err.code || null, message: text(err.display || err.message, 300) };
    }
  }

  // Its saved token, or an error to record on the Item when it cannot be opened (a key missing or
  // wrong): one such Item must not stop the others.
  async function tokenOf(item) {
    try {
      return await reveal(item);
    } catch {
      throw Object.assign(fail(409, 'This connection\'s saved access cannot be opened: the key that unlocks it is missing or wrong.'), { code: 'TOKEN_UNREADABLE' });
    }
  }

  // Reads one Item. Answers 'ok', 'error' (recorded on the Item) or 'network' (Plaid could not be
  // reached: recorded, but not counted as a try, so the next page open asks again).
  async function refreshItem(item) {
    const triedBefore = item.lastTried;
    item.lastTried = new Date().toISOString();
    try {
      const token = await tokenOf(item);
      const g = await plaid('/item/get', { access_token: token });
      item.error = g.item?.error ? errorOf({ type: g.item.error.error_type, code: g.item.error.error_code, display: g.item.error.display_message, message: `Plaid reports ${g.item.error.error_code} for this connection.` }) : null;
      item.consentExpiration = g.item?.consent_expiration_time || null;
      item.billed = g.item?.billed_products || [];
      item.consented = g.item?.consented_products || [];
      item.updatedAtBank = { transactions: g.status?.transactions?.last_successful_update || null, investments: g.status?.investments?.last_successful_update || null };
      if (institutionDue(item)) await readInstitution(item);
      if (item.error && NEEDS_USER.has(item.error.code)) return 'error';
      await readAccounts(item, token);
      await syncTransactions(item, token);
      const kinds = new Set((db.accounts[item.itemId]?.list || []).map(kindOf));
      item.investments = kinds.has('investments') ? await optional(() => readHoldings(item, token)) : { state: 'none' };
      item.liabilities = kinds.has('credit') || kinds.has('loans') ? await optional(() => readLiabilities(item, token)) : { state: 'none' };
      item.lastRefresh = new Date().toISOString();
      item.error = null;
      return 'ok';
    } catch (err) {
      item.error = errorOf(err);
      if (err.code === 'ITEM_NOT_FOUND') item.gone = true; // removed or revoked at Plaid: only Disconnect is left
      if (err.code === 'NETWORK') {
        item.lastTried = triedBefore;
        return 'network';
      }
      return 'error';
    } finally {
      await save('items');
    }
  }

  // ------------------------------------------------------------ the whole

  let refreshing = null;

  // The day's net-worth row. After a refresh it is written only when an Item was read in it, or,
  // when nothing failed, if no row for today exists yet: a row made from old balances must not
  // pass for a reading. { rewrite: true } (Disconnect) writes it whatever was read.
  async function snapshot({ ok = 0, failed = 0, rewrite = false } = {}) {
    const accounts = allAccounts();
    if (!accounts.length) return;
    // after a damaged accounts file: no figure for the day until every bank has been read again
    if (lostAccounts && itemsOf().some((it) => !it.gone && !db.accounts[it.itemId])) return;
    lostAccounts = false;
    const day = localDay();
    const rows = Object.keys(db.networth).filter((d) => d <= day).sort();
    const last = rows.length ? rows[rows.length - 1] : null;
    if (!rewrite && !ok && (failed || last === day)) return;
    // gold that cannot be valued in full now keeps the last figure kept, rather than counting as 0
    let melt = await goldMelt().catch(() => null);
    if (melt == null && last) melt = db.networth[last]?.gold ?? null;
    const held = itemsOf().map((it) => db.holdings[it.itemId]).filter(Boolean);
    const parked = parkedCash(held.flatMap((h) => h.holdings), Object.assign({}, ...held.map((h) => h.securities)), accounts);
    db.networth[day] = snapshotOf(accounts, melt, parked);
    await save('networth');
  }

  // When an Item is due to be read again on a page opening: 15 minutes after the last try, or one
  // minute while its transaction history is still arriving (TXN: HISTORICAL_UPDATE_COMPLETE not yet).
  function dueAfter(it) {
    const importing = (!it.error || it.error.code === 'NETWORK') && db.transactions[it.itemId]?.status !== 'HISTORICAL_UPDATE_COMPLETE';
    return importing ? IMPORTING_DUE_MS : DUE_MS;
  }
  const sinceTried = (it) => Date.now() - Date.parse(it.lastTried || 0);

  // One connection, right after its sign-in or its accounts were changed in Link: always read, however
  // recent the last try, since that one was of the old sign-in. Answers whether it was read.
  async function readNow(itemId) {
    await open();
    if (!configured) return false;
    const item = findItem(itemId);
    const ok = (await serial(itemId, () => refreshItem(item))) === 'ok';
    await snapshot({ ok: ok ? 1 : 0, failed: ok ? 0 : 1 });
    return ok;
  }

  async function refresh({ force = false } = {}) {
    await open();
    if (!configured) return;
    refreshing ||= (async () => {
      let ok = 0, failed = 0;
      for (const it of itemsOf()) {
        if (it.gone) continue;
        if (sinceTried(it) < (force ? FORCE_GAP_MS : dueAfter(it))) continue;
        const outcome = await serial(it.itemId, () => refreshItem(it));
        if (outcome === 'ok') ok++;
        else failed++;
        if (outcome === 'network') break; // Plaid cannot be reached: the rest would only wait and fail too
      }
      await snapshot({ ok, failed });
    })().finally(() => { refreshing = null; });
    await refreshing;
  }

  function allAccounts() {
    return itemsOf().flatMap((it) => (db.accounts[it.itemId]?.list || []).map((a) => ({ ...a, itemId: it.itemId, institutionName: it.institutionName })));
  }

  // Everything the pages may see: no token, no secret. Details of a transaction that no page uses are
  // left out, to load faster; full (the export of everything) has them.
  const forPage = ({ website, payment_channel, counterparties, unofficial_currency_code: other, ...t }) => (other ? { ...t, unofficial_currency_code: other } : t);
  function state({ full = false } = {}) {
    const accounts = allAccounts();
    const known = new Set(accounts.map((a) => a.account_id));
    const liabilities = { credit: [], student: [], mortgage: [] };
    const securities = {};
    const holdings = [];
    for (const it of itemsOf()) {
      const l = db.liabilities[it.itemId];
      if (l) for (const k of Object.keys(liabilities)) liabilities[k].push(...(l[k] || []).filter((x) => known.has(x.account_id)));
      const h = db.holdings[it.itemId];
      if (h) {
        Object.assign(securities, h.securities);
        holdings.push(...h.holdings.filter((x) => known.has(x.account_id)).map((x) => ({ ...x, itemId: it.itemId })));
      }
    }
    return {
      stamp: stamp(),
      configured,
      why,
      env: host ? env : null,
      limit: ITEM_LIMIT,
      created: db.items.created,
      items: itemsOf().map((it) => ({
        itemId: it.itemId, institutionId: it.institutionId, institutionName: it.institutionName, logo: it.logo || null, color: it.color || null, url: it.url || null,
        createdAt: it.createdAt, lastRefresh: it.lastRefresh || null, lastTried: it.lastTried || null, error: it.error || null, gone: Boolean(it.gone),
        consentExpiration: it.consentExpiration || null, transactions: db.transactions[it.itemId]?.status || null,
        cardholders: (db.transactions[it.itemId]?.fields || 1) >= TX_FIELDS, investments: it.investments || null, liabilities: it.liabilities || null,
        accounts: (db.accounts[it.itemId]?.list || []).length,
      })),
      accounts,
      transactions: itemsOf().flatMap((it) => Object.values(db.transactions[it.itemId]?.byId || {}).filter((t) => known.has(t.account_id)).map((t) => ({ ...(full ? t : forPage(t)), itemId: it.itemId }))),
      holdings,
      securities,
      liabilities,
      networth: Object.entries(db.networth).map(([date, s]) => ({ date, ...s })).sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  // What the connect page needs, and nothing more: whether Plaid is set up, how many connections are
  // used, and the names of those there are (so one is not added twice). No balances, no tokens.
  function status() {
    return {
      configured,
      why,
      env: host ? env : null,
      limit: ITEM_LIMIT,
      created: db.items.created,
      items: itemsOf().map((it) => ({ itemId: it.itemId, institutionName: it.institutionName })),
    };
  }

  // ------------------------------------------------------------ Link

  async function linkToken({ itemId = null, accounts = false } = {}) {
    await open();
    const base = { client_name: 'Portfolio Tracker', language: 'en', country_codes: ['US'], user: { client_user_id: LINK_USER } };
    let body;
    if (itemId) {
      // update mode: the same Item and token, nothing new is billed or counted (ITEM-003). A product
      // Plaid refused for want of consent is asked for again in the same session (TXN-020, INV-013).
      const item = findItem(itemId);
      const consent = ['investments', 'liabilities'].filter((p) => item[p]?.state === 'consent');
      body = { ...base, access_token: await tokenOf(item), ...(accounts ? { update: { account_selection_enabled: true } } : {}), ...(consent.length ? { additional_consented_products: consent } : {}) };
    } else {
      body = { ...base, products: ['transactions'], additional_consented_products: ['investments', 'liabilities'], transactions: { days_requested: 730 } };
    }
    const data = await plaid('/link/token/create', body);
    return { link_token: data.link_token, expiration: data.expiration, env };
  }

  // A second Item for a login already connected is refused before it is exchanged, so it never
  // gets a token (ITEM-011): same institution, and an account with the same last four and kind.
  // Same institution with no account in common may be a second real login, or the same login with
  // other accounts ticked: it is asked about (sameBank) and goes ahead only when confirmed.
  function duplicateOf(metadata) {
    const inst = metadata?.institution?.institution_id;
    if (!inst) return {};
    const picked = (metadata.accounts || []).map((a) => `${a.mask}:${a.subtype}`);
    const live = itemsOf().filter((it) => it.institutionId === inst && !it.gone);
    const dup = live.find((it) => {
      const have = (db.accounts[it.itemId]?.list || []).map((a) => `${a.mask}:${a.subtype}`);
      return !have.length || !picked.length || picked.some((k) => have.includes(k));
    });
    return { dup: dup || null, sameBank: live[0] || null };
  }

  let exchanging = 0; // sign-ins being saved: the server does not stop in the middle of one

  async function exchange(body) {
    exchanging++;
    try {
      return await exchangeNow(body);
    } finally {
      exchanging--;
    }
  }

  async function exchangeNow(body) {
    await open();
    const publicToken = String(body?.public_token || '');
    if (!/^public-/.test(publicToken)) throw fail(400, 'No public token was sent.');
    const metadata = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
    const { dup, sameBank } = duplicateOf(metadata);
    if (dup) throw Object.assign(fail(409, `${dup.institutionName} is already connected. Use Reconnect or Change accounts on the Accounts page instead: linking it again would use another of your ${ITEM_LIMIT} connections.`), { itemId: dup.itemId, code: 'DUPLICATE', institutionName: dup.institutionName });
    if (sameBank && body.confirm !== true) throw Object.assign(fail(409, `${sameBank.institutionName} is already connected. If these accounts belong to that same login, use Change accounts on the Accounts page instead: adding it again would use another of your ${ITEM_LIMIT} connections. Add it anyway only if it is a different login.`), { itemId: sameBank.itemId, code: 'SAME_INSTITUTION', institutionName: sameBank.institutionName });
    if (env === 'production' && db.items.created >= ITEM_LIMIT) console.log('Linking past the Trial limit: Plaid will refuse it unless the plan was upgraded.');
    // the key first: if it cannot be had, stop before Plaid makes an Item that could not be kept
    await tokenKey();
    const ex = await plaid('/item/public_token/exchange', { public_token: publicToken });
    if (typeof ex.access_token !== 'string' || !ex.access_token || typeof ex.item_id !== 'string' || !ex.item_id) {
      console.log(`Plaid /item/public_token/exchange: the answer had no access_token or item_id, request ${ex.request_id || 'unknown'}`);
      throw fail(502, 'Plaid\'s answer to the sign-in had no connection in it. Try again; if it repeats, check Plaid\'s dashboard for a new Item.');
    }
    const inst = metadata.institution || {};
    const item = {
      itemId: ex.item_id,
      accessToken: await seal(ex.access_token),
      institutionId: text(inst.institution_id, 64),
      institutionName: text(inst.name, 120) || 'Unknown institution',
      linkSessionId: text(metadata.link_session_id, 120),
      linkedAccounts: (metadata.accounts || []).map((a) => ({ name: text(a.name, 120), mask: text(a.mask, 8), type: text(a.type, 40), subtype: text(a.subtype, 40) })),
      createdAt: new Date().toISOString(),
      error: null,
    };
    // kept before anything else happens: the token must not be lost (GUIDE-015)
    db.items.list.push(item);
    db.items.created += 1;
    await save('items');
    // the first screen needs the bank's name and the accounts; the rest comes with the next refresh (ITEM-014)
    let read = false;
    await serial(item.itemId, async () => {
      await readInstitution(item);
      try { await readAccounts(item); read = true; } catch (err) { item.error = errorOf(err); }
      await save('items');
    });
    await snapshot({ ok: read ? 1 : 0, failed: read ? 0 : 1 });
    // only the connect page asks this, so the answer holds no balances (the app reads them itself)
    return { itemId: item.itemId, institutionName: item.institutionName, accounts: (db.accounts[item.itemId]?.list || []).length };
  }

  // Disconnect: Plaid stops reading the login, then this app forgets it (ITEM-005).
  async function disconnect(itemId) {
    await open();
    const item = findItem(itemId);
    let localOnly = false;
    await serial(itemId, async () => {
      // a token that cannot be opened cannot be removed at Plaid: the local copy goes anyway, and
      // the page says it must be removed at Plaid's dashboard (it is billed until then)
      const token = await reveal(item).catch(() => null);
      if (token) {
        try {
          await plaid('/item/remove', { access_token: token });
        } catch (err) {
          if (err.code !== 'ITEM_NOT_FOUND') throw err;
        }
      } else {
        localOnly = true;
        console.log(`Disconnect ${itemId}: its token could not be opened, so only the local copy was removed.`);
      }
      db.items.list = itemsOf().filter((x) => x.itemId !== itemId);
      for (const k of ['accounts', 'transactions', 'holdings', 'liabilities']) delete db[k][itemId];
      await save('items', 'accounts', 'transactions', 'holdings', 'liabilities');
    });
    if (allAccounts().length) await snapshot({ rewrite: true });
    else { delete db.networth[localDay()]; await save('networth'); }
    return localOnly ? { ...state(), localOnly: true } : state();
  }

  async function linkEvent(body) {
    await open();
    const b = body && typeof body === 'object' ? body : {};
    const m = b.metadata && typeof b.metadata === 'object' ? b.metadata : {};
    db.events.push({
      at: new Date().toISOString(),
      kind: text(b.kind, 20),
      itemId: text(b.itemId, 64),
      event: text(b.event, 60),
      link_session_id: text(m.link_session_id, 120),
      request_id: text(m.request_id, 120),
      institution_id: text(m.institution_id || m.institution?.institution_id, 64),
      institution_name: text(m.institution_name || m.institution?.name, 120),
      view_name: text(m.view_name, 60),
      exit_status: text(m.exit_status || m.status, 60),
      error_type: text(b.error?.error_type || m.error_type, 60),
      error_code: text(b.error?.error_code || m.error_code, 80),
    });
    if (db.events.length > 300) db.events.splice(0, db.events.length - 300);
    await save('events');
    return { ok: true };
  }

  // ------------------------------------------------------------ the routes

  async function handle(req, res, url, { readJson, send }) {
    const [, area, name, id, sub] = url.pathname.split('/').filter(Boolean); // ['api', 'plaid'|'finance', name, id, sub]
    await open();
    if (area === 'finance') {
      if (!name && req.method === 'GET') return send(res, 200, state());
      if (name === 'refresh' && req.method === 'POST') {
        const b = await readJson(req);
        if (typeof b?.itemId === 'string') {
          const read = await readNow(b.itemId);
          // brief: the connect page's ask, answered without the accounts' figures
          return send(res, 200, b.brief === true ? { ...status(), read } : state());
        }
        await refresh({ force: b?.force === true });
        return send(res, 200, b?.have && b.have === stamp() ? { same: true } : state());
      }
      if (name === 'export' && req.method === 'GET') {
        const what = url.searchParams.get('what') || 'all';
        const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
        const day = localDay();
        if (what !== 'all' && !EXPORTS.includes(what)) throw fail(400, `what must be one of ${EXPORTS.join(', ')} or all`);
        const { stamp: _, ...data } = state({ full: true });
        if (what === 'all' || format === 'json') {
          const body = what === 'all' ? { app: 'gold-stack', env: data.env, exportedAt: new Date().toISOString(), ...data } : { app: 'gold-stack', what, exportedAt: new Date().toISOString(), rows: exportTable(what, data).rows };
          return send(res, 200, JSON.stringify(body, null, 2), { 'content-disposition': `attachment; filename="portfolio-tracker-${what}-${day}.json"` });
        }
        const { columns, rows } = exportTable(what, data);
        return send(res, 200, toCsv(columns, rows), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="portfolio-tracker-${what}-${day}.csv"` });
      }
    }
    if (area === 'plaid') {
      if (name === 'status' && !id && req.method === 'GET') return send(res, 200, status());
      if (name === 'link-token' && req.method === 'POST') {
        const b = await readJson(req);
        return send(res, 200, await linkToken({ itemId: typeof b?.itemId === 'string' ? b.itemId : null, accounts: b?.accounts === true }));
      }
      if (name === 'exchange' && req.method === 'POST') {
        try {
          return send(res, 201, await exchange(await readJson(req)));
        } catch (err) {
          // code: 'DUPLICATE' (that login is connected) or 'SAME_INSTITUTION' (re-send with confirm: true to add it anyway)
          if (err.status === 409) return send(res, 409, { error: err.message, itemId: err.itemId, code: err.code, institutionName: err.institutionName });
          throw err;
        }
      }
      if (name === 'link-event' && req.method === 'POST') return send(res, 200, await linkEvent(await readJson(req)));
      if (name === 'items' && id && !sub && req.method === 'DELETE') return send(res, 200, await disconnect(id));
    }
    throw fail(404, 'not found');
  }

  return { handle, busy: () => Boolean(refreshing) || queues.size > 0 || exchanging > 0 };
}
