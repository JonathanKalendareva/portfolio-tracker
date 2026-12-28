// Portfolio Tracker (formerly Gold Stack): a local, single-user tracker of gold, banks and brokerages.
// No dependencies. Serves the app's pages, keeps the inventory in data/stack.json
// and fetches spot prices. Listens on this machine only.
//
//   node server.mjs            start on http://127.0.0.1:7979
//   PORT=8000 node server.mjs  another port
//   DATA_DIR=/path node ...    another data folder (used by the tests)
//   AUTO_STOP=1 node ...       stop by itself once no page of the app is open (the launchers set this)
//
// The bank and brokerage side (Plaid) is plaid.mjs; its keys are read from .env in this folder,
// which the Plaid CLI writes. A variable already set in the shell wins over .env.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream';
import { createPlaid } from './plaid.mjs';
import { createSubscriptions } from './subscriptions.mjs';
import { createIncome } from './income.mjs';
import { writeSafely, readJsonFile, inTurn, setAside, dailyCopies } from './files.mjs';
import { compute, OZ_PER, FORM_KEYS } from './shared/core.js';
import { localDay, realDay } from './shared/common.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// PLAID_ENV_FILE picks another file: tests use .env.sandbox (Sandbox keys kept apart from the
// production ones in .env), so they never run on the real keys.
const ENV_FILE = process.env.PLAID_ENV_FILE ? path.resolve(ROOT, process.env.PLAID_ENV_FILE) : path.join(ROOT, '.env');
try {
  process.loadEnvFile(ENV_FILE);
} catch (err) {
  if (err.code !== 'ENOENT') console.log(`Could not read ${path.basename(ENV_FILE)}: Plaid stays off until it can be read.`);
}
const PORT = Number(process.env.PORT || 7979);
const HOST = '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const STACK_FILE = path.join(DATA_DIR, 'stack.json');
const SPOT_FILE = path.join(DATA_DIR, 'spot-cache.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'spot-history.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const SPOT_TTL_MS = 60_000;
const AUTO_STOP = process.env.AUTO_STOP === '1';
const STOP_AFTER_MS = 10_000; // how long after the last page closes: long enough for a reload
const STOP_UNOPENED_MS = 60_000; // how long to wait for a first page after starting
const PAGE_GONE_MS = 90_000; // a page not heard from this long is taken as closed (hidden tabs ping once a minute at most)

// A page may load and talk to this server only: nothing it runs can send the
// inventory anywhere else. Scripts come from files only: no inline script runs.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

// The one page that runs Plaid's own script (Link, loaded from Plaid's CDN): /ui/connect/. It shows
// no balances and no gold, so Plaid's script never runs beside them; every other page keeps CSP above.
const PLAID_API = String(process.env.PLAID_ENV || '').trim().toLowerCase() === 'production' ? 'https://production.plaid.com' : 'https://sandbox.plaid.com';
const CONNECT_CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.plaid.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' https://cdn.plaid.com ${PLAID_API}`,
  'frame-src https://cdn.plaid.com',
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

const SYMBOLS = { gold: 'XAU', silver: 'XAG', platinum: 'XPT', palladium: 'XPD' };
const METALS = Object.keys(SYMBOLS);
const HOME = '/ui/wada/'; // the app: the one design
const THEMES = ['auto', 'light', 'dark'];
const MOTIONS = ['none', 'lively', 'bold'];
const CHANGE_DAYS = [1, 7, 30]; // how far back the dashboard's change line can look

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- inventory

async function readStack() {
  const stack = (await readJsonFile(STACK_FILE, 'purchases')) || { version: 1, items: [] };
  if (!Array.isArray(stack.items)) stack.items = [];
  return stack;
}

// Every write goes to a temp file of its own first, and the day's first write keeps a
// copy of what was there before in data/backups/. Called only inside changeStack().
async function writeStack(stack) {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const day = localDay();
  const backup = path.join(BACKUP_DIR, `stack-${day}.json`);
  if (fs.existsSync(STACK_FILE) && !fs.existsSync(backup)) {
    await fsp.copyFile(STACK_FILE, backup);
    await fsp.chmod(backup, 0o600);
  }
  stack.version = 1;
  stack.updatedAt = new Date().toISOString();
  await writeSafely(STACK_FILE, JSON.stringify(stack, null, 2));
}

// Every change to the inventory reads, changes and writes stack.json before the next one starts,
// so two saves at once cannot undo each other. fn gets the stack as it is on disk now.
const stackTurn = inTurn();
let stackPending = 0; // changes queued or running: the server does not stop in the middle of one
function changeStack(fn) {
  stackPending++;
  return stackTurn(async () => {
    try {
      return await fn(await readStack());
    } finally {
      stackPending--;
    }
  });
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// A request body that must be a JSON object (not null, not a list).
function objectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'Send a JSON object.');
  return body;
}

