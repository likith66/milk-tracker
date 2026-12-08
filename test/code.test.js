'use strict';
// Runs apps-script/Code.gs against an in-memory fake of Sheets, so the backend rules are tested
// without Google: auto-fill, saving, prices, payments, the passphrase and the 10 pm reminder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const IST_MS = 5.5 * 3600 * 1000;

function makeEnv(nowIso) {
  let now = Date.parse(nowIso);
  const sheets = {};
  class FakeSheet {
    constructor(name) { this.name = name; this.rows = []; }
    getLastRow() { let n = this.rows.length; while (n > 0 && this.rows[n - 1].every((v) => v === '' || v == null)) n--; return n; }
    getMaxRows() { return 1000; }
    setFrozenRows() {}
    deleteRow(r) { this.rows.splice(r - 1, 1); }
    getRange(r, c, nr = 1, nc = 1) {
      const sh = this;
      return {
        getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push((sh.rows[r - 1 + i] || [])[c - 1 + j] ?? ''); out.push(row); } return out; },
        setValues(vals) { vals.forEach((vr, i) => vr.forEach((v, j) => { const row = (sh.rows[r - 1 + i] = sh.rows[r - 1 + i] || []); row[c - 1 + j] = v; })); return this; },
        setValue(v) { return this.setValues([[v]]); },
        setNumberFormat() { return this; },
        setFontWeight() { return this; }
      };
    }
  }
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = new FakeSheet(n))
  };
  const ist = (d) => new Date(d.getTime() + IST_MS);
  const p2 = (n) => String(n).padStart(2, '0');
  const props = {}, cache = {}, fetchCalls = [];
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
  const sandbox = {
    Date: FakeDate, console, JSON, Math, Number, String, Object, Array, isFinite, parseFloat, RegExp, Error,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    Utilities: {
      formatDate(d, tz, fmt) {
        const t = ist(d);
        const base = t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1);
        if (fmt === 'yyyy-MM') return base;
        if (fmt === 'H') return String(t.getUTCHours());
        const day = base + '-' + p2(t.getUTCDate());
        return fmt === 'yyyy-MM-dd' ? day : day + ' ' + p2(t.getUTCHours()) + ':' + p2(t.getUTCMinutes());
      },
      getUuid: () => 'abcdef12-0000-0000-0000-000000000000'
    },
    UrlFetchApp: { fetch(url, opts) { fetchCalls.push({ url, opts }); return { getResponseCode: () => 204, getContentText: () => '' }; } },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = v; } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), sandbox);
  props.APP_KEY = 'correct horse battery staple';
  const api = (action, data, key = props.APP_KEY) =>
    JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify({ key, action, data: data || {} }) } }).text);
  return { sandbox, api, sheets, props, fetchCalls, setNow: (iso) => { now = Date.parse(iso); } };
}

const DEC6_10PM = '2026-12-06T22:00:00+05:30';

test('rejects a wrong or missing passphrase', () => {
  const { api } = makeEnv(DEC6_10PM);
  assert.equal(api('state', {}, 'nope').error, 'unauthorized');
  assert.equal(api('state', {}, '').error, 'unauthorized');
});

test('pauses after 20 wrong attempts, even for the right passphrase', () => {
  const { api } = makeEnv(DEC6_10PM);
  for (let i = 0; i < 20; i++) api('state', {}, 'wrong');
  assert.equal(api('state', {}).error, 'unauthorized');
});

