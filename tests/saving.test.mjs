// What the server keeps in its data folder: settings, purchases, subscriptions and income saved at
// the same moment, damaged files, and who may read the files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folder, server, mode } from './helpers.mjs';

const budget = { payer: 'chk', card: 'c1', day: 5, extra: null };
const bar = { name: 'Bar', metal: 'gold', weight: 1, qty: 1, gift: true };

test('two settings saved at the same moment are both kept', async (t) => {
  const { ask } = await server(t, folder(t));
  for (let i = 1; i <= 40; i++) {
    await Promise.all([ask('PUT', '/api/settings', { palette: i }), ask('PUT', '/api/settings', { order: { items: [`it${i}`], accounts: [] } })]);
    const s = (await ask('GET', '/api/settings')).body;
    assert.deepEqual([s.palette, s.order.items[0]], [i, `it${i}`]);
  }
});
test('a damaged settings file is set aside, never written over', async (t) => {
  const dir = folder(t), file = path.join(dir, 'settings.json'), cut = '{"palette": 279, "budget": {"payer": "PRIVATE';
  fs.writeFileSync(file, cut);
  const { ask, log } = await server(t, dir);
  assert.equal((await ask('GET', '/api/settings')).status, 200);
  assert.equal((await ask('PUT', '/api/settings', { theme: 'dark' })).body.theme, 'dark');
  const aside = fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.damaged-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), cut);
  assert.match(log(), /settings/i);
  assert.ok(!log().includes('PRIVATE'));
});
test('settings from before still read, and a save keeps what it does not name', async (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ palette: 279, theme: 'dark', budget }));
  const { ask } = await server(t, dir);
  const s = (await ask('PUT', '/api/settings', { motion: 'lively' })).body;
  assert.deepEqual([s.palette, s.theme, s.motion, s.budget], [279, 'dark', 'lively', budget]);
});
test('income, subscriptions and purchases saved at the same moment', async (t) => {
  const { ask } = await server(t, folder(t));
  const income = await Promise.all([1, 2, 3, 4].map((k) => ask('PUT', '/api/income', { income: 1000 * k, contribution: 5, basis: 'percent', match: null })));
  assert.deepEqual(income.map((x) => x.status), [200, 200, 200, 200]);
  await Promise.all(Array.from({ length: 20 }, (_, i) => ask('POST', '/api/subscriptions', { name: `S${i}`, amount: 1, cadence: 'monthly', next: '2026-01-01' })));
  await Promise.all(Array.from({ length: 20 }, () => ask('POST', '/api/items', bar)));
  assert.equal((await ask('GET', '/api/subscriptions')).body.list.length, 20);
  assert.equal((await ask('GET', '/api/items')).body.items.length, 20);
});
test('a damaged file says so without showing what is in it, and is left as it is', async (t) => {
  const dir = folder(t), { ask, log } = await server(t, dir), text = 'PRIVATE{';
  for (const [name, url] of [['stack.json', '/api/items'], ['subscriptions.json', '/api/subscriptions'], ['income.json', '/api/income']]) {
    fs.writeFileSync(path.join(dir, name), text);
    const got = await ask('GET', url);
    assert.equal(got.status, 500);
    assert.match(got.body.error, /damaged/);
    assert.ok(!got.text.includes('PRIVATE') && !log().includes('PRIVATE'));
    assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), text);
  }
});
test('only you can read the files, those from before too', async (t) => {
  const dir = folder(t);
  fs.mkdirSync(path.join(dir, 'backups'));
  for (const f of ['stack.json', 'settings.json', 'backups/stack-2020-01-01.json']) fs.writeFileSync(path.join(dir, f), f.includes('stack') ? '{"items":[]}' : '{}', { mode: 0o644 });
  const { ask } = await server(t, dir);
  assert.deepEqual(['stack.json', 'settings.json', 'backups/stack-2020-01-01.json'].map((f) => mode(path.join(dir, f))), ['600', '600', '600']);
  await ask('POST', '/api/items', bar);
  await ask('PUT', '/api/settings', { theme: 'dark' });
  for (const f of ['stack.json', 'settings.json', ...fs.readdirSync(path.join(dir, 'backups')).map((x) => `backups/${x}`)]) assert.equal(mode(path.join(dir, f)), '600', f);
});