function num(value, name, { min = 0, exclusive = false } = {}) {
  const n = typeof value === 'string' ? Number(value.replace(/[$,\s]/g, '')) : Number(value);
  if (!Number.isFinite(n) || n < min || (exclusive && n === min)) {
    throw fail(400, `${name} must be a number ${exclusive ? 'above' : 'of at least'} ${min}`);
  }
  return n;
}

function text(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

// Turns whatever a UI sends into a clean item. `prev` is the item being edited.
function cleanItem(input, prev = {}) {
  const src = { ...prev, ...input };
  const name = text(src.name);
  if (!name) throw fail(400, 'name is required');
  // left out: gold and ounces, as before; named but not known: refused, never guessed
  const given = (v) => v != null && v !== '';
  if (given(src.metal) && !METALS.includes(src.metal)) throw fail(400, `metal must be one of ${METALS.join(', ')}`);
  const metal = given(src.metal) ? src.metal : 'gold';
  const form = FORM_KEYS.includes(src.form) ? src.form : 'other';
  if (given(src.weightUnit) && !Object.hasOwn(OZ_PER, src.weightUnit)) throw fail(400, `weightUnit must be one of ${Object.keys(OZ_PER).join(', ')}`);
  const weightUnit = given(src.weightUnit) ? src.weightUnit : 'oz';
  const weight = num(src.weight, 'weight', { exclusive: true });
  const qty = num(src.qty ?? 1, 'qty', { exclusive: true });
  // a gift: nothing was paid and there is no purchase day to measure from, so no cost, no date
  // and no purchase-day spot; it is held and counts in the melt value
  const gift = src.gift === true || src.gift === 'true';
  const costPerUnit = gift ? 0 : num(src.costPerUnit ?? 0, 'costPerUnit');
  let date = gift ? undefined : localDay(); // a purchase sent without a day is stamped with today
  if (!gift && given(src.date)) {
    if (!realDay(src.date)) throw fail(400, `${src.date} is not a date on the calendar`);
    if (src.date > date) throw fail(400, 'The purchase date cannot be after today.');
    date = src.date;
  }
  const year = Number(src.year);
  return {
    id: prev.id || crypto.randomUUID(),
    name,
    metal,
    form,
    qty,
    weight,
    weightUnit,
    unitOz: weight * OZ_PER[weightUnit], // fine troy ounces in one piece
    costPerUnit,
    date, // undefined for a gift: left out of the saved file
    gift,
    dealer: text(src.dealer, 80),
    mint: text(src.mint, 80),
    storage: text(src.storage, 80), // where it is kept
    serial: text(src.serial, 80), // a bar's serial number
    sealed: src.sealed === true || src.sealed === 'true', // a bar still sealed in its assay card
    year: Number.isInteger(year) && year >= 1 && year <= new Date().getFullYear() + 1 ? year : null, // the year on a coin
    notes: text(src.notes, 500),
    spotAtPurchase: null, // spot per ounce on the day it was bought, and where that came from:
    spotAtPurchaseSource: null, // 'history' | 'live' | 'manual'. Both are filled in by settleSpot
    createdAt: prev.createdAt || new Date().toISOString(),
  };
}

// What is remembered between visits:
//   palette  the colour combination, by its number in Sanzo Wada's dictionary (1 to 348), or null
//   theme    'auto' (follow the system) | 'light' | 'dark'
//   gainLoss 'colour' (green and red, with an arrow and a sign) | 'plain' (the arrow and sign only)
//   motion   'none' (still) | 'lively' | 'bold'
//   marks    the pair of colours Allocation's marks take: 'own' (the combination's), or a pair's id
//            in ui/wada/palettes.js (PAIRS), which decides what an id it does not know means
//   order    how the Accounts page is arranged: { items: [itemId...], accounts: [account_id...] }
//   budget   the budgets on Spending: { payer, card (account_ids), day (the statement's, when the bank sends none),
//            extra: the same three for the second card and the name typed for its budget, or null }
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => /^[\w-]{1,100}$/.test(x)))].slice(0, 1000);
const cardPair = (p) => ({ payer: ids([p?.payer])[0] || null, card: ids([p?.card])[0] || null, day: Number.isInteger(p?.day) && p.day >= 1 && p.day <= 31 ? p.day : null });
function cleanSettings(s = {}) {
  const palette = Number(s.palette);
  return {
    palette: Number.isInteger(palette) && palette >= 1 && palette <= 348 ? palette : null,
    theme: THEMES.includes(s.theme) ? s.theme : 'auto',
    gainLoss: s.gainLoss === 'plain' ? 'plain' : 'colour',
    motion: MOTIONS.includes(s.motion) ? s.motion : 'none',
    marks: /^[a-z-]{1,40}$/.test(s.marks || '') ? s.marks : 'own',
    order: { items: ids(s.order?.items), accounts: ids(s.order?.accounts) },
    budget: { ...cardPair(s.budget), extra: s.budget?.extra?.payer && s.budget.extra.card ? { ...cardPair(s.budget.extra), name: typeof s.budget.extra.name === 'string' ? s.budget.extra.name.trim().slice(0, 40) : '' } : null },
  };
}

