// Subscriptions and bills kept by hand, in DATA_DIR/subscriptions.json (kept by hand
// rather than through Plaid's paid Recurring Transactions add-on). Mounted by server.mjs at /api/subscriptions:
//   GET    /api/subscriptions                  -> { list, updatedAt }
//   POST   /api/subscriptions                  -> the new entry (201)
//   PUT    /api/subscriptions/:id              -> the changed entry
//   DELETE /api/subscriptions/:id              -> the removed entry (the page's Undo adds it back)
//   GET    /api/subscriptions/export?format=   -> csv (default) or json
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { CADENCES, KINDS, subscriptionRows, subscriptionColumns } from './shared/subscriptions.js';
import { toCsv } from './shared/finance.js';
import { realDay } from './shared/common.js';
import { readJsonFile, writeSafely, inTurn } from './files.mjs';

export function createSubscriptions({ dataDir, fail, localDay }) {
  const file = path.join(dataDir, 'subscriptions.json');
  // each change reads, edits and writes the file before the next one starts
  const serial = inTurn();

  async function read() {
    const data = (await readJsonFile(file, 'subscriptions')) || {};
    return { list: Array.isArray(data.list) ? data.list : [], updatedAt: data.updatedAt || null };
  }

  async function write(data) {
    await fsp.mkdir(dataDir, { recursive: true });
    await writeSafely(file, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), list: data.list }, null, 2));
  }

  // What may be stored: anything else is dropped, anything wrong is refused with a reason.
  function clean(input, old = {}) {
    const b = input && typeof input === 'object' ? input : {};
    const name = String(b.name ?? old.name ?? '').trim().slice(0, 80);
    if (!name) throw fail(400, 'Give it a name.');
    const amount = Number(b.amount ?? old.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e6) throw fail(400, 'The amount must be a number of dollars, 0 or more.');
    const cadence = String(b.cadence ?? old.cadence ?? 'monthly');
    if (!Object.hasOwn(CADENCES, cadence)) throw fail(400, `How often must be one of ${Object.keys(CADENCES).join(', ')}.`);
    const next = String(b.next ?? old.next ?? '');
    if (!realDay(next)) throw fail(400, 'The next charge must be a date.');
    const kind = String(b.kind ?? old.kind ?? 'subscription');
    if (!Object.hasOwn(KINDS, kind)) throw fail(400, 'It must be a subscription or a bill.');
    const note = String(b.note ?? old.note ?? '').trim().slice(0, 200);
    return { id: old.id || crypto.randomUUID(), name, amount: Math.round(amount * 100) / 100, cadence, next, kind, note };
  }

  function handle(req, res, url, helpers) {
    return req.method === 'GET' ? answer(req, res, url, helpers) : serial(() => answer(req, res, url, helpers));
  }

  async function answer(req, res, url, { readJson, send }) {
    const [, , id] = url.pathname.split('/').filter(Boolean); // ['api', 'subscriptions', id]
    const data = await read();
    if (id === 'export' && req.method === 'GET') {
      const day = localDay();
      const { subs, bills } = subscriptionRows(data.list, day);
      const rows = [...subs, ...bills];
      if (url.searchParams.get('format') === 'json') {
        return send(res, 200, JSON.stringify({ app: 'gold-stack', what: 'subscriptions', exportedAt: new Date().toISOString(), rows }, null, 2), { 'content-disposition': `attachment; filename="portfolio-tracker-subscriptions-${day}.json"` });
      }
      return send(res, 200, toCsv(subscriptionColumns(), rows), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="portfolio-tracker-subscriptions-${day}.csv"` });
    }
    if (!id && req.method === 'GET') return send(res, 200, data);
    if (!id && req.method === 'POST') {
      const x = clean(await readJson(req));
      data.list.push(x);
      await write(data);
      return send(res, 201, x);
    }
    const at = data.list.findIndex((x) => x.id === id);
    if (id && at < 0) throw fail(404, 'No such subscription.');
    if (id && req.method === 'PUT') {
      const x = clean(await readJson(req), data.list[at]);
      data.list[at] = x;
      await write(data);
      return send(res, 200, x);
    }
    if (id && req.method === 'DELETE') {
      const [x] = data.list.splice(at, 1);
      await write(data);
      return send(res, 200, x);
    }
    throw fail(404, 'not found');
  }

  return { handle };
}
