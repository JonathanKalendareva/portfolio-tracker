// Puts back one of the daily copies in data/backups/. Quit Portfolio Tracker first.
//   node tools/restore.mjs                              the copies there are, by day
//   node tools/restore.mjs subscriptions 2026-12-27     puts that one back
// The file it takes the place of is kept beside it, renamed. Nothing in the files is shown.
import path from 'node:path';
import fsp from 'node:fs/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { listCopies, copyFor, fileOf, setAside, writeSafely } from '../files.mjs';

const dataDir = process.env.DATA_DIR || path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'data');
const stop = (words) => { console.error(words); process.exit(1); };
const [kind, day] = process.argv.slice(2);

const copies = await listCopies(dataDir);
if (!kind) {
  const names = Object.keys(copies).sort();
  console.log(names.length ? names.map((k) => `${k}\n  ${copies[k].join('  ')}`).join('\n') : 'There are no copies yet.');
  console.log('\nTo put one back: node tools/restore.mjs <name> <day>');
} else {
  if (!copies[kind]?.includes(day)) stop('There is no such copy. Run this without a name to see which there are.');
  // the app holds the bank files in memory and would write its own over this one
  const running = await new Promise((ok) => {
    const s = net.connect(Number(process.env.PORT || 7979), '127.0.0.1');
    s.on('connect', () => { s.destroy(); ok(true); });
    s.on('error', () => ok(false));
  });
  if (running) stop('Portfolio Tracker is running. Quit it first, then run this again.');
  const copy = await copyFor(dataDir, kind, day);
  if (!copy) stop('That copy cannot be read, so nothing was changed. Try another day.');
  const file = fileOf(dataDir, kind);
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const aside = await setAside(file, 'replaced').catch((err) => { if (err.code !== 'ENOENT') throw err; return null; });
  await writeSafely(file, copy.text);
  console.log(`Put back ${kind} from ${day}.${aside ? ` The file it replaced is kept as ${path.basename(aside)}.` : ''}`);
}