// Reads and saves take turns (settingsTurn), so two saves at once keep both. A damaged file is moved
// aside rather than written over, and the settings start again from the defaults.
const settingsTurn = inTurn();
async function readSettings() {
  try {
    return cleanSettings(await readJsonFile(SETTINGS_FILE, 'settings'));
  } catch (err) {
    if (err.code !== 'DAMAGED') throw err;
    console.log(`The settings file was damaged. It is kept as ${path.basename(await setAside(SETTINGS_FILE))}, and the settings start again from the defaults.`);
    return cleanSettings();
  }
}

// ---------------------------------------------------------------- spot price

let spotMemo = null; // { fetchedAt, prices: { gold: { price, updatedAt } } }
let spotInFlight = null;

async function fetchSymbol(symbol) {
  const res = await fetch(`https://api.gold-api.com/price/${symbol}`, {
    signal: AbortSignal.timeout(8000),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`gold-api.com answered ${res.status} for ${symbol}`);
  const body = await res.json();
  if (!Number.isFinite(body.price) || body.price <= 0) throw new Error(`no price for ${symbol}`);
  return { price: body.price, updatedAt: body.updatedAt || new Date().toISOString() };
}

async function refreshSpot() {
  const entries = await Promise.allSettled(METALS.map((m) => fetchSymbol(SYMBOLS[m])));
  const prices = { ...(spotMemo?.prices || {}) };
  let got = 0;
  entries.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      prices[METALS[i]] = r.value;
      got++;
    }
  });
  if (!got) throw entries[0].reason;
  spotMemo = { fetchedAt: Date.now(), prices };
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(SPOT_FILE, JSON.stringify(spotMemo, null, 2));
  return spotMemo;
}

async function getSpot(force) {
  if (!spotMemo) {
    try {
      spotMemo = JSON.parse(await fsp.readFile(SPOT_FILE, 'utf8'));
    } catch {
      /* no cache yet */
    }
  }
  const fresh = spotMemo && Date.now() - spotMemo.fetchedAt < SPOT_TTL_MS;
  let error = null;
  if (force || !fresh) {
    try {
      spotInFlight ||= refreshSpot().finally(() => (spotInFlight = null));
      await spotInFlight;
    } catch (err) {
      error = err.message || String(err);
    }
  }
  if (!spotMemo) throw fail(502, `No spot price available: ${error}`);
  return {
    prices: spotMemo.prices,
    fetchedAt: new Date(spotMemo.fetchedAt).toISOString(),
    source: 'gold-api.com',
    currency: 'USD',
    stale: Boolean(error), // true: the fetch failed and these are the last known prices
    error,
  };
}

