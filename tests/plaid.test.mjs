// Reading banks (plaid.mjs), with Plaid played by the test: no request leaves the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folder, fakePlaid, madeUpBank, row, connect } from './helpers.mjs';

const refresh = (ask, o = {}) => ask('POST', '/api/finance/refresh', { force: false, ...o });

test('right after signing in again, the bank is read, however recent the last try', async (t) => {
  const bank = madeUpBank(), { ask, calls } = await fakePlaid(t, folder(t), bank.answer);
  await connect(ask);
  bank.login = 'ITEM_LOGIN_REQUIRED';
  assert.equal((await refresh(ask)).body.items[0].error.code, 'ITEM_LOGIN_REQUIRED');
  bank.login = null;
  calls.length = 0;
  const done = (await refresh(ask, { itemId: 'item1', brief: true })).body;
  assert.ok(calls.includes('/accounts/get'), 'the bank was asked');
  assert.equal(done.read, true);
  assert.equal(done.accounts, undefined, 'no figures for the connect page');
  assert.equal((await ask('GET', '/api/finance')).body.items[0].error, null);
});
test('a sign-in whose reading fails says that nothing was read', async (t) => {
  const bank = madeUpBank();
  let down = false;
  const { ask } = await fakePlaid(t, folder(t), (e, b) => (down ? 'down' : bank.answer(e, b)));
  await connect(ask);
  await refresh(ask);
  down = true;
  assert.equal((await refresh(ask, { itemId: 'item1', brief: true })).body.read, false);
});
test('pending to posted, changed, removed and repeated rows', async (t) => {
  const bank = madeUpBank(), { ask, again } = await fakePlaid(t, folder(t), bank.answer);
  await connect(ask);
  bank.sync = { ...bank.sync, added: [row('p1', { pending: true }), row('x')] };
  await refresh(ask, { itemId: 'item1' });
  bank.sync = { ...bank.sync, added: [row('q1', { pending_transaction_id: 'p1', amount: 12 })], modified: [row('x', { amount: 99 })], removed: [{ transaction_id: 'p1' }] };
  for (let i = 0; i < 2; i++) {
    const { body } = await refresh(ask, { itemId: 'item1' });
    assert.deepEqual(body.transactions.map((x) => [x.transaction_id, x.amount]), [['x', 99], ['q1', 12]]);
  }
  assert.equal((await again()('GET', '/api/finance')).body.transactions.length, 2, 'kept on disk');
});
test('no internet keeps what is there', async (t) => {
  const bank = madeUpBank();
  let down = false;
  const { ask } = await fakePlaid(t, folder(t), (e, b) => (down ? 'down' : bank.answer(e, b)));
  await connect(ask);
  bank.sync = { ...bank.sync, added: [row('x')] };
  await refresh(ask);
  down = true;
  const { body } = await refresh(ask, { itemId: 'item1' });
  assert.equal(body.transactions.length, 1);
  assert.equal(body.items[0].error.code, 'NETWORK');
});
test('several first requests at once lose nothing', async (t) => {
  const { ask, dir } = await fakePlaid(t, folder(t), madeUpBank().answer);
  await Promise.all([1, 2, 3].map((k) => ask('POST', '/api/plaid/link-event', { kind: `e${k}` })));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'link-events.json'))).length, 3);
});
test('a damaged minor file is set aside and the rest still opens', async (t) => {
  const bank = madeUpBank(), { ask, again, dir } = await fakePlaid(t, folder(t), bank.answer);
  await connect(ask);
  bank.sync = { ...bank.sync, added: [row('x')] };
  await refresh(ask);
  for (const f of ['link-events.json', 'holdings.json', 'liabilities.json', 'transactions.json', 'accounts.json']) {
    fs.writeFileSync(path.join(dir, f), '[{"PRIVATE');
    const now = again();
    assert.equal((await now('GET', '/api/finance')).status, 200, f);
    assert.ok(fs.readdirSync(dir).some((x) => x.startsWith(`${f}.damaged-`)), f);
    // what came from the bank is read again at the next page opening, not 15 minutes later
    const { body } = await refresh(now);
    assert.deepEqual([body.accounts.length, body.transactions.length], [1, 1], f);
  }
});
test('a damaged connections file stops the bank pages, says so and is left as it is', async (t) => {
  const { ask, again, dir } = await fakePlaid(t, folder(t), madeUpBank().answer);
  await connect(ask);
  fs.writeFileSync(path.join(dir, 'items.json'), 'PRIVATE{');
  await assert.rejects(again()('GET', '/api/finance'), (err) => /damaged/.test(err.message) && !/PRIVATE/.test(err.message));
  assert.equal(fs.readFileSync(path.join(dir, 'items.json'), 'utf8'), 'PRIVATE{');
});
test('details no page uses are not sent, but stay in the full export', async (t) => {
  const bank = madeUpBank(), { ask } = await fakePlaid(t, folder(t), bank.answer);
  await connect(ask);
  bank.sync = { ...bank.sync, added: [row('x', { website: 'example.com', payment_channel: 'online', counterparties: [{ name: 'Shop' }], authorized_date: '2026-12-19' })] };
  await refresh(ask);
  const [sent] = (await ask('GET', '/api/finance')).body.transactions;
  assert.deepEqual([sent.website, sent.payment_channel, sent.counterparties, sent.authorized_date], [undefined, undefined, undefined, '2026-12-19']);
  const [kept] = (await ask('GET', '/api/finance/export?what=all&format=json')).body.transactions;
  assert.deepEqual([kept.website, kept.payment_channel, kept.counterparties.length], ['example.com', 'online', 1]);
});
test('a page that has the newest figures is not sent them again', async (t) => {
  const { ask } = await fakePlaid(t, folder(t), madeUpBank().answer);
  await connect(ask);
  await refresh(ask);
  const { stamp } = (await ask('GET', '/api/finance')).body;
  assert.ok(stamp);
  assert.deepEqual((await refresh(ask, { have: stamp })).body, { same: true });
  assert.ok((await refresh(ask, { have: 'older' })).body.accounts, 'an older page gets everything');
  assert.ok((await refresh(ask)).body.accounts, 'and so does one that does not say');
});
