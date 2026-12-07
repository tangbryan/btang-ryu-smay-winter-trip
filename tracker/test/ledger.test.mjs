// Run with: node --test tracker/test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyLedger, toCents, splitEvenly, expenseShares, balances, settleUp,
  validateEntry, totalsByCategory, formatCents, formatAmount,
} from '../js/ledger.js';

const P = ['btang', 'ryu', 'smay'];
const exp = (o) => ({
  type: 'expense', date: '2027-01-04', description: 'x', currency: 'USD', rate: 1,
  split: { mode: 'equal', among: P }, ...o,
});
const pay = (o) => ({ type: 'payment', date: '2027-01-16', currency: 'USD', rate: 1, ...o });
const ledgerOf = (...entries) => ({ ...emptyLedger(), entries });
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

test('toCents converts through the entry rate', () => {
  assert.equal(toCents(10, 1), 1000);
  assert.equal(toCents(3250, 32.5), 10000);
  assert.equal(toCents(260000, 26000), 1000);
});

test('splitEvenly always sums to the total', () => {
  assert.deepEqual(splitEvenly(1000, 3), [334, 333, 333]);
  assert.deepEqual(splitEvenly(1001, 3), [334, 334, 333]);
  assert.deepEqual(splitEvenly(-1000, 3), [-334, -333, -333]);
  for (let t = 0; t < 500; t += 7) for (let n = 1; n <= 3; n++) assert.equal(sum(splitEvenly(t, n)), t);
});

test('equal split only among the chosen people, in ledger order', () => {
  const s = expenseShares(exp({ amount: 100, split: { mode: 'equal', among: ['smay', 'ryu'] } }), P);
  assert.deepEqual(s, { ryu: 5000, smay: 5000 });
});

test('exact split absorbs rounding drift so shares equal the total', () => {
  // 100 THB at 32.5 → 307.69c total; 33.33+33.33+33.34 THB each round separately.
  const e = exp({ amount: 100, currency: 'THB', rate: 32.5,
    split: { mode: 'exact', shares: { btang: 33.33, ryu: 33.33, smay: 33.34 } } });
  const s = expenseShares(e, P);
  assert.equal(sum(Object.values(s)), toCents(100, 32.5));
});

test('exact split skips people with zero', () => {
  const s = expenseShares(exp({ amount: 30, split: { mode: 'exact', shares: { btang: 30, ryu: 0, smay: 0 } } }), P);
  assert.deepEqual(s, { btang: 3000 });
});

test('balances: nets always sum to zero', () => {
  const l = ledgerOf(
    exp({ paidBy: 'ryu', amount: 12000, currency: 'THB', rate: 32.5 }),
    exp({ paidBy: 'btang', amount: 1234567, currency: 'VND', rate: 26000, split: { mode: 'equal', among: ['btang', 'ryu'] } }),
    exp({ paidBy: 'smay', amount: 77.77 }),
    pay({ from: 'btang', to: 'ryu', amount: 20 }),
  );
  const b = balances(l);
  assert.equal(sum(Object.values(b).map((x) => x.net)), 0);
});

test('balances: simple three-way split', () => {
  const b = balances(ledgerOf(exp({ paidBy: 'btang', amount: 90 })));
  assert.equal(b.btang.net, 6000);
  assert.equal(b.ryu.net, -3000);
  assert.equal(b.smay.net, -3000);
  assert.equal(b.btang.share, 3000);
  assert.equal(b.btang.paid, 9000);
});

test('a payment moves money from debtor to creditor', () => {
  const b = balances(ledgerOf(exp({ paidBy: 'btang', amount: 90 }), pay({ from: 'ryu', to: 'btang', amount: 30 })));
  assert.equal(b.ryu.net, 0);
  assert.equal(b.btang.net, 3000);
  assert.equal(b.btang.share, 3000, 'payments do not change what the trip cost you');
});

test('settleUp zeroes everyone in at most n-1 transfers', () => {
  const l = ledgerOf(
    exp({ paidBy: 'btang', amount: 300 }),
    exp({ paidBy: 'ryu', amount: 60, split: { mode: 'equal', among: ['ryu', 'smay'] } }),
  );
  const bal = balances(l);
  const t = settleUp(bal);
  assert.ok(t.length <= 2);
  const after = Object.fromEntries(Object.entries(bal).map(([p, b]) => [p, b.net]));
  for (const { from, to, cents } of t) { after[from] += cents; after[to] -= cents; assert.ok(cents > 0); }
  assert.deepEqual(Object.values(after), [0, 0, 0]);
});

test('settleUp on an empty ledger is empty', () => {
  assert.deepEqual(settleUp(balances(emptyLedger())), []);
});

test('validateEntry catches the common mistakes', () => {
  assert.deepEqual(validateEntry(exp({ paidBy: 'btang', amount: 10 }), P), []);
  assert.ok(validateEntry(exp({ paidBy: 'btang', amount: 0 }), P).length);
  assert.ok(validateEntry(exp({ paidBy: 'nobody', amount: 10 }), P).length);
  assert.ok(validateEntry(exp({ paidBy: 'btang', amount: 10, description: '  ' }), P).length);
  assert.ok(validateEntry(exp({ paidBy: 'btang', amount: 10, split: { mode: 'equal', among: [] } }), P).length);
  const bad = validateEntry(exp({ paidBy: 'btang', amount: 10, split: { mode: 'exact', shares: { btang: 4, ryu: 4 } } }), P);
  assert.match(bad.join(' '), /add up to 8.00, not 10.00/);
  assert.deepEqual(validateEntry(exp({ paidBy: 'btang', amount: 10, split: { mode: 'exact', shares: { btang: 4, ryu: 6 } } }), P), []);
  assert.ok(validateEntry(pay({ from: 'ryu', to: 'ryu', amount: 5 }), P).length);
  assert.deepEqual(validateEntry(pay({ from: 'ryu', to: 'smay', amount: 5 }), P), []);
});

test('totalsByCategory ignores payments', () => {
  const t = totalsByCategory(ledgerOf(exp({ paidBy: 'btang', amount: 10, category: 'food' }), pay({ from: 'ryu', to: 'btang', amount: 5 })));
  assert.deepEqual(t, { food: 1000 });
});

test('formatting', () => {
  assert.equal(formatCents(123456), '$1,234.56');
  assert.equal(formatCents(-500), '−$5.00');
  assert.equal(formatCents(500, { sign: true }), '+$5.00');
  assert.equal(formatAmount(1234567, 'VND'), '₫1,234,567');
  assert.equal(formatAmount(12000, 'THB'), '฿12,000');
  assert.equal(formatAmount(12.5, 'USD'), '$12.50');
});