// ---------------------------------------------------------------- the price on a past day

// A purchase is measured against the spot price on the day it was made. Past days come from the
// Currency API's daily files (github.com/fawazahmed0/exchange-api: free, no key, one file for every
// calendar day since 2024-03-02). A request names a date and a metal and nothing else, and each
// answer is kept in data/spot-history.json so a day is asked for once.
const DAY_SYMBOL = { gold: 'xau', silver: 'xag', platinum: 'xpt', palladium: 'xpd' };
const dayUrls = (sym, date) => [
  `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${sym}.min.json`,
  `https://${date}.currency-api.pages.dev/v1/currencies/${sym}.min.json`,
];
let historyMemo = null; // { gold: { 'YYYY-MM-DD': price }, ... }
const missed = new Map(); // 'gold:YYYY-MM-DD' -> when a lookup last found the source has no such day
let offlineUntil = 0; // after the source could not be reached, wait before trying again

async function readHistory() {
  if (!historyMemo) {
    try {
      historyMemo = JSON.parse(await fsp.readFile(HISTORY_FILE, 'utf8'));
    } catch {
      historyMemo = {};
    }
  }
  return historyMemo;
}

const positive = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function shiftDay(date, by) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10);
}

// One day's price from the source: a number; null when the source has no file for that day;
// and it throws when the source could not be reached at all.
async function fetchDay(metal, date) {
  const sym = DAY_SYMBOL[metal];
  let absent = false;
  let unreachable = null;
  for (const url of dayUrls(sym, date)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
      if (res.status === 404) {
        absent = true;
        continue;
      }
      if (!res.ok) throw new Error(`the price history answered ${res.status}`);
      const price = positive((await res.json())?.[sym]?.usd);
      if (price) return price;
      absent = true;
    } catch (err) {
      unreachable = err;
    }
  }
  if (!absent && unreachable) throw unreachable;
  return null;
}

// Written whole to a side file, then moved into place, so two saves at once cannot mix.
let historySaving = Promise.resolve();
function saveHistory() {
  historySaving = historySaving.catch(() => {}).then(async () => {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${HISTORY_FILE}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(historyMemo || {}, null, 2));
    await fsp.rename(tmp, HISTORY_FILE);
  });
  return historySaving;
}

// Past prices for drawing net worth on the days before the app kept a figure a day: one day a
// week from `to` back to `from`, plus any day in between already kept. Each day is asked for once,
// six at a time, and kept with the purchase days' prices. Answers { 'YYYY-MM-DD': price }.
const pastRuns = new Map();
const PAST_FROM = '2024-03-02'; // the source's first day
async function pastSpots(metal, from, to) {
  const key = `${metal}:${from}:${to}`;
  if (pastRuns.has(key)) return pastRuns.get(key);
  const run = (async () => {
    const history = await readHistory();
    const want = [];
    let d = to;
    while ((Date.parse(d) / 86400_000) % 7) d = shiftDay(d, -1); // every seventh day since 1970, so the days asked stay the same
    for (; d >= from && d >= PAST_FROM; d = shiftDay(d, -7)) want.push(d);
    const missing = want.filter((d) => !positive(history[metal]?.[d]) && Date.now() - (missed.get(`${metal}:${d}`) || 0) > 3600_000);
    let found = 0;
    for (let i = 0; i < missing.length && Date.now() >= offlineUntil; i += 6) {
      await Promise.all(missing.slice(i, i + 6).map(async (d) => {
        try {
          for (let back = 0; back <= 4; back++) {
            const price = await fetchDay(metal, shiftDay(d, -back));
            if (!price) continue;
            (history[metal] ||= {})[d] = price;
            found += 1;
            return;
          }
          missed.set(`${metal}:${d}`, Date.now());
        } catch {
          offlineUntil = Date.now() + 120_000;
        }
      }));
    }
    if (found) await saveHistory();
    return Object.fromEntries(Object.entries(history[metal] || {}).filter(([d, v]) => d >= from && d <= to && positive(v)));
  })().finally(() => pastRuns.delete(key));
  pastRuns.set(key, run);
  return run;
}

