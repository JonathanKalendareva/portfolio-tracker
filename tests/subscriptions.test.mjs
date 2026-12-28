// Which transactions are charges of a subscription or bill on the list (shared/subscriptions.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { subscriptionCharges, chargesBetween, nextCharge } from '../shared/subscriptions.js';

let n = 0;
const buy = (date, amount, name = 'Fernflix', o = {}) => ({ transaction_id: `t${++n}`, date, name, merchant_name: name, amount, ...o });
const sub = (o = {}) => ({ id: 's', name: 'Fernflix', amount: 10, cadence: 'monthly', next: '2026-12-05', kind: 'subscription', ...o });
const hits = (list, rows) => { const of = subscriptionCharges(list, rows); return rows.filter((t) => of.has(t.transaction_id)).map((t) => `${t.date} ${t.amount}`); };

test('another amount far from the due date is an ordinary purchase', () => {
  assert.deepEqual(hits([sub()], [buy('2026-12-05', 10), buy('2026-12-14', 9), buy('2026-12-22', 12), buy('2026-12-28', 9)]), ['2026-12-05 10']);
});
test('the same amount counts whatever the day', () => {
  assert.deepEqual(hits([sub()], [buy('2026-12-14', 10)]), ['2026-12-14 10']);
});
test('tax and a price rise still count around the due date', () => {
  assert.deepEqual(hits([sub()], [buy('2026-10-05', 10.83), buy('2026-11-07', 10.83), buy('2026-12-09', 12), buy('2026-12-03', 12)]).length, 4);
});
test('the day of the purchase counts as well as the day it was posted', () => {
  assert.equal(hits([sub()], [buy('2026-12-13', 12, 'Fernflix', { authorized_date: '2026-12-06' })]).length, 1);
});
test('a bill differs every month and may come on any day', () => {
  assert.equal(hits([sub({ name: 'Power Co', amount: 60, kind: 'bill' })], [buy('2026-10-18', 52, 'POWER CO'), buy('2026-12-22', 71, 'POWER CO')]).length, 2);
});
test('a changed price that keeps its own monthly day still counts', () => {
  assert.deepEqual(hits([sub()], [buy('2026-10-20', 12), buy('2026-11-20', 12), buy('2026-12-20', 12), buy('2026-12-27', 9)]), ['2026-10-20 12', '2026-11-20 12', '2026-12-20 12']);
});
test('a weekly one: another amount counts on about its weekday only', () => {
  const weekly = sub({ cadence: 'weekly', next: '2026-12-04' });
  assert.deepEqual(hits([weekly], [buy('2026-12-11', 11), buy('2026-12-15', 11)]), ['2026-12-11 11']);
});
test('a longer bank name, a partly shared name and an unnamed one', () => {
  assert.equal(hits([sub()], [buy('2026-12-05', 10, 'FERNFLIX.COM 800-555')]).length, 1);
  assert.equal(hits([sub({ name: 'Main Street gym', amount: 40 })], [buy('2026-12-05', 40, 'Main Str Fitness')]).length, 1);
  assert.equal(hits([sub({ name: 'Gym', amount: 40 })], [buy('2026-11-05', 40, 'Ironworks'), buy('2026-12-05', 40, 'Ironworks')]).length, 2);
  assert.equal(hits([sub({ name: 'Gym', amount: 40 })], [buy('2026-12-05', 40, 'Ironworks')]).length, 0);
});
test('between two entries at one company the nearest amount wins', () => {
  const of = subscriptionCharges([sub({ id: 'a', amount: 10 }), sub({ id: 'b', amount: 11 })], [buy('2026-12-05', 11)]);
  assert.deepEqual([...of.values()].map((x) => x.id), ['b']);
});
test('money coming in is never a charge', () => { assert.equal(hits([sub()], [buy('2026-12-05', -10)]).length, 0); });
test('dates at month ends and leap years', () => {
  assert.deepEqual(chargesBetween('2026-01-31', 'monthly', '2026-02-01', '2026-04-30'), ['2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(chargesBetween('2024-02-29', 'yearly', '2025-01-01', '2028-12-31'), ['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  assert.equal(nextCharge('2026-12-20', 'monthly', '2026-12-27'), '2027-01-20');
});
