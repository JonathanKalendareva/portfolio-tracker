// Loads a backup into the running app from the command line:
//   node tools/seed.mjs /path/to/backup.json [merge|replace]
// The same thing the Import button does. The server must be running.

import fs from 'node:fs/promises';
import { parseBackup } from '../shared/core.js';

const [file, mode = 'merge'] = process.argv.slice(2);
if (!file) {
  console.error('usage: node tools/seed.mjs /path/to/backup.json [merge|replace]');
  process.exit(1);
}
const port = process.env.PORT || 7979;
const items = parseBackup(JSON.parse(await fs.readFile(file, 'utf8')));
if (items.undated.length) console.log(`${items.undated.length} without a date that can be read: dated today.`);
const res = await fetch(`http://127.0.0.1:${port}/api/import`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ items, mode }),
});
const body = await res.json();
if (!res.ok) {
  console.error(body.error);
  process.exit(1);
}
console.log(`${items.length} read, ${body.items.length} now in the inventory`);