// The spot price of a metal on a day: { price, source } or null when it cannot be had.
async function spotOn(metal, date) {
  if (!Object.hasOwn(DAY_SYMBOL, metal) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  if (date < PAST_FROM) return null; // the source has no file that old: asking costs ten lookups that can only fail
  if (date >= localDay()) {
    // bought today: the price right now. Last known prices (the fetch failed) are not today's:
    // no price then, and the backfill fills it in once the source answers again.
    const spot = await getSpot(false).catch(() => null);
    const live = spot && !spot.stale ? spot.prices?.[metal]?.price : null;
    return positive(live) ? { price: live, source: 'live' } : null;
  }
  const history = await readHistory();
  const known = positive(history[metal]?.[date]);
  if (known) return { price: known, source: 'history' };
  const key = `${metal}:${date}`;
  if (Date.now() < offlineUntil || Date.now() - (missed.get(key) || 0) < 3600_000) return null;
  try {
    for (let back = 0; back <= 4; back++) {
      // that day, or the nearest day before it that the source has
      const price = await fetchDay(metal, shiftDay(date, -back));
      if (!price) continue;
      (history[metal] ||= {})[date] = price;
      await saveHistory();
      return { price, source: 'history' };
    }
    missed.set(key, Date.now()); // the source does not go back that far
  } catch {
    offlineUntil = Date.now() + 120_000;
  }
  return null;
}

// Gives an item its purchase-day spot price: the one sent with it (typed by hand, or carried in a
// backup), else the one it already had for the same day and metal, else a fresh lookup.
// input.spotAtPurchaseSource 'auto' asks for a fresh lookup whatever was there.
async function settleSpot(item, input = {}, prev = null) {
  // a gift has no purchase day, so no price to look up
  if (item.gift) return Object.assign(item, { spotAtPurchase: null, spotAtPurchaseSource: null });
  const sent = positive(input.spotAtPurchase);
  const how = input.spotAtPurchaseSource;
  if (sent && ['manual', 'history', 'live'].includes(how)) {
    return Object.assign(item, { spotAtPurchase: sent, spotAtPurchaseSource: how });
  }
  const had = prev && positive(prev.spotAtPurchase);
  if (had && how !== 'auto' && (prev.spotAtPurchaseSource === 'manual' || (prev.date === item.date && prev.metal === item.metal))) {
    return Object.assign(item, { spotAtPurchase: had, spotAtPurchaseSource: prev.spotAtPurchaseSource || 'history' });
  }
  const got = await spotOn(item.metal, item.date);
  return Object.assign(item, { spotAtPurchase: got ? got.price : null, spotAtPurchaseSource: got ? got.source : null });
}

// Purchases from before this was kept, or saved while offline, get their price now. Runs in the
// background after a page reads the inventory: the lookups first, then, in the queue, the stack is
// read again and only those purchases (by id, still unpriced, same metal and day) get their price.
let backfilling = null;
function backfillSpot(items) {
  backfilling ||= (async () => {
    const found = new Map(); // id -> { metal, date, price, source }
    for (const it of items) {
      if (it.gift || !it.date || positive(it.spotAtPurchase) || Date.now() < offlineUntil) continue; // a gift has no day to price
      const got = await spotOn(it.metal, it.date);
      if (got) found.set(it.id, { metal: it.metal, date: it.date, ...got });
    }
    if (!found.size) return;
    await changeStack(async (stack) => {
      let changed = false;
      for (const it of stack.items) {
        const got = found.get(it.id);
        if (!got || it.gift || positive(it.spotAtPurchase) || it.metal !== got.metal || it.date !== got.date) continue;
        it.spotAtPurchase = got.price;
        it.spotAtPurchaseSource = got.source;
        changed = true;
      }
      if (changed) await writeStack(stack);
    });
  })()
    .catch((err) => console.error('Filling in purchase-day prices failed:', err))
    .finally(() => (backfilling = null));
  return backfilling;
}

// ---------------------------------------------------------------- banks and brokerages

// The gold stack's melt value now, for the day's net-worth snapshot. null when it cannot be known
// in full (a metal held with no spot price): the snapshot then keeps the last gold figure.
async function goldMelt() {
  const stack = await readStack();
  if (!stack.items.length) return 0;
  const { totals } = compute(stack.items, await getSpot(false));
  return (totals?.unpriced || 0) > 0 ? null : totals.melt;
}

const plaid = createPlaid({ dataDir: DATA_DIR, fail, localDay, goldMelt });
const subs = createSubscriptions({ dataDir: DATA_DIR, fail, localDay });
const pay = createIncome({ dataDir: DATA_DIR, fail, localDay });

// ---------------------------------------------------------------- stopping when nobody is looking

// Every open page of the app says it is there with POST /api/alive { page } when it loads and every
// 15 seconds, and { page, bye: true } when it closes. (A held connection per page, as before, used
// up the browser's six connections to this server: a sixth tab froze them all.) With AUTO_STOP the
// server stops 10 seconds after the last page said goodbye, 60 seconds after starting if no page
// ever came, and takes a page it has not heard from for 90 seconds as closed (a hidden tab's timers
// may run only once a minute). A reload says goodbye and hello again well inside the wait.
const pages = new Map(); // page -> when it was last heard from
const startedAt = Date.now();
let everSeen = false;
let lastGone = 0; // when the last page went
let inFlight = 0; // requests being answered

function heard(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.page !== 'string' || !b.page || b.page.length > 64) throw fail(400, 'Send { page } with a name of at most 64 characters.');
  if (b.bye === true) {
    if (pages.delete(b.page)) lastGone = Date.now();
  } else {
    pages.set(b.page, Date.now());
    everSeen = true;
  }
}

