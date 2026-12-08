/**
 * Milk Tracker backend (Google Apps Script, bound to your Google Sheet).
 *
 * 1. A JSON API used by the web page, locked by a passphrase (APP_KEY script property).
 * 2. Auto-fill: any past day with no entry gets the default liters. It runs from a GitHub
 *    Actions job after midnight, from an optional Apps Script trigger, and whenever the page loads.
 * 3. Browser notifications: the page saves each browser's push subscription here, and a GitHub
 *    Actions job (.github/workflows/notify.yml) asks for tonight's message and sends it.
 *
 * Tabs: Entries (one row per day), Prices (price per liter and the date it starts),
 * Payments (what you paid, and for which month), Settings, Subscriptions.
 * Message text is hardcoded below.
 */

/* ------------------------------ settings ------------------------------ */

var SHEET_ENTRIES = 'Entries';
var SHEET_PRICES = 'Prices';
var SHEET_PAYMENTS = 'Payments';
var SHEET_SETTINGS = 'Settings';
var SHEET_SUBS = 'Subscriptions';
var ENTRY_HEADERS = ['Date', 'Liters', 'Source', 'UpdatedAt'];
var PRICE_HEADERS = ['EffectiveFrom', 'PricePerLiter'];
var PAYMENT_HEADERS = ['ID', 'PaidOn', 'ForMonth', 'Amount', 'Note'];
var SETTING_HEADERS = ['Key', 'Value'];
var SUB_HEADERS = ['Endpoint', 'P256dh', 'Auth', 'Device', 'Added'];

var MAX_SUBS = 20;
var MAX_LITERS = 50;
var MAX_FILL_DAYS = 400;
var MIN_DATE = '2020-01-01';
var REMINDER_EARLIEST_HOUR = 21;     // automatic runs never send before this hour (script time zone); manual runs can
var SKIP_REMINDER_IF_LOGGED = true;  // no 10 pm reminder if you already logged today yourself
var PAYMENT_REMINDER_DAYS = [5, 6];  // on these days of the month, the reminder also asks for last month's payment

/* ------------------------------ pure helpers ------------------------------ */

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function parseIso_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}

function validDate_(s) {
  var p = parseIso_(s);
  if (!p) return false;
  var dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
  return dt.getUTCFullYear() === p.y && dt.getUTCMonth() === p.m - 1 && dt.getUTCDate() === p.d;
}

function validMonth_(s) {
  var m = /^(\d{4})-(\d{2})$/.exec(String(s));
  return !!m && +m[2] >= 1 && +m[2] <= 12;
}

function addDays_(iso, n) {
  var p = parseIso_(iso);
  var dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return dt.getUTCFullYear() + '-' + pad2_(dt.getUTCMonth() + 1) + '-' + pad2_(dt.getUTCDate());
}

function monthOf_(iso) { return String(iso).slice(0, 7); }

function prevMonth_(ym) {
  var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1;
  if (m === 0) { y--; m = 12; }
  return y + '-' + pad2_(m);
}

function round2_(x) { return Math.round((x + 1e-9) * 100) / 100; }

// Liters from the page or sheet: a number from 0 to MAX_LITERS, rounded to 2 decimals, else null.
function cleanLiters_(v) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
  var n = Number(v);
  if (!isFinite(n) || n < 0 || n > MAX_LITERS) return null;
  return Math.round(n * 100) / 100;
}

// Money from the page: a positive number up to ten million, rounded to 2 decimals, else null.
function cleanAmount_(v) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
  var n = Number(v);
  if (!isFinite(n) || n <= 0 || n > 10000000) return null;
  return round2_(n);
}

function cleanNote_(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
}

// Days from startIso up to yesterday that have no entry. Today is never auto-filled.
function missingDates_(have, startIso, todayIso, limit) {
  var out = [], last = addDays_(todayIso, -1), d = startIso;
  while (d <= last && out.length < (limit || MAX_FILL_DAYS)) {
    if (!have[d]) out.push(d);
    d = addDays_(d, 1);
  }
  return out;
}

function fmtLiters_(n) { return String(Math.round(Number(n) * 100) / 100); }