test('first run: not configured, then setup stores the price once', () => {
  const { api } = makeEnv(DEC6_10PM);
  assert.equal(api('state').settings.configured, false);
  assert.equal(api('setup', { price: '', defaultLiters: 1, startDate: '2026-12-06' }).ok, false);
  assert.equal(api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-07' }).ok, false); // future start
  const s = api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  assert.equal(s.ok, true);
  assert.equal(s.settings.configured, true);
  assert.deepEqual(s.prices, [{ from: '2026-12-06', price: 62 }]);
  assert.equal(s.entries.length, 0); // started today: today is not auto-filled
  assert.equal(api('setup', { price: 70, defaultLiters: 1, startDate: '2026-12-06' }).ok, false); // only once
});

test('auto-fill adds the default for each past day without an entry, and is safe to repeat', () => {
  const { api, setNow } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  api('saveEntry', { date: '2026-12-06', liters: 2 }); // you log today at 10 pm
  setNow('2026-12-09T00:05:00+05:30');                  // the midnight job runs 3 days later
  const first = api('fill');
  assert.equal(first.filled, 2);                         // Dec 7 and 8 (Dec 6 already has your entry; today is never filled)
  assert.equal(first.today, '2026-12-09');
  assert.equal(api('fill').filled, 0);
  const s = api('state');
  const byDate = Object.fromEntries(s.entries.map((e) => [e.date, e]));
  assert.deepEqual(Object.keys(byDate), ['2026-12-06', '2026-12-07', '2026-12-08']);
  assert.equal(byDate['2026-12-06'].liters, 2);
  assert.equal(byDate['2026-12-06'].source, 'manual');
  assert.equal(byDate['2026-12-07'].source, 'auto');
  assert.equal(byDate['2026-12-07'].liters, 1);
});

test('auto-fill never overwrites a day you already logged, including 0 liters', () => {
  const { api, setNow } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  api('saveEntry', { date: '2026-12-06', liters: 0 });
  setNow('2026-12-07T00:05:00+05:30');
  api('fill');
  const e = api('state').entries.find((x) => x.date === '2026-12-06');
  assert.equal(e.liters, 0);
  assert.equal(e.source, 'manual');
});

test('changing the default only affects days filled afterwards', () => {
  const { api, setNow } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  setNow('2026-12-07T00:05:00+05:30'); api('fill');           // fills Dec 6 with 1
  assert.equal(api('saveSettings', { defaultLiters: 1.5 }).defaultLiters, 1.5);
  setNow('2026-12-08T00:05:00+05:30'); api('fill');           // fills Dec 7 with 1.5
  const by = Object.fromEntries(api('state').entries.map((e) => [e.date, e.liters]));
  assert.equal(by['2026-12-06'], 1);
  assert.equal(by['2026-12-07'], 1.5);
});

test('saveEntry validates the day and the liters, and edits an existing day in place', () => {
  const { api, sheets } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-01' });
  assert.equal(api('saveEntry', { date: '2026-12-07', liters: 1 }).ok, false);   // future
  assert.equal(api('saveEntry', { date: '2026-12-32', liters: 1 }).ok, false);   // not a date
  assert.equal(api('saveEntry', { date: '2026-12-06', liters: -1 }).ok, false);
  assert.equal(api('saveEntry', { date: '2026-12-06', liters: 51 }).ok, false);
  assert.equal(api('saveEntry', { date: '2026-12-06', liters: '' }).ok, false);
  assert.equal(api('saveEntry', { date: '2026-12-03', liters: 0.5 }).ok, true);
  assert.equal(api('saveEntry', { date: '2026-12-03', liters: 0 }).ok, true);    // edit, not a second row
  const rows = sheets.Entries.rows.filter((r) => r[0] === '2026-12-03');
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], 0);
});

test('prices: add with an effective date, replace the same date, keep at least one', () => {
  const { api } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  let r = api('addPrice', { from: '2027-01-01', price: 65 });
  assert.deepEqual(r.prices, [{ from: '2026-12-06', price: 62 }, { from: '2027-01-01', price: 65 }]);
  r = api('addPrice', { from: '2027-01-01', price: 66 });
  assert.equal(r.prices.length, 2);
  assert.equal(r.prices[1].price, 66);
  assert.equal(api('addPrice', { from: '2027-01-01', price: 0 }).ok, false);
  assert.equal(api('addPrice', { from: 'soon', price: 70 }).ok, false);
  assert.equal(api('addPrice', { from: '2029-01-01', price: 70 }).ok, false);    // more than a year ahead
  assert.deepEqual(api('deletePrice', { from: '2027-01-01' }).prices, [{ from: '2026-12-06', price: 62 }]);
  assert.equal(api('deletePrice', { from: '2026-12-06' }).ok, false);
});

test('payments: add, edit, delete, and reject bad input', () => {
  const { api } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-11-01' });
  assert.equal(api('savePayment', { forMonth: '2026-13', amount: 100 }).ok, false);
  assert.equal(api('savePayment', { forMonth: '2026-11', amount: 0 }).ok, false);
  assert.equal(api('savePayment', { forMonth: '2026-11', amount: 'abc' }).ok, false);
  let r = api('savePayment', { forMonth: '2026-11', amount: 1750, paidOn: '2026-12-05', note: 'cash\nshort by 50' });
  assert.equal(r.payments.length, 1);
  assert.equal(r.payments[0].amount, 1750);
  assert.equal(r.payments[0].note, 'cash short by 50');
  const id = r.payments[0].id;
  r = api('savePayment', { id, forMonth: '2026-11', amount: 1800, paidOn: '2026-12-05' });
  assert.equal(r.payments.length, 1);
  assert.equal(r.payments[0].amount, 1800);
  assert.equal(api('savePayment', { id: 'ghost', forMonth: '2026-11', amount: 5 }).ok, false);
  assert.equal(api('deletePayment', { id }).payments.length, 0);
});