function nobodyLooking(now) {
  for (const [page, at] of pages) {
    if (now - at > PAGE_GONE_MS) {
      pages.delete(page);
      lastGone = Math.max(lastGone, at + PAGE_GONE_MS);
    }
  }
  if (pages.size) return false;
  return everSeen ? now - lastGone >= STOP_AFTER_MS : now - startedAt >= STOP_UNOPENED_MS;
}

if (AUTO_STOP) {
  setInterval(() => {
    if (!nobodyLooking(Date.now())) return;
    // let a read from Plaid, a sign-in, a save or any other answer finish first
    if (plaid.busy() || inFlight > 0 || stackPending > 0 || backfilling) return;
    console.log('No page of Portfolio Tracker is open: stopping.');
    process.exit(0);
  }, 1_000);
}

// ---------------------------------------------------------------- http

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(data);
}

async function readJson(req) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) {
    throw fail(415, 'send JSON');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10 * 1024 * 1024) throw fail(413, 'too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw fail(400, 'that is not valid JSON');
  }
}

// This server holds private data: answer only requests addressed to this
// machine, and only let its own pages change anything.
function guard(req) {
  const allowed = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  if (!allowed.has(req.headers.host)) throw fail(403, 'forbidden host');
  const origin = req.headers.origin;
  if (origin && !allowed.has(origin.replace(/^https?:\/\//, ''))) throw fail(403, 'forbidden origin');
  // another site's <img> or link sends a GET with no Origin: the API answers no other site at all
  const fetchSite = req.headers['sec-fetch-site'];
  if (String(req.url || '').startsWith('/api/') && (fetchSite === 'cross-site' || fetchSite === 'same-site')) throw fail(403, 'forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') throw fail(403, 'forbidden');
  }
}

// The first request of a day waits for that day's copies (files.mjs), so they are made before
// anything changes the files.
let copied = { day: null, done: null };
function todaysCopies() {
  const day = localDay();
  if (copied.day !== day) copied = { day, done: dailyCopies(DATA_DIR, day) };
  return copied.done;
}

async function api(req, res, url) {
  await todaysCopies();
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'items', id]
  const [, resource, rawId] = parts;
  let id = rawId;
  if (resource === 'items' && rawId) {
    try {
      id = decodeURIComponent(rawId); // an imported id may hold a space, # or a letter like ü
    } catch {
      throw fail(400, 'That item id is not a valid address.');
    }
  }

  if (resource === 'alive') {
    if (req.method === 'POST') {
      heard(await readJson(req));
      res.writeHead(204, { 'cache-control': 'no-store' });
      return res.end();
    }
    // the held connection of older pages is gone: a reload brings the page that pings
    throw fail(410, 'This page is older than the server: reload it.');
  }

  // banks and brokerages: plaid.mjs
  if (resource === 'plaid' || resource === 'finance') return plaid.handle(req, res, url, { readJson, send });
  // subscriptions and bills kept by hand: subscriptions.mjs
  if (resource === 'subscriptions') return subs.handle(req, res, url, { readJson, send });
  // pre-tax income and 401(k) contribution, typed in: income.mjs
  if (resource === 'income' && parts.length === 2) return pay.handle(req, res, { readJson, send });

  if (resource === 'settings') {
    if (req.method === 'GET') return send(res, 200, await settingsTurn(readSettings));
    if (req.method === 'PUT') {
      // only what the request names changes
      const body = await readJson(req);
      return send(res, 200, await settingsTurn(async () => {
        const settings = cleanSettings({ ...(await readSettings()), ...(body && typeof body === 'object' ? body : {}) });
        await fsp.mkdir(DATA_DIR, { recursive: true });
        await writeSafely(SETTINGS_FILE, JSON.stringify(settings, null, 2));
        return settings;
      }));
    }
  }

  if (resource === 'spot' && req.method === 'GET' && parts[2] === 'past') {
    const metal = url.searchParams.get('metal'), from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!Object.hasOwn(DAY_SYMBOL, metal) || !realDay(from) || !realDay(to) || from > to || to > localDay()) throw fail(400, 'Give metal (gold, silver, platinum or palladium) and from and to as YYYY-MM-DD, from before to, to no later than today.');
    if (Date.parse(to) - Date.parse(from) > 800 * 86400_000) throw fail(400, 'At most 800 days at a time.');
    return send(res, 200, { metal, prices: await pastSpots(metal, from, to) });
  }

  if (resource === 'spot' && req.method === 'GET') {
    return send(res, 200, await getSpot(url.searchParams.has('force')));
  }

  // What an ounce of each metal held cost a day, a week and thirty days ago, for the dashboard's
  // change line. The same daily prices as a purchase's day, kept the same way.
  if (resource === 'change' && req.method === 'GET') {
    const stack = await readStack();
    const held = METALS.filter((m) => stack.items.some((it) => it.metal === m));
    const day = localDay();
    const windows = {};
    for (const days of CHANGE_DAYS) {
      const date = shiftDay(day, -days);
      const prices = {};
      for (const m of held) prices[m] = (await spotOn(m, date))?.price ?? null;
      windows[days] = { date, prices };
    }
    return send(res, 200, { day, windows });
  }

  // Price lookups (network) happen before a change is queued; the read, change and write happen
  // in the queue (changeStack), on the stack as it is on disk at that moment.
  if (resource === 'items') {
    if (req.method === 'GET' && !id) {
      // answered from disk at once; missing purchase-day prices are filled in behind it
      const stack = await readStack();
      backfillSpot(stack.items);
      return send(res, 200, { items: stack.items, updatedAt: stack.updatedAt || null });
    }
    if (req.method === 'POST' && !id) {
      const input = objectBody(await readJson(req));
      const item = await settleSpot(cleanItem(input), input);
      await changeStack(async (stack) => {
        stack.items.push(item);
        await writeStack(stack);
      });
      return send(res, 201, item);
    }
    if (req.method === 'PUT' && id) {
      const input = objectBody(await readJson(req));
      const before = (await readStack()).items.find((it) => it.id === id);
      if (!before) throw fail(404, 'no such item');
      await settleSpot(cleanItem(input, before), input, before); // any lookup now, outside the queue
      const item = await changeStack(async (stack) => {
        const index = stack.items.findIndex((it) => it.id === id);
        if (index < 0) throw fail(404, 'no such item');
        // again on the item as it is now: the price just looked up is kept, so this is quick
        const next = await settleSpot(cleanItem(input, stack.items[index]), input, stack.items[index]);
        stack.items[index] = next;
        await writeStack(stack);
        return next;
      });
      return send(res, 200, item);
    }
    if (req.method === 'DELETE' && id) {
      const removed = await changeStack(async (stack) => {
        const index = stack.items.findIndex((it) => it.id === id);
        if (index < 0) throw fail(404, 'no such item');
        const [gone] = stack.items.splice(index, 1);
        await writeStack(stack);
        return gone;
      });
      return send(res, 200, removed);
    }
  }

  // Body: { items: [...], mode: 'replace' | 'merge' }. Merge keeps what is
  // there and adds the rest; replace swaps the whole inventory.
  if (resource === 'import' && req.method === 'POST') {
    const body = objectBody(await readJson(req));
    if (!Array.isArray(body.items)) throw fail(400, 'items must be a list');
    const incoming = [];
    for (const [i, it] of body.items.entries()) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) throw fail(400, `item ${i + 1} is not a purchase`);
      incoming.push(await settleSpot(cleanItem({ ...it, id: undefined }, it.id ? { id: text(it.id, 64) } : {}), it));
    }
    const items = await changeStack(async (stack) => {
      if (body.mode === 'replace') {
        stack.items = incoming;
      } else {
        const have = new Set(stack.items.map((it) => it.id));
        for (const it of incoming) if (!have.has(it.id)) stack.items.push(it);
      }
      await writeStack(stack);
      return stack.items;
    });
    return send(res, 200, { items });
  }

  if (resource === 'export' && req.method === 'GET') {
    const stack = await readStack();
    const day = localDay();
    return send(res, 200, JSON.stringify({ app: 'gold-stack', ...stack, exportedAt: new Date().toISOString() }, null, 2), {
      'content-disposition': `attachment; filename="portfolio-tracker-${day}.json"`,
    });
  }

  throw fail(404, 'not found');
}