// The text of the 10 pm notification. paymentDue adds a line about last month's payment.
function composePush_(defaultLiters, paymentDue) {
  return {
    title: '🥛 Milk today?',
    body: 'Default is ' + fmtLiters_(defaultLiters) + ' L. Tap to mark more, less or none.' +
      (paymentDue ? ' Last month\'s payment is not recorded yet.' : '')
  };
}

// Accepts only a well-formed Web Push subscription from the page.
function validSubscription_(sub) {
  if (!sub || typeof sub !== 'object' || !sub.keys) return null;
  var endpoint = String(sub.endpoint || ''), p256dh = String(sub.keys.p256dh || ''), auth = String(sub.keys.auth || '');
  var b64 = /^[A-Za-z0-9_-]+=*$/;
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 1000) return null;
  if (!b64.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) return null;
  if (!b64.test(auth) || auth.length < 16 || auth.length > 30) return null;
  return { endpoint: endpoint, keys: { p256dh: p256dh, auth: auth } };
}

function safeEqual_(a, b) {
  a = String(a); b = String(b);
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function userError_(msg) { var e = new Error(msg); e.userError = msg; return e; }

/* ------------------------------ sheet access ------------------------------ */

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function tz_() { return Session.getScriptTimeZone(); }
function todayStr_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }
function nowStr_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm'); }

// Dates and months are kept as plain text so Sheets never turns them into date cells. If someone
// types a real date into the sheet anyway, these two readers still understand it.
function normDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim();
}

function normMonth_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'yyyy-MM');
  return String(v == null ? '' : v).trim();
}

function ensureSheet_(name, headers, textCols) {
  var sh = ss_().getSheetByName(name) || ss_().insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    (textCols || []).forEach(function (c) {
      sh.getRange(2, c, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');
    });
  }
  return sh;
}

function ensureAll_() {
  ensureSheet_(SHEET_ENTRIES, ENTRY_HEADERS, [1, 3, 4]);
  ensureSheet_(SHEET_PRICES, PRICE_HEADERS, [1]);
  ensureSheet_(SHEET_PAYMENTS, PAYMENT_HEADERS, [1, 2, 3, 5]);
  ensureSheet_(SHEET_SETTINGS, SETTING_HEADERS, [1, 2]);
  ensureSheet_(SHEET_SUBS, SUB_HEADERS, [1, 2, 3, 4, 5]);
}

function setup() {
  ensureAll_();
  if (!PropertiesService.getScriptProperties().getProperty('APP_KEY')) {
    Logger.log('Set the APP_KEY script property (Project Settings > Script properties) before using the web page.');
  }
  return 'Tabs are ready.';
}

// Appends rows, with the given columns stored as text.
function appendRows_(sh, rows, textCols) {
  if (!rows.length) return;
  var first = sh.getLastRow() + 1;
  textCols.forEach(function (c) { sh.getRange(first, c, rows.length, 1).setNumberFormat('@'); });
  sh.getRange(first, 1, rows.length, rows[0].length).setValues(rows);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function readSettings_() {
  var sh = ss_().getSheetByName(SHEET_SETTINGS);
  var map = {};
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { map[String(r[0]).trim()] = r[1]; });
  }
  var def = cleanLiters_(map.defaultLiters);
  return {
    defaultLiters: def && def > 0 ? def : 1,
    startDate: validDate_(normDate_(map.startDate)) ? normDate_(map.startDate) : ''
  };
}

function writeSetting_(key, value) {
  var sh = ensureSheet_(SHEET_SETTINGS, SETTING_HEADERS, [1, 2]);
  var last = sh.getLastRow();
  if (last >= 2) {
    var keys = sh.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0]).trim() === key) {
        sh.getRange(i + 2, 2).setNumberFormat('@').setValue(String(value));
        return;
      }
    }
  }
  appendRows_(sh, [[key, String(value)]], [1, 2]);
}

