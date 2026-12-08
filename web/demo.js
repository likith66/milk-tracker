/* Demo backend: used when config.js has no apiUrl. It follows the same rules as apps-script/Code.gs,
   but keeps everything in this browser's localStorage, so the page can be tried before the sheet exists. */
(function () {
  'use strict';
  var C = window.MilkCalc;

  // Sample mode (?demo on a live site) keeps its data apart from the plain no-config demo.
  function sample() { return !!window.MILK_DEMO_SAMPLE; }
  function key() { return sample() ? 'milk-tracker:demo-sample' : 'milk-tracker:demo'; }

  function fresh() { return { settings: { defaultLiters: 1, startDate: '' }, entries: {}, prices: [], payments: [] }; }

  // A month and a bit of believable data: mostly the usual liter, a few exceptions, an upcoming
  // price change and a short payment for last month.
  function seed() {
    var t = today(), cur = C.monthOf(t), prev = C.addMonths(cur, -1), start = C.monthStart(prev);
    var db = fresh();
    db.settings = { defaultLiters: 1, startDate: start };
    db.prices = [{ from: start, price: 60 }, { from: C.monthStart(C.addMonths(cur, 1)), price: 65 }];
    fill(db);
    [[C.addDays(t, -2), 2], [C.addDays(t, -3), 0], [C.addDays(t, -6), 0.5], [C.addDays(t, -9), 1.5], [prev + '-10', 0], [prev + '-20', 2]]
      .forEach(function (x) { if (x[0] >= start && x[0] < t) db.entries[x[0]] = { date: x[0], liters: x[1], source: 'manual' }; });
    db.payments = [{ id: 'sample1', paidOn: C.monthStart(cur), forMonth: prev, amount: 1700, note: 'cash' }];
    return db;
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(key()); } catch (e) { /* storage blocked */ }
    if (raw) { try { return JSON.parse(raw) || fresh(); } catch (e) { /* fall through */ } }
    if (sample()) { var db = seed(); save(db); return db; }
    return fresh();
  }
  function save(db) { try { localStorage.setItem(key(), JSON.stringify(db)); } catch (e) { /* storage blocked */ } }

  function today() {
    var m = /^(\d{4}-\d{2}-\d{2})$/.exec(new URLSearchParams(location.search).get('today') || '');
    if (m && C.isValidDate(m[1])) return m[1];
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  }

  function fail(msg) { return { ok: false, error: msg }; }
  function liters(v) { var n = Number(v); return v === '' || v == null || !isFinite(n) || n < 0 || n > 50 ? null : Math.round(n * 100) / 100; }
  function amount(v) { var n = Number(v); return v === '' || v == null || !isFinite(n) || n <= 0 || n > 1e7 ? null : Math.round(n * 100) / 100; }

  function fill(db) {
    var s = db.settings;
    if (!s.startDate || !db.prices.length) return 0;
    var have = {};
    Object.keys(db.entries).forEach(function (d) { have[d] = true; });
    var missing = C.missingDates(have, s.startDate, today(), 400);
    missing.forEach(function (d) { db.entries[d] = { date: d, liters: s.defaultLiters, source: 'auto' }; });
    return missing.length;
  }

  function sortedPrices(db) { return db.prices.slice().sort(function (a, b) { return a.from < b.from ? -1 : 1; }); }
  function sortedPayments(db) {
    return db.payments.slice().sort(function (a, b) { return a.forMonth === b.forMonth ? (a.paidOn < b.paidOn ? -1 : 1) : (a.forMonth < b.forMonth ? -1 : 1); });
  }

  function stateOf(db, filled) {
    var s = db.settings;
    return {
      ok: true, today: today(), filled: filled,
      settings: { configured: !!(s.startDate && db.prices.length), defaultLiters: s.defaultLiters, startDate: s.startDate },
      entries: Object.keys(db.entries).sort().map(function (d) { return db.entries[d]; }),
      prices: sortedPrices(db), payments: sortedPayments(db)
    };
  }

  function run(action, d) {
    var db = load(), t = today();
    switch (action) {
      case 'state': var n = fill(db); save(db); return stateOf(db, n);
      case 'setup': {
        var price = amount(d.price), def = liters(d.defaultLiters), start = String(d.startDate || '');
        if (price === null) return fail('Enter the price per liter.');
        if (!def || def <= 0) return fail('Enter the daily default in liters, for example 1.');
        if (!C.isValidDate(start) || start > t) return fail('Pick a start date that is not in the future.');
        if (db.settings.startDate && db.prices.length) return fail('The tracker is already set up. Use Change price on the Money tab.');
        db.settings = { defaultLiters: def, startDate: start };
        db.prices = [{ from: start, price: price }];
        fill(db); save(db);
        return stateOf(db, 0);
      }
      case 'saveEntry': {
        var date = String(d.date || ''), l = liters(d.liters);
        if (!C.isValidDate(date)) return fail('That date is not valid.');
        if (date > t) return fail('You cannot log milk for a future day.');
        if (l === null) return fail('Enter liters between 0 and 50.');
        db.entries[date] = { date: date, liters: l, source: 'manual' };
        save(db);
        return { ok: true, entry: db.entries[date] };
      }
      case 'saveSettings': {
        var dl = liters(d.defaultLiters);
        if (!dl || dl <= 0) return fail('Enter the daily default in liters, for example 1.');
        db.settings.defaultLiters = dl; save(db);
        return { ok: true, defaultLiters: dl };
      }
      case 'addPrice': {
        var p = amount(d.price), from = String(d.from || '');
        if (p === null) return fail('Enter the new price per liter.');
        if (!C.isValidDate(from) || from > C.addDays(t, 366)) return fail('Pick a valid date for the new price to start.');
        db.prices = db.prices.filter(function (x) { return x.from !== from; });
        db.prices.push({ from: from, price: p });
        save(db);
        return { ok: true, prices: sortedPrices(db) };
      }
      case 'deletePrice':
        if (db.prices.length <= 1) return fail('At least one price must stay.');
        db.prices = db.prices.filter(function (x) { return x.from !== d.from; });
        save(db);
        return { ok: true, prices: sortedPrices(db) };
      case 'savePayment': {
        var amt = amount(d.amount), fm = String(d.forMonth || '');
        if (!C.isValidMonth(fm)) return fail('Pick the month this payment is for.');
        if (amt === null) return fail('Enter the amount you paid.');
        var paidOn = C.isValidDate(String(d.paidOn || '')) && d.paidOn <= t ? d.paidOn : t;
        var rec = { id: d.id || Math.random().toString(36).slice(2, 10), paidOn: paidOn, forMonth: fm, amount: amt, note: String(d.note || '').slice(0, 80) };
        var at = -1;
        db.payments.forEach(function (x, i) { if (x.id === rec.id) at = i; });
        if (d.id && at === -1) return fail('That payment no longer exists.');
        if (at >= 0) db.payments[at] = rec; else db.payments.push(rec);
        save(db);
        return { ok: true, payments: sortedPayments(db) };
      }
      case 'deletePayment':
        db.payments = db.payments.filter(function (x) { return x.id !== d.id; });
        save(db);
        return { ok: true, payments: sortedPayments(db) };
      default: return fail('Not available in demo mode.');
    }
  }

  window.MilkDemo = {
    call: function (action, data) {
      return new Promise(function (resolve) { setTimeout(function () { resolve(run(action, data || {})); }, 150); });
    }
  };
})();