async function serveStatic(req, res, url) {
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    throw fail(400, 'That address is not valid.');
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  const inside = file.startsWith(ROOT + path.sep);
  const where = path.relative(ROOT, file).split(path.sep); // the path as it really is, after any ../
  // Only the pages are public; the data folder and the server are not.
  if (!inside || !['ui', 'shared'].includes(where[0])) throw fail(404, 'not found');
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw fail(404, 'not found');
  }
  if (stat.isDirectory()) {
    res.writeHead(302, { location: url.pathname + '/' });
    return res.end();
  }
  // opened before the answer starts, so a file that cannot be read is a 404, not a crash
  let handle;
  try {
    handle = await fsp.open(file, 'r');
  } catch {
    throw fail(404, 'not found');
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': where[0] === 'ui' && where[1] === 'connect' ? CONNECT_CSP : CSP,
    'referrer-policy': 'no-referrer',
  });
  if (req.method === 'HEAD') {
    await handle.close();
    return res.end();
  }
  pipeline(handle.createReadStream(), res, () => {}); // a read error ends this answer only
}

const server = http.createServer(async (req, res) => {
  inFlight++; // counted until the work is done, even if the page went away meanwhile
  try {
    guard(req);
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname === '/' || url.pathname === '/start') {
      // The front door, and the launcher's: both lead to the app.
      res.writeHead(302, { location: HOME, 'cache-control': 'no-store' });
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') await serveStatic(req, res, url);
    else throw fail(405, 'method not allowed');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: err.message || 'error' });
    else res.end();
  } finally {
    inFlight--;
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Portfolio Tracker is already running at http://${HOST}:${PORT}`);
    process.exit(0);
  }
  throw err;
});

// Files from before they were made readable by this user only.
for (const file of [STACK_FILE, SETTINGS_FILE, ...(await fsp.readdir(BACKUP_DIR).catch(() => [])).map((f) => path.join(BACKUP_DIR, f))]) await fsp.chmod(file, 0o600).catch(() => {});

server.listen(PORT, HOST, () => {
  console.log(`Portfolio Tracker is running at http://${HOST}:${PORT}  (Ctrl+C to stop)`);
  console.log(`Inventory: ${STACK_FILE}`);
  if (AUTO_STOP) console.log('It stops by itself once no page of the app is open.');
});