// Later rows win when a day appears twice (for example after a hand edit in the sheet).
function readEntries_() {
  var sh = ss_().getSheetByName(SHEET_ENTRIES);
  if (!sh || sh.getLastRow() < 2) return [];
  var by = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, ENTRY_HEADERS.length).getValues().forEach(function (r) {
    var date = normDate_(r[0]), liters = cleanLiters_(r[1]);
    if (!validDate_(date) || liters === null) return;
    by[date] = { date: date, liters: liters, source: String(r[2]) === 'manual' ? 'manual' : 'auto' };
  });
  return Object.keys(by).sort().map(function (d) { return by[d]; });
}

function readPrices_() {
  var sh = ss_().getSheetByName(SHEET_PRICES);
  if (!sh || sh.getLastRow() < 2) return [];
  var by = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
    var from = normDate_(r[0]), price = Number(r[1]);
    if (!validDate_(from) || !isFinite(price) || price <= 0) return;
    by[from] = { from: from, price: round2_(price) };
  });
  return Object.keys(by).sort().map(function (d) { return by[d]; });
}

function readPayments_() {
  var sh = ss_().getSheetByName(SHEET_PAYMENTS);
  if (!sh || sh.getLastRow() < 2) return [];
  var out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, PAYMENT_HEADERS.length).getValues().forEach(function (r) {
    var forMonth = normMonth_(r[2]), amount = Number(r[3]);
    if (!r[0] || !validMonth_(forMonth) || !isFinite(amount) || amount <= 0) return;
    out.push({ id: String(r[0]), paidOn: normDate_(r[1]), forMonth: forMonth, amount: round2_(amount), note: String(r[4] || '') });
  });
  return out.sort(function (a, b) { return a.forMonth < b.forMonth ? -1 : a.forMonth > b.forMonth ? 1 : a.paidOn < b.paidOn ? -1 : 1; });
}

function isConfigured_(settings, prices) { return !!settings.startDate && prices.length > 0; }

/* ------------------------------ web API ------------------------------ */

function doGet() {
  return json_({ ok: true, service: 'milk-tracker' });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    if (!checkKey_(req.key)) out = { ok: false, error: 'unauthorized' };
    else out = route_(String(req.action), req.data && typeof req.data === 'object' ? req.data : {});
  } catch (err) {
    if (err && err.userError) out = { ok: false, error: err.userError };
    else { console.error(err); out = { ok: false, error: 'Something went wrong.' }; }
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkKey_(key) {
  var cache = CacheService.getScriptCache();
  if (Number(cache.get('fails') || 0) >= 20) return false; // paused for a few minutes after repeated misses
  var stored = PropertiesService.getScriptProperties().getProperty('APP_KEY');
  var ok = !!stored && typeof key === 'string' && key.length > 0 && safeEqual_(stored, key);
  if (!ok) cache.put('fails', String(Number(cache.get('fails') || 0) + 1), 600);
  return ok;
}

function route_(action, data) {
  ensureAll_();
  switch (action) {
    case 'state': return stateJson_();
    case 'setup': return setupApp_(data);
    case 'saveEntry': return saveEntry_(data);
    case 'saveSettings': return saveSettings_(data);
    case 'addPrice': return addPrice_(data);
    case 'deletePrice': return deletePrice_(data);
    case 'savePayment': return savePayment_(data);
    case 'deletePayment': return deletePayment_(data);
    case 'fill': return { ok: true, filled: fillMissing_(), today: todayStr_() };
    case 'subscribe': return subscribe_(data);
    case 'unsubscribe': removeSubs_([String(data.endpoint || '')]); return { ok: true };
    case 'pushData': return pushData_(!!data.test, !!data.force);
    case 'pushDone': return pushDone_(data);
    default: return { ok: false, error: 'Unknown action.' };
  }
}

function stateJson_() {
  var filled = fillMissing_();
  var settings = readSettings_(), prices = readPrices_();
  return {
    ok: true, today: todayStr_(), filled: filled,
    settings: { configured: isConfigured_(settings, prices), defaultLiters: settings.defaultLiters, startDate: settings.startDate },
    entries: readEntries_(), prices: prices, payments: readPayments_()
  };
}

// First run: the price per liter is asked once, here.
function setupApp_(data) {
  var price = cleanAmount_(data.price);
  var def = cleanLiters_(data.defaultLiters);
  var start = String(data.startDate || '');
  if (price === null) throw userError_('Enter the price per liter.');
  if (!def || def <= 0) throw userError_('Enter the daily default in liters, for example 1.');
  if (!validDate_(start) || start < MIN_DATE || start > todayStr_()) throw userError_('Pick a start date that is not in the future.');
  withLock_(function () {
    if (isConfigured_(readSettings_(), readPrices_())) throw userError_('The tracker is already set up. Use Change price on the Money tab.');
    writeSetting_('defaultLiters', def);
    writeSetting_('startDate', start);
    appendRows_(ensureSheet_(SHEET_PRICES, PRICE_HEADERS, [1]), [[start, price]], [1]);
  });
  return stateJson_();
}

function saveEntry_(data) {
  var date = String(data.date || ''), liters = cleanLiters_(data.liters), today = todayStr_();
  if (!validDate_(date) || date < MIN_DATE) throw userError_('That date is not valid.');
  if (date > today) throw userError_('You cannot log milk for a future day.');
  if (liters === null) throw userError_('Enter liters between 0 and ' + MAX_LITERS + '.');
  withLock_(function () {
    var sh = ensureSheet_(SHEET_ENTRIES, ENTRY_HEADERS, [1, 3, 4]);
    var row = [date, liters, 'manual', nowStr_()], last = sh.getLastRow(), found = 0;
    if (last >= 2) {
      var dates = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < dates.length; i++) if (normDate_(dates[i][0]) === date) found = i + 2; // last match wins
    }
    if (found) {
      sh.getRange(found, 1, 1, 4).setValues([row]);
      sh.getRange(found, 1).setNumberFormat('@').setValue(date);
    } else {
      appendRows_(sh, [row], [1, 3, 4]);
    }
  });
  return { ok: true, entry: { date: date, liters: liters, source: 'manual' } };
}

