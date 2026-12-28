// The daily copies in data/backups/ and putting one back (files.mjs, tools/restore.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { folder, server, mode, ROOT, fakePlaid, madeUpBank, connect } from './helpers.mjs';

const write = (dir, name, data) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data)); };
const copies = (dir) => (fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')).sort() : []);
const good = {
  'plaid-sandbox/items.json': { list: [{ itemId: 'i', accessToken: null }], created: 1, keySource: 'file' },
  'plaid-sandbox/networth.json': { '2026-12-26': { net: 5 } },
  'subscriptions.json': { list: [{ id: 's', name: 'Fernflix' }] },
  'income.json': { income: 100, contribution: 1, basis: 'percent' },
};
const make = async (dir, day) => { const { dailyCopies } = await import('../files.mjs'); return dailyCopies(dir, day); };

test('opening the app copies the four files, readable by you only', async (t) => {
  const dir = folder(t);
  for (const [f, x] of Object.entries(good)) write(dir, f, x);
  const { ask } = await server(t, dir);
  await ask('GET', '/api/settings');
  assert.deepEqual(copies(dir).map((f) => f.replace(/-\d{4}-\d{2}-\d{2}\.json$/, '')), ['connections-sandbox', 'income', 'networth-sandbox', 'subscriptions']);
  for (const f of copies(dir)) assert.equal(mode(path.join(dir, 'backups', f)), '600');
});
test('an empty or damaged file makes no copy, and the good ones stay', async (t) => {
  const dir = folder(t);
  for (const [f, x] of Object.entries(good)) write(dir, f, x);
  await make(dir, '2026-12-01');
  const before = copies(dir);
  assert.equal(before.length, 4);
  for (const bad of ['', '{"list": [', 'null', '{}', '[]', '{"list":[]}']) {
    for (const f of Object.keys(good)) write(dir, f, bad);
    for (let d = 2; d <= 28; d++) await make(dir, `2026-12-${String(d).padStart(2, '0')}`);
    for (let d = 1; d <= 28; d++) await make(dir, `2027-01-${String(d).padStart(2, '0')}`);
  }
  assert.deepEqual(copies(dir), before);
});
test('the first copy of a day stays, and the newest 30 are kept', async (t) => {
  const dir = folder(t);
  for (let d = 1; d <= 40; d++) {
    const day = new Date(Date.UTC(2026, 9, d)).toISOString().slice(0, 10);
    write(dir, 'subscriptions.json', { list: [{ id: 's', n: d }] });
    await make(dir, day);
    write(dir, 'subscriptions.json', { list: [{ id: 's', n: 'later' }] });
    await make(dir, day);
  }
  write(dir, 'backups/stack-2020-01-01.json', '{}');
  write(dir, 'subscriptions.json', { list: [{ id: 's', n: 'last' }] });
  await make(dir, '2026-12-01');
  const mine = copies(dir).filter((f) => f.startsWith('subscriptions-'));
  assert.equal(mine.length, 30);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'backups', 'subscriptions-2026-11-09.json'))).list[0].n, 40);
  assert.ok(copies(dir).includes('stack-2020-01-01.json'), 'the purchases\' copies are left alone');
});
test('putting a copy back keeps the file it replaces', (t) => {
  const dir = folder(t), run = (...a) => spawnSync(process.execPath, ['tools/restore.mjs', ...a], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, PORT: '1' } });
  write(dir, 'subscriptions.json', 'PRIVATE{');
  write(dir, 'backups/subscriptions-2026-12-20.json', good['subscriptions.json']);
  write(dir, 'backups/subscriptions-2026-12-21.json', '{"list": [');
  const list = run();
  assert.match(list.stdout, /subscriptions.*2026-12-20/s);
  assert.ok(!/Fernflix/.test(list.stdout), 'only names and days are shown');
  assert.notEqual(run('subscriptions', '2026-12-21').status, 0, 'a damaged copy is refused');
  assert.equal(run('subscriptions', '2026-12-20').status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'subscriptions.json'))), good['subscriptions.json']);
  assert.equal(mode(path.join(dir, 'subscriptions.json')), '600');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('subscriptions.json.replaced-') && fs.readFileSync(path.join(dir, f), 'utf8') === 'PRIVATE{'));
});
test('nothing is put back while the app is running', async (t) => {
  const dir = folder(t), { port } = await server(t, dir);
  write(dir, 'backups/subscriptions-2026-12-20.json', good['subscriptions.json']);
  const { status, stderr } = spawnSync(process.execPath, ['tools/restore.mjs', 'subscriptions', '2026-12-20'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, PORT: String(port) } });
  assert.notEqual(status, 0);
  assert.match(stderr, /Quit/);
  assert.ok(!fs.existsSync(path.join(dir, 'subscriptions.json')));
});
test('a damaged net-worth history comes back from its newest good copy', async (t) => {
  const root = folder(t), { ask, again, dir } = await fakePlaid(t, root, madeUpBank().answer);
  await connect(ask);
  write(root, 'backups/networth-sandbox-2026-12-24.json', { '2026-12-24': { net: 7 } });
  write(root, 'backups/networth-sandbox-2026-12-25.json', '{"2026');
  fs.writeFileSync(path.join(dir, 'networth.json'), '{"2026-12');
  const { networth } = (await again()('GET', '/api/finance')).body;
  assert.deepEqual(networth.map((x) => x.date), ['2026-12-24']);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('networth.json.damaged-')));
});
