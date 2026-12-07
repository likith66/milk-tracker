(function () {
  'use strict';

  var C = window.MilkCalc;
  var cfg = window.MILK_CONFIG || {};
  var DEMO = !cfg.apiUrl;
  var KEY_STORE = 'milk-tracker:key';
  var PUSH_STORE = 'milk-tracker:push-endpoint';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  var state = { key: '', data: null, byDate: {}, summary: { months: [], byMonth: {} }, tab: 'days', month: '', loadedAt: 0, busy: false };

  /* ---------- helpers ---------- */
  function $(id) { return document.getElementById(id); }

  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (attrs[k] == null) return;
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }

  function store(op, key, val) {
    try {
      if (op === 'get') return localStorage.getItem(key);
      if (op === 'set') localStorage.setItem(key, val);
      if (op === 'del') localStorage.removeItem(key);
    } catch (e) { /* storage can be blocked; the page still works without it */ }
    return null;
  }

  function trim(n) { return String(Math.round(n * 100) / 100); }
  function fmtL(n) { return n === 0 ? 'No milk' : trim(n) + ' L'; }

  function inr(n) {
    var neg = n < 0, a = Math.abs(n);
    var s = '₹' + a.toLocaleString('en-IN', { minimumFractionDigits: Math.abs(a % 1) > 0.0001 ? 2 : 0, maximumFractionDigits: 2 });
    return neg ? '−' + s : s;
  }

  function dow(iso) { var p = C.parse(iso); return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay(); }
  function dateLabel(iso) { var p = C.parse(iso); return DAYS[dow(iso)].slice(0, 3) + ' ' + p.d + ' ' + MONTHS[p.m - 1].slice(0, 3); }
  function longDate(iso) { var p = C.parse(iso); return DAYS[dow(iso)] + ' ' + p.d + ' ' + MONTHS[p.m - 1]; }
  function fullDate(iso) { var p = C.parse(iso); return p.d + ' ' + MONTHS[p.m - 1] + ' ' + p.y; }
  function monthName(ym) { return MONTHS[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4); }
  function monthOnly(ym) { return MONTHS[+ym.slice(5, 7) - 1]; }

  function clientToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  }

  function say(msg, isErr) {
    var s = $('status');
    s.textContent = msg || '';
    s.className = isErr ? 'err' : '';
    if (msg && !isErr) setTimeout(function () { if (s.textContent === msg) s.textContent = ''; }, 2500);
  }

  function showError(id, msg) {
    var el = $(id);
    el.hidden = !msg;
    el.textContent = msg || '';
  }

  function openDialog(dlg) { if (!dlg.open) dlg.showModal(); }

  /* ---------- data layer ---------- */
  async function call(action, data) {
    if (DEMO) return window.MilkDemo.call(action, data).then(unwrap);
    var res = await fetch(cfg.apiUrl, {
      method: 'POST',
      // text/plain avoids a CORS preflight, which Apps Script web apps cannot answer.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: state.key, action: action, data: data || {} })
    });
    if (!res.ok) throw new Error('The server answered ' + res.status + '.');
    return unwrap(await res.json());
  }

  function unwrap(json) {
    if (!json.ok) {
      var err = new Error(json.error === 'unauthorized' ? 'Wrong passphrase.' : (json.error || 'Something went wrong.'));
      err.code = json.error;
      throw err;
    }
    return json;
  }

  async function withAuth(fn) {
    for (var attempt = 0; attempt < 3; attempt++) {
      if (!DEMO && !state.key) await askKey(attempt > 0);
      try { return await fn(); }
      catch (e) {
        if (e.code === 'unauthorized') { state.key = ''; store('del', KEY_STORE); continue; }
        throw e;
      }
    }
    throw new Error('Wrong passphrase.');
  }

  function askKey(wasWrong) {
    return new Promise(function (resolve) {
      var dlg = $('unlock'), form = $('unlock-form');
      showError('unlock-error', wasWrong ? 'That passphrase did not work. Try again.' : '');
      form.onsubmit = function () {
        state.key = form.elements.key.value;
        store('set', KEY_STORE, state.key);
        form.reset();
        resolve();
      };
      dlg.oncancel = function (ev) { ev.preventDefault(); };
      openDialog(dlg);
    });
  }

  // Runs a write: one at a time, with a status message. Returns the server's answer, or null after an error.
  async function write(action, data) {
    if (state.busy) return null;
    state.busy = true;
    say('Saving…');
    try {
      var json = await withAuth(function () { return call(action, data); });
      say('Saved');
      return json;
    } catch (e) {
      say(e.message || 'Could not save.', true);
      e.shown = true;
      throw e;
    } finally {
      state.busy = false;
    }
  }

  async function refresh(quiet) {
    var slow = setTimeout(function () { say('Still working. The sheet can take a few seconds to wake up.'); }, 5000);
    try {
      var json = await withAuth(function () { return call('state'); });
      applyState(json);
      if (!quiet) say('');
    } catch (e) {
      say(e.message || 'Could not load your data.', true);
    }
    clearTimeout(slow);
    $('view').removeAttribute('aria-busy');
    document.body.classList.add('loaded');
    setTimeout(function () { document.body.classList.remove('loaded'); }, 600);
  }

  function applyState(json) {
    state.data = json;
    state.loadedAt = Date.now();
    var cur = C.monthOf(json.today);
    if (!state.month || state.month > cur) state.month = cur;
    render();
    if (!json.settings.configured) openSetup();
  }

  function upsertEntry(entry) {
    var list = state.data.entries.filter(function (e) { return e.date !== entry.date; });
    list.push(entry);
    list.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    state.data.entries = list;
  }

  /* ---------- render ---------- */
  function rebuild() {
    var d = state.data;
    state.byDate = {};
    d.entries.forEach(function (e) { state.byDate[e.date] = e; });
    state.summary = C.summarize(d.entries, d.prices, d.payments, d.today);
  }

  function render() {
    if (!state.data) return;
    rebuild();
    renderToday();
    renderDue();
    renderView();
  }

  function setGlass(liters, pending) {
    // Two liters or more fills the glass; the level is only a picture, not a measurement.
    var level = Math.max(0, Math.min(liters / 2, 1));
    var y = 142 - level * 118;
    var milk = $('glass-milk'), top = $('glass-top');
    milk.setAttribute('y', level === 0 ? 150 : y);
    top.setAttribute('y', level === 0 ? 150 : y);
    $('today').setAttribute('data-state', pending ? 'pending' : 'logged');
  }

  function renderToday() {
    var d = state.data, t = d.today, def = d.settings.defaultLiters, e = state.byDate[t];
    $('today-date').textContent = longDate(t);
    if (e) {
      $('today-main').textContent = e.liters === 0 ? 'No milk today' : trim(e.liters) + ' L today';
      $('today-sub').textContent = e.source === 'manual' ? 'Logged by you' : 'Filled automatically';
      setGlass(e.liters, false);
    } else {
      $('today-main').textContent = 'Not logged yet';
      $('today-sub').textContent = 'If you do nothing, ' + trim(def) + ' L is added at midnight.';
      setGlass(def, true);
    }
    var qd = $('q-default'), qn = $('q-none'), qo = $('q-other'), on = d.settings.configured;
    qd.textContent = 'Took my usual ' + trim(def) + ' L';
    [qd, qn, qo].forEach(function (b) { b.disabled = !on; });
    var mine = e && e.source === 'manual';
    qd.setAttribute('aria-pressed', String(!!mine && e.liters === def));
    qn.setAttribute('aria-pressed', String(!!mine && e.liters === 0));
    qo.setAttribute('aria-pressed', String(!!mine && e.liters !== def && e.liters !== 0));
    var cur = state.summary.byMonth[C.monthOf(t)];
    var line = $('month-line');
    line.textContent = '';
    if (cur && on) {
      line.appendChild(document.createTextNode('This month so far: '));
      line.appendChild(h('b', { text: trim(cur.liters) + ' L' }));
      line.appendChild(document.createTextNode(' · '));
      line.appendChild(h('b', { text: inr(cur.cost) }));
    }
  }

  function renderDue() {
    var host = $('due'), d = state.data, s = state.summary;
    host.textContent = '';
    if (!d.settings.configured) return;
    var t = d.today, cur = C.monthOf(t), prev = C.addMonths(cur, -1);
    var P = s.byMonth[prev], U = s.byMonth[cur];

    if (!s.months.length) {
      host.appendChild(h('div', { class: 'due-card' },
        h('div', { class: 'eyebrow', style: 'color:var(--ink-2)', text: 'What you owe' }),
        h('div', { class: 'amount', text: inr(0) }),
        h('div', { class: 'lines' }, h('div', { text: 'Nothing is logged yet. Your first bill comes after the month ends.' }))));
      return;
    }

    var day = +t.slice(8, 10);
    if (P && P.cost > 0 && P.paid === 0 && day >= 5) {
      host.appendChild(h('p', { class: 'nudge' },
        h('span', { text: 'Time to record what you paid for ' + monthOnly(prev) + '.' }),
        h('button', { type: 'button', class: 'btn small primary', text: 'Record payment', onclick: function () { openPayment(null, prev); } })));
    }

    var card = h('div', { class: 'due-card' });
    if (!P) {
      card.appendChild(h('div', { class: 'eyebrow', style: 'color:var(--ink-2)', text: monthName(cur) + ' so far' }));
      card.appendChild(h('div', { class: 'amount', text: inr(U ? U.cost : 0) }));
      card.appendChild(h('div', { class: 'lines' },
        h('div', { text: (U ? trim(U.liters) : '0') + ' L so far. This is your first month, so the bill is due early next month.' })));
    } else {
      var bal = P.balance;
      card.appendChild(h('div', { class: 'eyebrow', style: 'color:var(--ink-2)', text: 'To pay for ' + monthOnly(prev) }));
      card.appendChild(h('div', { class: 'amount' + (bal <= 0 ? ' ok' : ''), text: bal > 0 ? inr(bal) : 'All settled' }));
      var lines = h('div', { class: 'lines' });
      if (P.carryIn !== 0) lines.appendChild(h('div', null, h('span', { text: P.carryIn > 0 ? 'Left over from earlier' : 'Paid ahead earlier' }), h('b', { text: inr(Math.abs(P.carryIn)) })));
      lines.appendChild(h('div', null, h('span', { text: monthOnly(prev) + ' milk (' + trim(P.liters) + ' L)' }), h('b', { text: inr(P.cost) })));
      if (P.paid > 0) lines.appendChild(h('div', null, h('span', { text: 'You paid' }), h('b', { text: '− ' + inr(P.paid) })));
      if (bal < 0) lines.appendChild(h('div', null, h('span', { text: 'Paid ahead, taken off next month' }), h('b', { text: inr(-bal) })));
      card.appendChild(lines);
    }
    card.appendChild(h('div', { class: 'actions-row' },
      h('button', { type: 'button', class: 'btn small primary', text: 'Record payment', onclick: function () { openPayment(null, P ? prev : cur); } })));
    host.appendChild(card);
  }

  function renderView() {
    var host = $('view');
    host.textContent = '';
    if (!state.data || !state.data.settings.configured) return;
    if (state.tab === 'days') renderDays(host);
    else if (state.tab === 'months') renderMonths(host);
    else renderMoney(host);
  }

  function renderDays(host) {
    var d = state.data, t = d.today, cur = C.monthOf(t), ym = state.month;
    var first = state.summary.months.length ? state.summary.months[0].month : cur;
    host.appendChild(h('div', { class: 'month-nav' },
      h('button', { type: 'button', class: 'nav-btn', 'aria-label': 'Previous month', text: '‹', disabled: ym <= first ? 'disabled' : null,
        onclick: function () { state.month = C.addMonths(ym, -1); renderView(); } }),
      h('h2', { text: monthName(ym) }),
      h('button', { type: 'button', class: 'nav-btn', 'aria-label': 'Next month', text: '›', disabled: ym >= cur ? 'disabled' : null,
        onclick: function () { state.month = C.addMonths(ym, 1); renderView(); } })));
    var m = state.summary.byMonth[ym];
    host.appendChild(h('p', { class: 'stats' },
      h('span', null, h('b', { text: m ? trim(m.liters) + ' L' : '0 L' }), ' milk'),
      h('span', null, h('b', { text: inr(m ? m.cost : 0) }), ' amount'),
      m && m.noMilkDays ? h('span', null, h('b', { text: String(m.noMilkDays) }), m.noMilkDays === 1 ? ' day without' : ' days without') : null));
    var ul = h('ul', { class: 'rows' });
    C.daysOfMonth(ym, t).forEach(function (date) {
      var e = state.byDate[date], price = C.priceFor(d.prices, date), isToday = date === t;
      var chipCls = 'chip' + (e ? (e.liters === 0 ? ' none' : ' milk') : ' empty') + (isToday ? ' today' : '');
      var chip = h('div', { class: chipCls }, h('b', { text: String(+date.slice(8)) }), h('span', { text: DAYS[dow(date)].slice(0, 3) }));
      var main = h('div', null,
        h('div', { class: 'name', text: e ? fmtL(e.liters) : (isToday ? 'Not logged yet' : 'Not logged') }),
        h('div', { class: 'sub', text: e ? (e.source === 'manual' ? 'Logged by you' : 'Filled automatically') : (isToday ? 'Fills at midnight' : 'Tap to add') }));
      var right = h('div', { class: 'until' + (e ? '' : ' muted'), text: e ? inr(e.liters * price) : '' });
      ul.appendChild(h('li', null, h('button', { type: 'button', class: 'row', 'aria-label': dateLabel(date) + ': ' + (e ? fmtL(e.liters) : 'not logged') + '. Edit',
        onclick: function () { openEntry(date); } }, chip, main, right)));
    });
    host.appendChild(ul);
  }

  function renderMonths(host) {
    var list = state.summary.months.slice().reverse();
    if (!list.length) { host.appendChild(h('p', { class: 'empty', text: 'No months yet.' })); return; }
    var ul = h('ul', { class: 'rows' });
    list.forEach(function (m) {
      var status = m.balance > 0 ? inr(m.balance) + ' owed' : m.balance < 0 ? inr(-m.balance) + ' ahead' : 'Settled';
      ul.appendChild(h('li', null, h('button', { type: 'button', class: 'row month-row', onclick: function () { state.month = m.month; state.tab = 'days'; syncTabs(); renderView(); } },
        h('div', null,
          h('div', { class: 'name', text: monthName(m.month) }),
          h('div', { class: 'sub', text: trim(m.liters) + ' L · ' + inr(m.cost) + (m.paid ? ' · paid ' + inr(m.paid) : '') })),
        h('div', { class: 'until' }, status))));
    });
    host.appendChild(ul);
  }

  function renderMoney(host) {
    var d = state.data, t = d.today, prices = d.prices;
    var nowPrice = C.priceFor(prices, t);
    var current = prices.filter(function (p) { return p.from <= t; }).pop() || prices[0];
    var sec = h('div', { class: 'section' });
    sec.appendChild(h('h2', { text: 'Price per liter' }));
    sec.appendChild(h('div', { class: 'pricebox' },
      h('span', { class: 'amount', text: inr(nowPrice) }),
      h('span', { class: 'sub', text: 'since ' + fullDate(current.from) }),
      h('button', { type: 'button', class: 'btn small', text: 'Change price', onclick: openPrice })));
    var ul = h('ul', { class: 'rows' });
    prices.slice().reverse().forEach(function (p) {
      var tag = p === current ? h('span', { class: 'tag now', text: 'now' }) : p.from > t ? h('span', { class: 'tag soon', text: 'upcoming' }) : null;
      ul.appendChild(h('li', null, h('div', { class: 'row two' },
        h('div', null, h('div', { class: 'name' }, inr(p.price), tag), h('div', { class: 'sub', text: 'from ' + fullDate(p.from) })),
        h('span'),
        prices.length > 1 ? h('button', { type: 'button', class: 'btn small danger', text: 'Remove', 'aria-label': 'Remove the price from ' + fullDate(p.from), onclick: function () { removePrice(p); } }) : h('span'))));
    });
    sec.appendChild(ul);
    host.appendChild(sec);

    var pay = h('div', { class: 'section' });
    pay.appendChild(h('h2', { text: 'Payments' }));
    pay.appendChild(h('p', { class: 'lead', text: 'Pay a little more or less any month. The difference is carried into the next bill.' }));
    pay.appendChild(h('button', { type: 'button', class: 'btn small primary', text: 'Record payment', onclick: function () { openPayment(null); } }));
    if (d.payments.length) {
      var pl = h('ul', { class: 'rows' });
      d.payments.slice().reverse().forEach(function (p) {
        pl.appendChild(h('li', null, h('button', { type: 'button', class: 'row month-row', onclick: function () { openPayment(p); } },
          h('div', null,
            h('div', { class: 'name', text: 'For ' + monthName(p.forMonth) }),
            h('div', { class: 'sub', text: 'Paid ' + (C.isValidDate(p.paidOn) ? fullDate(p.paidOn) : '') + (p.note ? ' · ' + p.note : '') })),
          h('div', { class: 'until', text: inr(p.amount) }))));
      });
      pay.appendChild(pl);
    } else {
      pay.appendChild(h('p', { class: 'empty', text: 'No payments recorded yet.' }));
    }
    host.appendChild(pay);
  }

  function syncTabs() {
    document.querySelectorAll('.tabs button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-tab') === state.tab));
    });
  }

  /* ---------- confirm ---------- */
  function confirmBox(title, msg, okLabel, danger) {
    return new Promise(function (resolve) {
      var dlg = $('confirm'), ok = $('c-ok');
      $('c-title').textContent = title;
      $('c-msg').textContent = msg;
      ok.textContent = okLabel || 'Yes, continue';
      ok.className = 'btn ' + (danger ? 'danger solid' : 'primary');
      function done(v) { dlg.oncancel = null; if (dlg.open) dlg.close(); resolve(v); }
      ok.onclick = function () { done(true); };
      $('c-cancel').onclick = function () { done(false); };
      dlg.oncancel = function () { resolve(false); };
      openDialog(dlg);
    });
  }

  /* ---------- first run ---------- */
  function openSetup() {
    var dlg = $('setup');
    if (dlg.open) return;
    $('s-start').value = state.data.today;
    $('s-start').max = state.data.today;
    showError('s-error', '');
    dlg.oncancel = function (ev) { ev.preventDefault(); };
    openDialog(dlg);
  }

  async function submitSetup(ev) {
    ev.preventDefault();
    showError('s-error', '');
    try {
      var json = await write('setup', { price: $('s-price').value, defaultLiters: $('s-default').value, startDate: $('s-start').value });
      if (!json) return;
      $('setup').close();
      state.month = '';
      applyState(json);
    } catch (e) { showError('s-error', e.message); }
  }

  /* ---------- log milk ---------- */
  var entryCtx = null;

  function openEntry(date) {
    var d = state.data, e = state.byDate[date], def = d.settings.defaultLiters;
    entryCtx = { date: date, none: false, last: e && e.liters > 0 ? e.liters : def };
    $('e-title').textContent = dateLabel(date) + (date === d.today ? ' (today)' : '');
    var chips = $('e-chips');
    chips.textContent = '';
    [0.5, 1, 1.5, 2, 3].forEach(function (v) {
      chips.appendChild(h('button', { type: 'button', text: trim(v) + ' L', 'data-v': String(v), onclick: function () { setNone(false); $('e-liters').value = v; entryChanged(); } }));
    });
    showError('e-error', '');
    $('e-liters').value = entryCtx.last;
    setNone(!!(e && e.liters === 0));
    openDialog($('entry'));
    if (!entryCtx.none) $('e-liters').focus();
  }

  function setNone(on) {
    var input = $('e-liters');
    if (on && !entryCtx.none) { var v = parseFloat(input.value); if (v > 0) entryCtx.last = v; }
    entryCtx.none = on;
    $('e-none').setAttribute('aria-pressed', String(on));
    input.disabled = on;
    if (on) input.value = 0;
    else if (!(parseFloat(input.value) > 0)) input.value = entryCtx.last;
    entryChanged();
  }

  function entryLiters() { return entryCtx.none ? 0 : parseFloat($('e-liters').value); }

  function entryChanged() {
    var l = entryLiters(), price = C.priceFor(state.data.prices, entryCtx.date);
    $('e-cost').textContent = isFinite(l) && l >= 0 ? (l === 0 ? 'No milk, nothing to pay for this day.' : trim(l) + ' L at ' + inr(price) + ' per liter = ' + inr(C.round2(l * price))) : '';
    document.querySelectorAll('#e-chips button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(!entryCtx.none && parseFloat(b.getAttribute('data-v')) === l));
    });
  }

  function stepEntry(delta) {
    var v = parseFloat($('e-liters').value);
    if (!isFinite(v)) v = 0;
    setNone(false);
    $('e-liters').value = Math.max(0, Math.min(50, C.round2(v + delta)));
    entryChanged();
  }

  // Saves a day. Older entries need a second confirmation first.
  async function saveDay(date, liters) {
    var d = state.data, existing = state.byDate[date];
    if (C.needsConfirm(date, d.today)) {
      var why = C.monthOf(date) < C.monthOf(d.today) ? 'from a previous month' : C.diffDays(date, d.today) + ' days ago';
      var before = existing ? fmtL(existing.liters) : 'not logged';
      var ok = await confirmBox('Change an older entry?',
        dateLabel(date) + ' is ' + why + '. It changes from ' + before + ' to ' + fmtL(liters) + ', and that changes the bill for that month.', 'Yes, change it');
      if (!ok) return false;
    }
    var json = await write('saveEntry', { date: date, liters: liters });
    if (!json) return false;
    upsertEntry(json.entry);
    render();
    return true;
  }

  async function submitEntry(ev) {
    ev.preventDefault();
    var l = entryLiters();
    if (!isFinite(l) || l < 0 || l > 50) { showError('e-error', 'Enter liters between 0 and 50.'); return; }
    showError('e-error', '');
    try { if (await saveDay(entryCtx.date, l)) $('entry').close(); }
    catch (e) { showError('e-error', e.message); }
  }

  async function quick(liters) {
    try { await saveDay(state.data.today, liters); } catch (e) { /* the status line shows it */ }
  }

  /* ---------- prices ---------- */
  function openPrice() {
    var d = state.data, t = d.today, cur = C.monthOf(t);
    $('pr-now').textContent = 'Right now: ' + inr(C.priceFor(d.prices, t)) + ' per liter.';
    $('pr-price').value = '';
    $('pr-when').value = 'next';
    $('pr-date').value = t;
    $('pr-date-wrap').hidden = true;
    var opts = $('pr-when').options;
    opts[0].textContent = 'Next month (from 1 ' + monthOnly(C.addMonths(cur, 1)) + ')';
    opts[1].textContent = 'This month (from 1 ' + monthOnly(cur) + ')';
    showError('pr-error', '');
    priceEffect();
    openDialog($('price'));
    $('pr-price').focus();
  }

  function priceFrom() {
    var t = state.data.today, cur = C.monthOf(t), when = $('pr-when').value;
    if (when === 'this') return C.monthStart(cur);
    if (when === 'next') return C.monthStart(C.addMonths(cur, 1));
    return $('pr-date').value;
  }

  function priceEffect() {
    var from = priceFrom(), t = state.data.today;
    $('pr-date-wrap').hidden = $('pr-when').value !== 'date';
    $('pr-effect').textContent = !C.isValidDate(from) ? '' : from <= t
      ? 'This starts on ' + fullDate(from) + ', so it also changes the amount for days already logged since then.'
      : 'This starts on ' + fullDate(from) + '. Days before that keep the current price.';
  }

  async function submitPrice(ev) {
    ev.preventDefault();
    var price = parseFloat($('pr-price').value), from = priceFrom(), t = state.data.today;
    if (!isFinite(price) || price <= 0) { showError('pr-error', 'Enter the new price per liter.'); return; }
    if (!C.isValidDate(from)) { showError('pr-error', 'Pick the date the new price starts.'); return; }
    showError('pr-error', '');
    if (from <= t) {
      var ok = await confirmBox('Change past amounts?', 'The new price of ' + inr(price) + ' starts on ' + fullDate(from) + ', which has already begun. Amounts for days logged since then will change.', 'Yes, change it');
      if (!ok) return;
    }
    try {
      var json = await write('addPrice', { from: from, price: price });
      if (!json) return;
      state.data.prices = json.prices;
      $('price').close();
      render();
    } catch (e) { showError('pr-error', e.message); }
  }

  async function removePrice(p) {
    var ok = await confirmBox('Remove this price?', 'The ' + inr(p.price) + ' price from ' + fullDate(p.from) + ' will be removed. Days that used it fall back to the price before it.', 'Remove', true);
    if (!ok) return;
    try {
      var json = await write('deletePrice', { from: p.from });
      if (json) { state.data.prices = json.prices; render(); }
    } catch (e) { /* the status line shows it */ }
  }

  /* ---------- payments ---------- */
  var payCtx = null;

  // The balance through a month, leaving out the payment being edited.
  function balanceBefore(ym, editing) {
    var m = state.summary.byMonth[ym];
    if (!m) return 0;
    return C.round2(m.balance + (editing && editing.forMonth <= ym ? editing.amount : 0));
  }

  function openPayment(p, month) {
    var d = state.data, t = d.today, cur = C.monthOf(t);
    var months = state.summary.months.filter(function (m) { return m.month <= cur; }).map(function (m) { return m.month; }).reverse();
    if (!months.length) months = [cur];
    if (p && months.indexOf(p.forMonth) === -1) months.push(p.forMonth);
    var sel = $('pm-month');
    sel.textContent = '';
    months.forEach(function (ym) { sel.appendChild(h('option', { value: ym, text: monthName(ym) })); });
    var pick = p ? p.forMonth : (month && months.indexOf(month) !== -1 ? month : (months.indexOf(C.addMonths(cur, -1)) !== -1 ? C.addMonths(cur, -1) : months[0]));
    sel.value = pick;
    payCtx = { id: p ? p.id : '', editing: p };
    $('pm-title').textContent = p ? 'Edit payment' : 'Record a payment';
    $('pm-date').value = p && C.isValidDate(p.paidOn) ? p.paidOn : t;
    $('pm-date').max = t;
    $('pm-note').value = p ? p.note : '';
    $('pm-delete').hidden = !p;
    showError('pm-error', '');
    if (p) $('pm-amount').value = p.amount;
    else { var due = balanceBefore(pick, null); $('pm-amount').value = due > 0 ? due : ''; }
    paymentHint();
    openDialog($('payment'));
    $('pm-amount').focus();
  }

  function paymentHint() {
    var ym = $('pm-month').value, bal = balanceBefore(ym, payCtx.editing);
    $('pm-hint').textContent = bal > 0 ? 'Owed through ' + monthName(ym) + ', before this payment: ' + inr(bal) + '.'
      : bal < 0 ? 'You are already ' + inr(-bal) + ' ahead through ' + monthName(ym) + '.' : 'Nothing is owed through ' + monthName(ym) + '.';
  }

  async function submitPayment(ev) {
    ev.preventDefault();
    var amount = parseFloat($('pm-amount').value);
    if (!isFinite(amount) || amount <= 0) { showError('pm-error', 'Enter the amount you paid.'); return; }
    showError('pm-error', '');
    try {
      var json = await write('savePayment', { id: payCtx.id, forMonth: $('pm-month').value, amount: amount, paidOn: $('pm-date').value, note: $('pm-note').value });
      if (!json) return;
      state.data.payments = json.payments;
      $('payment').close();
      render();
    } catch (e) { showError('pm-error', e.message); }
  }

  async function deletePayment() {
    var ok = await confirmBox('Delete this payment?', 'The ' + inr(payCtx.editing.amount) + ' payment for ' + monthName(payCtx.editing.forMonth) + ' will be removed and that amount will count as unpaid again.', 'Delete', true);
    if (!ok) return;
    try {
      var json = await write('deletePayment', { id: payCtx.id });
      if (!json) return;
      state.data.payments = json.payments;
      $('payment').close();
      render();
    } catch (e) { showError('pm-error', e.message); }
  }

  /* ---------- settings ---------- */
  function openSettings() {
    if (!state.data || !state.data.settings.configured) return;
    $('st-default').value = state.data.settings.defaultLiters;
    $('st-forget').parentNode.hidden = DEMO;
    showError('st-error', '');
    openDialog($('settings'));
  }

  async function submitSettings(ev) {
    ev.preventDefault();
    var v = parseFloat($('st-default').value);
    if (!isFinite(v) || v <= 0 || v > 50) { showError('st-error', 'Enter a daily amount between 0.25 and 50 liters.'); return; }
    try {
      var json = await write('saveSettings', { defaultLiters: v });
      if (!json) return;
      state.data.settings.defaultLiters = json.defaultLiters;
      $('settings').close();
      render();
    } catch (e) { showError('st-error', e.message); }
  }

  /* ---------- 10 pm notifications ---------- */
  // The page only subscribes this browser and saves the subscription in the sheet.
  // The sending happens in .github/workflows/notify.yml, so it works with the page closed.
  var PUSH_OK = !DEMO && !!cfg.vapidPublicKey && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  function keyBytes(b64) {
    var s = (b64 + '===='.slice(b64.length % 4 || 4)).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(s), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function sameKey(buf, bytes) {
    if (!buf) return true; // the browser doesn't expose it; assume fine
    var a = new Uint8Array(buf);
    if (a.length !== bytes.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== bytes[i]) return false;
    return true;
  }

  function deviceName() {
    var ua = navigator.userAgent;
    var os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' :
      /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'Device';
    var br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    return br + ' on ' + os;
  }

  async function currentSub() {
    var reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function notifyState() {
    if (Notification.permission === 'denied') return 'blocked';
    var sub = Notification.permission === 'granted' ? await currentSub() : null;
    return sub ? 'on' : 'off';
  }

  function paintNotify(st, busy) {
    var b = $('notify');
    b.hidden = false;
    b.disabled = !!busy || st === 'blocked';
    b.className = 'btn notify ' + st;
    b.textContent = busy ? 'Working…' : st === 'on' ? 'Reminders on' : st === 'blocked' ? 'Notifications blocked' : 'Get 10 pm reminders';
    b.title = st === 'on' ? 'You get a notification at 10 pm. Click to turn it off for this browser.' :
      st === 'blocked' ? 'Allow notifications for this site in your browser settings, then reload.' :
      'Get a notification at 10 pm to log today\'s milk, even with this page closed.';
    if (st === 'blocked') b.removeAttribute('aria-pressed'); else b.setAttribute('aria-pressed', String(st === 'on'));
  }

  async function turnOn() {
    var perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      paintNotify(perm === 'denied' ? 'blocked' : 'off');
      say('Notifications were not allowed.', true);
      return;
    }
    var reg = await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription() ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.vapidPublicKey) });
    try {
      await withAuth(function () { return call('subscribe', { subscription: sub.toJSON(), device: deviceName() }); });
    } catch (e) {
      await sub.unsubscribe(); // keep the button honest: on only when the sheet has it
      throw e;
    }
    store('set', PUSH_STORE, sub.endpoint);
    paintNotify('on');
    say('Reminders are on for this browser.');
  }

  async function turnOff() {
    var sub = await currentSub();
    if (sub) {
      var endpoint = sub.endpoint;
      await sub.unsubscribe();
      try { await call('unsubscribe', { endpoint: endpoint }); } catch (e) { /* the job prunes dead ones anyway */ }
    }
    store('del', PUSH_STORE);
    paintNotify('off');
    say('Reminders are off for this browser.');
  }

  async function initNotify() {
    if (!PUSH_OK) return;
    var st = await notifyState();
    paintNotify(st);
    $('notify').addEventListener('click', async function () {
      var was = $('notify').classList.contains('on');
      paintNotify(was ? 'on' : 'off', true);
      try { await (was ? turnOff() : turnOn()); }
      catch (e) { say(e.message || 'Could not change reminders.', true); paintNotify(await notifyState()); }
    });
    if (st !== 'on') return;
    var sub = await currentSub();
    // If the VAPID key in config.js changed, the old subscription can't receive pushes any more.
    if (sub && !sameKey(sub.options.applicationServerKey, keyBytes(cfg.vapidPublicKey))) {
      var oldEndpoint = sub.endpoint;
      try {
        await sub.unsubscribe();
        var reg = await navigator.serviceWorker.getRegistration();
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.vapidPublicKey) });
        store('del', PUSH_STORE); // forces the save below
        try { await call('unsubscribe', { endpoint: oldEndpoint }); } catch (e) { /* the job prunes it later */ }
      } catch (e) {
        paintNotify(await notifyState());
        return;
      }
    }
    // Browsers occasionally rotate a subscription; quietly re-save it if it changed.
    if (sub && store('get', PUSH_STORE) !== sub.endpoint) {
      try {
        await call('subscribe', { subscription: sub.toJSON(), device: deviceName() });
        store('set', PUSH_STORE, sub.endpoint);
      } catch (e) { /* try again next visit */ }
    }
  }

  /* ---------- boot ---------- */
  function init() {
    $('banner').hidden = !DEMO;
    state.key = store('get', KEY_STORE) || '';

    document.querySelectorAll('.tabs button').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); syncTabs(); renderView(); });
    });
    document.querySelectorAll('dialog [data-close]').forEach(function (b) {
      b.addEventListener('click', function () { b.closest('dialog').close(); });
    });

    $('q-default').addEventListener('click', function () { quick(state.data.settings.defaultLiters); });
    $('q-none').addEventListener('click', function () { quick(0); });
    $('q-other').addEventListener('click', function () { openEntry(state.data.today); });

    $('setup-form').addEventListener('submit', submitSetup);
    $('entry-form').addEventListener('submit', submitEntry);
    $('e-minus').addEventListener('click', function () { stepEntry(-0.5); });
    $('e-plus').addEventListener('click', function () { stepEntry(0.5); });
    $('e-none').addEventListener('click', function () { setNone(!entryCtx.none); });
    $('e-liters').addEventListener('input', entryChanged);

    $('price-form').addEventListener('submit', submitPrice);
    $('pr-when').addEventListener('change', priceEffect);
    $('pr-date').addEventListener('input', priceEffect);

    $('payment-form').addEventListener('submit', submitPayment);
    $('pm-month').addEventListener('change', function () {
      paymentHint();
      if (!payCtx.editing) { var due = balanceBefore($('pm-month').value, null); $('pm-amount').value = due > 0 ? due : ''; }
    });
    $('pm-delete').addEventListener('click', deletePayment);

    $('open-settings').addEventListener('click', openSettings);
    $('settings-form').addEventListener('submit', submitSettings);
    $('st-forget').addEventListener('click', function () {
      state.key = '';
      store('del', KEY_STORE);
      $('settings').close();
      say('Passphrase forgotten. You will be asked for it again.');
    });

    // Opening the page on a new day, or after a while, loads the latest from the sheet.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !state.data || state.busy) return;
      var stale = Date.now() - state.loadedAt > 5 * 60 * 1000;
      var newDay = DEMO ? false : clientToday() !== state.data.today;
      if (stale || newDay) refresh(true);
    });

    refresh().then(initNotify);
  }

  init();
})();
