/* Pure date, price and balance logic. Used by the page (window.MilkCalc) and by the tests (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MilkCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY_MS = 86400000;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function parse(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  }

  function isValidDate(iso) {
    var p = parse(iso);
    if (!p) return false;
    var dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
    return dt.getUTCFullYear() === p.y && dt.getUTCMonth() === p.m - 1 && dt.getUTCDate() === p.d;
  }

  function isValidMonth(ym) {
    var m = /^(\d{4})-(\d{2})$/.exec(String(ym));
    return !!m && +m[2] >= 1 && +m[2] <= 12;
  }

  function utc(iso) { var p = parse(iso); return Date.UTC(p.y, p.m - 1, p.d); }

  function toISO(ms) {
    var dt = new Date(ms);
    return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
  }

  function addDays(iso, n) { return toISO(utc(iso) + n * DAY_MS); }
  function diffDays(a, b) { return Math.round((utc(b) - utc(a)) / DAY_MS); }

  function monthOf(iso) { return String(iso).slice(0, 7); }
  function monthStart(ym) { return ym + '-01'; }

  function daysInMonth(ym) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function monthEnd(ym) { return ym + '-' + pad2(daysInMonth(ym)); }

  function addMonths(ym, n) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n;
    y += Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    return y + '-' + pad2(m + 1);
  }

  function round2(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }
  function round3(x) { return Math.round((x + Number.EPSILON) * 1000) / 1000; }

  // prices: [{ from: 'yyyy-MM-dd', price: number }]. The latest price that has started on or
  // before the day applies. A day before the first price uses the first price.
  function priceFor(prices, iso) {
    if (!prices || !prices.length) return 0;
    var best = null, earliest = prices[0];
    for (var i = 0; i < prices.length; i++) {
      var p = prices[i];
      if (p.from < earliest.from) earliest = p;
      if (p.from <= iso && (!best || p.from >= best.from)) best = p;
    }
    return (best || earliest).price;
  }

  // An older entry needs a second confirmation: from an earlier month, or more than 7 days ago.
  function needsConfirm(entryIso, todayIso) {
    return monthOf(entryIso) < monthOf(todayIso) || diffDays(entryIso, todayIso) > 7;
  }

  // Days from startIso up to yesterday that have no entry. Today is never auto-filled.
  function missingDates(have, startIso, todayIso, limit) {
    var out = [], last = addDays(todayIso, -1), d = startIso;
    limit = limit || 400;
    while (d <= last && out.length < limit) {
      if (!have[d]) out.push(d);
      d = addDays(d, 1);
    }
    return out;
  }

  // Per-month totals with a running balance. Positive balance = still owed to the farm,
  // negative = paid ahead. Entries after today are ignored.
  function summarize(entries, prices, payments, todayIso) {
    var by = {};
    function bucket(ym) {
      return by[ym] || (by[ym] = { month: ym, liters: 0, cost: 0, paid: 0, days: 0, noMilkDays: 0 });
    }
    entries.forEach(function (e) {
      if (e.date > todayIso) return;
      var b = bucket(monthOf(e.date));
      b.liters += e.liters;
      b.cost += e.liters * priceFor(prices, e.date);
      b.days++;
      if (e.liters === 0) b.noMilkDays++;
    });
    payments.forEach(function (p) { bucket(p.forMonth).paid += p.amount; });

    var keys = Object.keys(by).sort();
    if (!keys.length) return { months: [], byMonth: {} };
    var cur = monthOf(todayIso), end = keys[keys.length - 1] > cur ? keys[keys.length - 1] : cur;
    var list = [], run = 0;
    for (var ym = keys[0]; ym <= end; ym = addMonths(ym, 1)) {
      var b = bucket(ym);
      b.liters = round3(b.liters);
      b.cost = round2(b.cost);
      b.paid = round2(b.paid);
      b.carryIn = round2(run);
      run += b.cost - b.paid;
      b.balance = round2(run);
      list.push(b);
    }
    return { months: list, byMonth: by };
  }

  // Days of a month that have started, newest first.
  function daysOfMonth(ym, todayIso) {
    var last = monthEnd(ym) < todayIso ? monthEnd(ym) : todayIso, out = [];
    for (var d = last; d >= monthStart(ym); d = addDays(d, -1)) out.push(d);
    return out;
  }

  return {
    parse: parse, isValidDate: isValidDate, isValidMonth: isValidMonth,
    addDays: addDays, diffDays: diffDays, monthOf: monthOf, monthStart: monthStart,
    monthEnd: monthEnd, daysInMonth: daysInMonth, addMonths: addMonths,
    round2: round2, round3: round3, priceFor: priceFor, needsConfirm: needsConfirm,
    missingDates: missingDates, summarize: summarize, daysOfMonth: daysOfMonth
  };
});