function saveSettings_(data) {
  var def = cleanLiters_(data.defaultLiters);
  if (!def || def <= 0) throw userError_('Enter the daily default in liters, for example 1.');
  withLock_(function () { writeSetting_('defaultLiters', def); });
  return { ok: true, defaultLiters: def };
}

function addPrice_(data) {
  var from = String(data.from || ''), price = cleanAmount_(data.price), today = todayStr_();
  if (price === null) throw userError_('Enter the new price per liter.');
  if (!validDate_(from) || from < MIN_DATE || from > addDays_(today, 366)) throw userError_('Pick a valid date for the new price to start.');
  withLock_(function () {
    var sh = ensureSheet_(SHEET_PRICES, PRICE_HEADERS, [1]);
    var last = sh.getLastRow(), found = 0;
    if (last >= 2) {
      var froms = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < froms.length; i++) if (normDate_(froms[i][0]) === from) found = i + 2;
    }
    if (found) sh.getRange(found, 2).setValue(price);
    else appendRows_(sh, [[from, price]], [1]);
  });
  return { ok: true, prices: readPrices_() };
}

function deletePrice_(data) {
  var from = String(data.from || '');
  withLock_(function () {
    var prices = readPrices_();
    if (prices.length <= 1) throw userError_('At least one price must stay.');
    var sh = ss_().getSheetByName(SHEET_PRICES);
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = vals.length - 1; i >= 0; i--) if (normDate_(vals[i][0]) === from) sh.deleteRow(i + 2);
  });
  return { ok: true, prices: readPrices_() };
}

function savePayment_(data) {
  var forMonth = String(data.forMonth || ''), amount = cleanAmount_(data.amount), today = todayStr_();
  var paidOn = validDate_(String(data.paidOn || '')) ? String(data.paidOn) : today;
  if (!validMonth_(forMonth)) throw userError_('Pick the month this payment is for.');
  if (amount === null) throw userError_('Enter the amount you paid.');
  if (paidOn > today) paidOn = today;
  var note = cleanNote_(data.note), id = String(data.id || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 36);
  withLock_(function () {
    var sh = ensureSheet_(SHEET_PAYMENTS, PAYMENT_HEADERS, [1, 2, 3, 5]);
    var last = sh.getLastRow(), found = 0;
    if (id && last >= 2) {
      var ids = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) found = i + 2;
    }
    if (id && !found) throw userError_('That payment no longer exists.');
    var row = [id || Utilities.getUuid().slice(0, 8), paidOn, forMonth, amount, note];
    if (found) {
      sh.getRange(found, 1, 1, 5).setNumberFormat('@').setValues([row]);
      sh.getRange(found, 4).setNumberFormat('General').setValue(amount);
    } else {
      appendRows_(sh, [row], [1, 2, 3, 5]);
    }
  });
  return { ok: true, payments: readPayments_() };
}

