// Reading a backup (parseBackup() in shared/core.js): the purchase dates in particular.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackup } from '../shared/core.js';
import { folder, server } from './helpers.mjs';

const bar = (date, o = {}) => ({ name: `Bar ${date}`, metal: 'gold', qty: 1, weight: 1, costPerUnit: 1000, date, ...o });
const dates = (list) => parseBackup({ items: list.map((x) => bar(x)) }).map((x) => x.date);

test('dates written in other ways are read', () => {
  assert.deepEqual(dates(['2020-03-04', '2020-03-04T00:00:00Z', '2020-03-04T00:00:00.000Z', '2020/3/4', '3/4/2020', '03-04-2020', 'Mar 4, 2020', '4 March 2020']), Array(8).fill('2020-03-04'));
});
test('day first, when the file shows that it is', () => {
  assert.deepEqual(dates(['25/12/2020', '03/04/2020']), ['2020-12-25', '2020-04-03']);
});
test('a purchase with no usable date is listed, a gift is not', () => {
  const items = parseBackup({ items: [bar('2020-03-04'), bar(undefined), bar('soon'), bar('2020-02-30'), bar(undefined, { gift: true })] });
  assert.deepEqual(items.undated.map((x) => x.name), ['Bar undefined', 'Bar soon', 'Bar 2020-02-30']);
  assert.equal(items.length, 5);
});
test('a MyOunces backup: the same', () => {
  const items = parseBackup({ holdings: [{ id: 'h', productId: 'p', name: 'Gold Bar', metal: 'gold', unitWeight: 1, qty: 2 }], transactions: [{ id: 'a', type: 'buy', productId: 'p', qty: 1, costPerUnit: 5, date: '2021-05-06T00:00:00Z' }, { id: 'b', type: 'buy', productId: 'p', qty: 1, costPerUnit: 5, dateUnknown: true }] });
  assert.deepEqual(items.map((x) => x.date), [undefined, '2021-05-06'].sort());
  assert.equal(items.undated.length, 1);
});
test('the server refuses a date it cannot read rather than using today', async (t) => {
  const { ask } = await server(t, folder(t));
  const spot = { spotAtPurchase: 1500, spotAtPurchaseSource: 'manual' };
  assert.equal((await ask('POST', '/api/items', bar('someday', spot))).status, 400);
  assert.equal((await ask('POST', '/api/items', bar('2020-03-04', spot))).body.date, '2020-03-04');
});
