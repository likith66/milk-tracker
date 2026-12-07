'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../web/calc.js');

test('addDays and diffDays cross month and year ends', () => {
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(C.addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(C.diffDays('2026-11-28', '2026-12-06'), 8);
});

test('addMonths and month helpers', () => {
  assert.equal(C.addMonths('2026-12', 1), '2027-01');
  assert.equal(C.addMonths('2027-01', -1), '2026-12');
  assert.equal(C.addMonths('2026-03', -14), '2025-01');
  assert.equal(C.monthEnd('2028-02'), '2028-02-29');
  assert.equal(C.daysInMonth('2026-11'), 30);
});

test('priceFor uses the latest price that has started, and the first price before it', () => {
  const prices = [{ from: '2026-12-06', price: 60 }, { from: '2027-01-01', price: 64 }];
  assert.equal(C.priceFor(prices, '2026-12-05'), 60); // before the first price: use the first
  assert.equal(C.priceFor(prices, '2026-12-31'), 60);
  assert.equal(C.priceFor(prices, '2027-01-01'), 64);
  assert.equal(C.priceFor(prices, '2027-06-01'), 64);
  assert.equal(C.priceFor([], '2027-06-01'), 0);
});

test('needsConfirm: previous month or more than 7 days old', () => {
  const today = '2026-12-20';
  assert.equal(C.needsConfirm('2026-12-20', today), false);
  assert.equal(C.needsConfirm('2026-12-13', today), false); // exactly 7 days
  assert.equal(C.needsConfirm('2026-12-12', today), true);  // 8 days
  assert.equal(C.needsConfirm('2026-11-30', '2026-12-02'), true); // only 2 days, but a previous month
  assert.equal(C.needsConfirm('2026-12-01', '2026-12-02'), false);
});

test('missingDates stops at yesterday and skips days that have entries', () => {
  const have = { '2026-12-03': true };
  assert.deepEqual(C.missingDates(have, '2026-12-02', '2026-12-06'), ['2026-12-02', '2026-12-04', '2026-12-05']);
  assert.deepEqual(C.missingDates({}, '2026-12-06', '2026-12-06'), []); // started today: nothing yet
  assert.deepEqual(C.missingDates({}, '2026-12-07', '2026-12-06'), []); // start in the future
  assert.equal(C.missingDates({}, '2026-01-01', '2026-12-06', 10).length, 10);
});

test('summarize: costs use the price for each day, including a mid-month change', () => {
  const prices = [{ from: '2026-11-01', price: 60 }, { from: '2026-11-16', price: 70 }];
  const entries = [
    { date: '2026-11-15', liters: 1 },   // 60
    { date: '2026-11-16', liters: 2 },   // 140
    { date: '2026-11-17', liters: 0 },   // none
    { date: '2026-11-18', liters: 0.5 }  // 35
  ];
  const s = C.summarize(entries, prices, [], '2026-12-06');
  const nov = s.byMonth['2026-11'];
  assert.equal(nov.cost, 235);
  assert.equal(nov.liters, 3.5);
  assert.equal(nov.noMilkDays, 1);
  assert.equal(nov.days, 4);
});

test('summarize: paying less or more carries into the next month', () => {
  const prices = [{ from: '2026-11-01', price: 60 }];
  const entries = [];
  for (let d = 1; d <= 30; d++) entries.push({ date: '2026-11-' + String(d).padStart(2, '0'), liters: 1 });   // 1800
  for (let d = 1; d <= 31; d++) entries.push({ date: '2026-12-' + String(d).padStart(2, '0'), liters: 1 });   // 1860
  const payments = [
    { forMonth: '2026-11', amount: 1750 },  // paid 50 short
    { forMonth: '2026-12', amount: 1900 }   // paid 40 extra on top of what was left
  ];
  const s = C.summarize(entries, prices, payments, '2027-01-06');
  const [nov, dec, jan] = s.months;
  assert.equal(nov.balance, 50);
  assert.equal(dec.carryIn, 50);
  assert.equal(dec.balance, 10);  // 50 + 1860 - 1900
  assert.equal(jan.month, '2027-01');
  assert.equal(jan.carryIn, 10);
  assert.equal(jan.balance, 10);
});

test('summarize: overpaying shows as a negative balance (paid ahead)', () => {
  const prices = [{ from: '2026-11-01', price: 60 }];
  const entries = [{ date: '2026-11-01', liters: 1 }];
  const s = C.summarize(entries, prices, [{ forMonth: '2026-11', amount: 100 }], '2026-12-06');
  assert.equal(s.byMonth['2026-11'].balance, -40);
});

test('summarize ignores entries after today and fills empty months in between', () => {
  const prices = [{ from: '2026-09-01', price: 50 }];
  const entries = [{ date: '2026-09-10', liters: 1 }, { date: '2026-12-10', liters: 1 }];
  const s = C.summarize(entries, prices, [], '2026-12-06');
  assert.deepEqual(s.months.map((m) => m.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(s.byMonth['2026-12'].cost, 0);
  assert.equal(s.byMonth['2026-12'].carryIn, 50);
});

test('summarize rounds money to paise', () => {
  const prices = [{ from: '2026-12-01', price: 62.5 }];
  const entries = [{ date: '2026-12-01', liters: 0.25 }, { date: '2026-12-02', liters: 0.33 }];
  const s = C.summarize(entries, prices, [], '2026-12-06');
  assert.equal(s.byMonth['2026-12'].cost, 36.25);
  assert.equal(s.byMonth['2026-12'].liters, 0.58);
});

test('daysOfMonth lists started days newest first', () => {
  assert.deepEqual(C.daysOfMonth('2026-12', '2026-12-03'), ['2026-12-03', '2026-12-02', '2026-12-01']);
  assert.equal(C.daysOfMonth('2026-11', '2026-12-03').length, 30);
});