function deletePayment_(data) {
  var id = String(data.id || '');
  withLock_(function () {
    var sh = ss_().getSheetByName(SHEET_PAYMENTS);
    if (!sh || sh.getLastRow() < 2) return;
    var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === id) sh.deleteRow(i + 2);
  });
  return { ok: true, payments: readPayments_() };
}

/* ------------------------------ auto-fill ------------------------------ */

// Gives every day from the start date up to yesterday that has no entry the default liters.
// Safe to run any number of times. Returns how many days it filled.
function fillMissing_() {
  var settings = readSettings_();
  if (!settings.startDate || !readPrices_().length) return 0;
  return withLock_(function () {
    var have = {};
    readEntries_().forEach(function (e) { have[e.date] = true; });
    var missing = missingDates_(have, settings.startDate, todayStr_(), MAX_FILL_DAYS);
    if (!missing.length) return 0;
    var now = nowStr_();
    appendRows_(ensureSheet_(SHEET_ENTRIES, ENTRY_HEADERS, [1, 3, 4]),
      missing.map(function (d) { return [d, settings.defaultLiters, 'auto', now]; }), [1, 3, 4]);
    return missing.length;
  });
}

// For the Apps Script time trigger (menu: Milk > Install midnight auto-fill trigger).
function autoFill() { fillMissing_(); }

/* ------------------------------ browser notifications ------------------------------ */

function readSubs_() {
  var sh = ss_().getSheetByName(SHEET_SUBS);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues()
    .map(function (r, i) { return { row: i + 2, endpoint: String(r[0]), keys: { p256dh: String(r[1]), auth: String(r[2]) } }; })
    .filter(function (s) { return s.endpoint; });
}

function subscribe_(data) {
  var sub = validSubscription_(data.subscription);
  if (!sub) return { ok: false, error: 'That browser subscription looks invalid.' };
  withLock_(function () {
    var sh = ensureSheet_(SHEET_SUBS, SUB_HEADERS, [1, 2, 3, 4, 5]);
    var device = String(data.device || '').replace(/[\r\n\t]+/g, ' ').slice(0, 80);
    var row = [sub.endpoint, sub.keys.p256dh, sub.keys.auth, device, todayStr_()];
    var existing = readSubs_().filter(function (s) { return s.endpoint === sub.endpoint; })[0];
    if (existing) {
      sh.getRange(existing.row, 1, 1, row.length).setNumberFormat('@').setValues([row]);
    } else {
      if (readSubs_().length >= MAX_SUBS) throw userError_('Too many browsers are subscribed. Remove some rows from the Subscriptions tab.');
      appendRows_(sh, [row], [1, 2, 3, 4, 5]);
    }
  });
  return { ok: true };
}

function removeSubs_(endpoints) {
  var gone = {};
  endpoints.forEach(function (e) { if (e) gone[e] = true; });
  var sh = ss_().getSheetByName(SHEET_SUBS);
  if (!sh) return;
  readSubs_().filter(function (s) { return gone[s.endpoint]; }).reverse()
    .forEach(function (s) { sh.deleteRow(s.row); }); // bottom up so row numbers stay valid
}

// True on the reminder days when last month had milk but no payment is recorded for it.
function paymentDue_(today, entries, payments) {
  var day = Number(today.slice(8, 10));
  if (PAYMENT_REMINDER_DAYS.indexOf(day) === -1) return false;
  var pm = prevMonth_(monthOf_(today));
  var hadMilk = entries.some(function (e) { return monthOf_(e.date) === pm && e.liters > 0; });
  var paid = payments.some(function (p) { return p.forMonth === pm; });
  return hadMilk && !paid;
}

