// What you type in for the savings rates on Net worth: pre-tax income and what you put in
// your 401(k). In DATA_DIR/income.json, apart from the settings, readable by this user only.
// Mounted by server.mjs at /api/income: GET, and PUT { income, contribution, basis, match, split }.
// split is where the take-home pay goes: [{ accountId, percent, role: 'saved' | 'spending' }], adding up
// to 100, or null until you have said. match is the employer's 401(k) match
// as a percent of pay, if given; asOf is the day the income was last typed in or kept (keep: true),
// which paychecks are compared from. was is { income, on }: the income before the last change of pay and
// the day it changed, or null (payLevel() in shared/paychecks.js).
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BASES, preTaxRate } from './shared/income.js';
import { addsUp } from './shared/paychecks.js';
import { readJsonFile, writeSafely, inTurn, setAside } from './files.mjs';

export function createIncome({ dataDir, fail, localDay }) {
  const file = path.join(dataDir, 'income.json');
  const serial = inTurn();

  // Blank is null. The reasons name the field, never what was typed.
  function clean(b) {
    const x = b && typeof b === 'object' ? b : {};
    const num = (v, most, what) => {
      if (v == null || v === '') return null;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > most) throw fail(400, `The ${what} is not a number this can use.`);
      return v;
    };
    const basis = String(x.basis ?? 'percent');
    if (!Object.hasOwn(BASES, basis)) throw fail(400, `The contribution must be one of ${Object.keys(BASES).join(', ')}.`);
    const out = { income: num(x.income, 1e9, 'pre-tax income') || null, contribution: num(x.contribution, basis === 'percent' ? 100 : 1e9, '401(k) contribution'), basis, match: num(x.match, 100, 'employer match') };
    out.split = null;
    if (x.split != null) {
      const ok = Array.isArray(x.split) && x.split.length <= 50 && x.split.every((r) => /^[\w-]{1,100}$/.test(r?.accountId) && typeof r.percent === 'number' && r.percent > 0 && r.percent <= 100 && ['saved', 'spending'].includes(r.role));
      if (!ok || new Set(x.split.map((r) => r.accountId)).size !== x.split.length) throw fail(400, 'Each account needs a percent and what it is for, once.');
      if (x.split.length) {
        if (!addsUp(x.split)) throw fail(400, 'The percents must add up to 100.');
        out.split = x.split.map(({ accountId, percent, role }) => ({ accountId, percent, role }));
      }
    }
    out.was = x.was && num(x.was.income, 1e9, 'income before') && /^\d{4}-\d{2}-\d{2}$/.test(x.was.on) ? { income: x.was.income, on: x.was.on } : null;
    if (preTaxRate(out) > 1) throw fail(400, 'The 401(k) contribution comes to more than the income.');
    return out;
  }

  async function read() {
    const kept = await readJsonFile(file, 'income');
    if (!kept) return { ...clean({}), asOf: null };
    // a file from before asOf was kept: the day it was written
    return { ...clean(kept), asOf: kept.asOf || localDay((await fsp.stat(file)).mtime) };
  }

  async function handle(req, res, { readJson, send }) {
    if (req.method === 'GET') return send(res, 200, await read());
    if (req.method === 'PUT') {
      const body = await readJson(req), x = clean(body);
      await serial(async () => {
        // one that cannot be read is set aside, and what was typed now takes its place
        const old = await read().catch(async (err) => { if (err.code === 'DAMAGED') await setAside(file); return null; });
        x.asOf = old?.asOf && old.income === x.income && !body.keep ? old.asOf : localDay();
        await fsp.mkdir(dataDir, { recursive: true });
        await writeSafely(file, JSON.stringify(x, null, 2));
      });
      return send(res, 200, x);
    }
    throw fail(404, 'not found');
  }

  return { handle };
}