test('10 pm reminder: due until you log it yourself; manual runs always send', () => {
  const { api } = makeEnv(DEC6_10PM);
  assert.equal(api('pushData', {}).reason, 'setup');
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  const due = api('pushData', {});
  assert.equal(due.due, true);
  assert.match(due.title, /Milk/);
  assert.match(due.body, /Default is 1 L/);
  api('saveEntry', { date: '2026-12-06', liters: 1 });
  assert.equal(api('pushData', {}).reason, 'logged');
  assert.equal(api('pushData', { force: true }).due, true);
  assert.equal(api('pushData', { test: true }).due, true);
});

test('10 pm reminder is sent once a day', () => {
  const { api } = makeEnv(DEC6_10PM);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-06' });
  api('pushDone', { date: '2026-12-06', sent: 1, gone: [] });
  assert.equal(api('pushData', {}).reason, 'sent');
  assert.equal(api('pushData', { force: true }).due, true);
});

test('on the 5th and 6th the reminder also asks for last month\'s payment', () => {
  const { api, setNow } = makeEnv('2026-11-20T22:00:00+05:30');
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-11-20' });
  setNow('2026-12-05T22:00:00+05:30');
  api('fill');
  assert.match(api('pushData', {}).body, /payment is not recorded/);
  api('savePayment', { forMonth: '2026-11', amount: 100, paidOn: '2026-12-05' });
  assert.doesNotMatch(api('pushData', {}).body, /payment/);
  setNow('2026-12-09T22:00:00+05:30');
  api('savePayment', { id: api('state').payments[0].id, forMonth: '2026-10', amount: 100 }); // moved away: Nov unpaid again
  assert.doesNotMatch(api('pushData', {}).body, /payment/);                                  // but only the 5th and 6th ask
});

test('helpers: liters, amounts, subscriptions and key comparison', () => {
  const { sandbox } = makeEnv(DEC6_10PM);
  const f = (code) => vm.runInContext(code, sandbox);
  assert.equal(f("cleanLiters_('1.256')"), 1.26);
  assert.equal(f("cleanLiters_(0)"), 0);
  assert.equal(f("cleanLiters_('')"), null);
  assert.equal(f("cleanLiters_(true)"), null);
  assert.equal(f("cleanLiters_(50.01)"), null);
  assert.equal(f("cleanAmount_(0)"), null);
  assert.equal(f("cleanAmount_('62.5')"), 62.5);
  assert.equal(f("safeEqual_('abc', 'abc')"), true);
  assert.equal(f("safeEqual_('abc', 'abd')"), false);
  assert.equal(f("safeEqual_('abc', 'abcd')"), false);
  assert.equal(f("validSubscription_({ endpoint: 'http://x', keys: { p256dh: 'a', auth: 'b' } })"), null);
  assert.equal(f("prevMonth_('2027-01')"), '2026-12');
  assert.equal(f("round2_(1.005)"), 1.01);
});

test('a run that starts in the morning does not send the 10 pm reminder (but a manual run can)', () => {
  const { api, setNow } = makeEnv('2026-12-08T10:35:00+05:30');
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-08' });
  assert.equal(api('pushData', {}).reason, 'early');
  assert.equal(api('pushData', { force: true }).due, true);
  assert.equal(api('pushData', { test: true }).due, true);
  setNow('2026-12-08T21:50:00+05:30');
  assert.equal(api('pushData', {}).due, true);
});

test('Apps Script backup starts the workflow once, only when a reminder is due', () => {
  const { api, sandbox, props, fetchCalls, setNow } = makeEnv('2026-12-08T22:00:00+05:30');
  const run = () => vm.runInContext('sendReminder()', sandbox);
  api('setup', { price: 62, defaultLiters: 1, startDate: '2026-12-08' });
  run();
  assert.equal(fetchCalls.length, 0);                         // no token set: does nothing
  props.GH_TOKEN = 'token'; props.GH_REPO = 'likith66/milk-tracker';
  run();
  assert.equal(fetchCalls.length, 0);                         // nobody is subscribed yet
  api('subscribe', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } }, device: 'test' });
  setNow('2026-12-08T10:00:00+05:30'); run();
  assert.equal(fetchCalls.length, 0);                         // too early in the day
  setNow('2026-12-08T22:05:00+05:30'); run();
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /repos\/likith66\/milk-tracker\/actions\/workflows\/notify\.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(fetchCalls[0].opts.payload), { ref: 'main', inputs: { auto: 'true' } });
  api('pushDone', { date: '2026-12-08', sent: 1, gone: [] }); run();
  assert.equal(fetchCalls.length, 1);                         // already sent tonight
});