// What the notify job should send now. due is false when there is nothing to send.
// Automatic runs also skip a day that was already sent, so the 10:30 backup doesn't repeat
// the 10:00 one; a manual run (force) always sends.
function pushData_(test, force) {
  var today = todayStr_();
  var subs = readSubs_().map(function (s) { return { endpoint: s.endpoint, keys: s.keys }; });
  if (test) {
    return { ok: true, due: true, date: today, title: '🥛 Test notification', body: 'Milk reminders are working on this device.', subscriptions: subs };
  }
  if (!force && Number(Utilities.formatDate(new Date(), tz_(), 'H')) < REMINDER_EARLIEST_HOUR) {
    return { ok: true, due: false, reason: 'early', date: today, subscriptions: [] }; // e.g. a run GitHub started hours late
  }
  var settings = readSettings_();
  if (!isConfigured_(settings, readPrices_())) return { ok: true, due: false, reason: 'setup', date: today, subscriptions: [] };
  var entries = readEntries_();
  var mine = entries.filter(function (e) { return e.date === today && e.source === 'manual'; })[0];
  if (SKIP_REMINDER_IF_LOGGED && mine && !force) return { ok: true, due: false, reason: 'logged', date: today, subscriptions: [] };
  if (PropertiesService.getScriptProperties().getProperty('PUSH_SENT_ON') === today && !force) {
    return { ok: true, due: false, reason: 'sent', date: today, subscriptions: [] };
  }
  var msg = composePush_(settings.defaultLiters, paymentDue_(today, entries, readPayments_()));
  return { ok: true, due: true, date: today, title: msg.title, body: msg.body, subscriptions: subs };
}

function pushDone_(data) {
  if (Array.isArray(data.gone)) removeSubs_(data.gone.map(String).slice(0, MAX_SUBS));
  if (!data.test && data.sent > 0 && data.date === todayStr_()) {
    PropertiesService.getScriptProperties().setProperty('PUSH_SENT_ON', data.date);
  }
  return { ok: true };
}

// Optional backup: with the GH_TOKEN and GH_REPO script properties set, a daily trigger around
// 10 pm starts the reminder workflow directly, in case GitHub's own schedule runs late.
// Nothing is sent twice: the job skips tonight if it was already sent or you already logged.
function dispatchPushJob_() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('GH_TOKEN'), repo = props.getProperty('GH_REPO');
  if (!token || !repo) return null;
  var job = pushData_(false, false);
  if (!job.due || !job.subscriptions.length) return null;
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/actions/workflows/notify.yml/dispatches', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: 'main', inputs: { auto: 'true' } })
  });
  return res.getResponseCode() === 204 ? null : 'Starting the reminder job failed (HTTP ' + res.getResponseCode() + ').';
}

function sendReminder() {
  var problem = dispatchPushJob_();
  if (problem) console.error(problem);
}

/* ------------------------------ menu and triggers ------------------------------ */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Milk')
    .addItem('Set up tabs', 'menuSetup_')
    .addItem('Fill missing days now', 'menuFill_')
    .addItem('Install daily triggers', 'installTriggers')
    .addToUi();
}

function menuSetup_() { SpreadsheetApp.getUi().alert(setup()); }

function menuFill_() {
  var n = fillMissing_();
  SpreadsheetApp.getUi().alert(n ? 'Filled ' + n + ' missing day(s) with the default.' : 'Nothing to fill.');
}

// Two daily triggers, both backups for the GitHub Actions jobs: auto-fill (between midnight and 1 am)
// and the reminder start (between 10 and 11 pm; it does nothing unless GH_TOKEN and GH_REPO are set).
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'autoFill' || fn === 'sendReminder') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('autoFill').timeBased().everyDays(1).atHour(0).create();
  ScriptApp.newTrigger('sendReminder').timeBased().everyDays(1).atHour(22).create();
  try { SpreadsheetApp.getUi().alert('Daily triggers installed: auto-fill at about 00:00 and reminder backup at about 22:00 (' + tz_() + ').'); } catch (e) { /* run from the editor */ }
}
