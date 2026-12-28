// How the files in the data folder are written, read and copied. Used by server.mjs, plaid.mjs,
// subscriptions.mjs, income.mjs and tools/restore.mjs. Nothing here prints what a file holds.
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Through a temp file of its own, on the disk before it takes the old one's place, readable by this
// user only: a file is always the old one or the new one, never half of one.
export async function writeSafely(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Runs what it is given one after another, so a read-change-write is never cut into by the next.
export function inTurn() {
  let last = Promise.resolve();
  return (fn) => { const run = last.then(fn); last = run.catch(() => {}); return run; };
}

export const isRecord = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

// The JSON in a file, or undefined when there is no file. One that is not JSON, or not of the shape
// asked for, is thrown as DAMAGED in words of its own: JSON.parse's quote the file.
export async function readJsonFile(file, what, fits = isRecord) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const data = JSON.parse(text);
    if (fits(data)) return data;
  } catch { /* below */ }
  throw Object.assign(new Error(`The ${what} file is damaged and cannot be read. It was left as it is. “Putting back a copy” in README.md says how to get an earlier one.`), { status: 500, code: 'DAMAGED' });
}

// Moves a file out of the way under a name of its own beside it: nothing is deleted.
export async function setAside(file, why = 'damaged') {
  const to = `${file}.${why}-${new Date().toISOString().replace(/\D/g, '').slice(0, 17)}`;
  await fsp.rename(file, to);
  return to;
}

// ---------------------------------------------------------------- the daily copies

// What cannot be had again if it is lost, and when a file of it is worth a copy: one that is empty
// is not, so it never pushes a good copy out. (The purchases have their own, made by server.mjs.)
const some = (l) => Array.isArray(l) && l.length > 0;
const KINDS = {
  subscriptions: { file: 'subscriptions.json', good: (x) => some(x.list) },
  income: { file: 'income.json', good: (x) => x.income != null || some(x.split) },
};
for (const env of ['production', 'sandbox']) {
  KINDS[`connections-${env}`] = { file: `plaid-${env}/items.json`, good: (x) => some(x.list) };
  KINDS[`networth-${env}`] = { file: `plaid-${env}/networth.json`, good: (x) => Object.keys(x).some((k) => /^\d{4}-/.test(k)) };
}
const KEEP = 30; // copies of each

const folderOf = (dataDir) => path.join(dataDir, 'backups');
export const fileOf = (dataDir, kind) => (kind === 'stack' ? path.join(dataDir, 'stack.json') : KINDS[kind] ? path.join(dataDir, KINDS[kind].file) : null);
export const copyOf = (dataDir, kind, day) => path.join(folderOf(dataDir), `${kind}-${day}.json`);

async function good(file, kind) {
  try {
    const text = await fsp.readFile(file, 'utf8'), data = JSON.parse(text);
    return isRecord(data) && (kind === 'stack' ? Array.isArray(data.items) : KINDS[kind].good(data)) ? { text, data } : null;
  } catch {
    return null;
  }
}

// { kind: [day, ...] }, newest first.
export async function listCopies(dataDir) {
  const out = {};
  const names = await fsp.readdir(folderOf(dataDir)).catch(() => []);
  for (const name of names) {
    const [, kind, day] = /^(.+)-(\d{4}-\d{2}-\d{2})\.json$/.exec(name) || [];
    if (kind === 'stack' || Object.hasOwn(KINDS, kind || '')) (out[kind] ||= []).push(day);
  }
  for (const days of Object.values(out)) days.sort().reverse();
  return out;
}

// The newest copy that can be read, or null: { text, data, day }.
export async function newestCopy(dataDir, kind) {
  for (const day of (await listCopies(dataDir))[kind] || []) {
    const got = await good(copyOf(dataDir, kind, day), kind);
    if (got) return { ...got, day };
  }
  return null;
}
export const copyFor = async (dataDir, kind, day) => good(copyOf(dataDir, kind, day), kind);

// The day's first call copies each file as it is then, before anything changes it; what is there
// already for that day stays. It never stops the app: one that cannot be made is said in the log.
export async function dailyCopies(dataDir, day) {
  for (const kind of Object.keys(KINDS)) {
    try {
      const had = (await listCopies(dataDir))[kind] || [];
      if (had.includes(day)) continue;
      const now = await good(fileOf(dataDir, kind), kind);
      if (!now) continue;
      await fsp.mkdir(folderOf(dataDir), { recursive: true, mode: 0o700 });
      await writeSafely(copyOf(dataDir, kind, day), now.text);
      for (const old of [day, ...had].sort().reverse().slice(KEEP)) await fsp.rm(copyOf(dataDir, kind, old), { force: true });
    } catch (err) {
      console.log(`Today's copy of ${kind} could not be made (${err.code || 'error'}).`);
    }
  }
}
