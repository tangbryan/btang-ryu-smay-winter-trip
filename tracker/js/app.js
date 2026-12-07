import {
  CURRENCIES, CATEGORIES, balances, settleUp, expenseShares, totalsByCategory,
  validateEntry, formatCents, formatAmount, toCents, newId, describeEntry,
} from './ledger.js';
import {
  load, mutate, whoAmI, getToken, setToken, clearToken, AuthError,
} from './github.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  ledger: null,
  me: null, // { login, person }
  filter: 'all',
  editingId: null,
  busy: false,
  armedDelete: null,
};

// ---------- status ----------

function setSync(text, kind = '') {
  const el = $('#sync');
  el.textContent = text;
  el.className = `pill ${kind}`;
}

function showBanner(msg, kind = 'error') {
  const el = $('#banner');
  if (!msg) { el.classList.add('hidden'); return; }
  el.className = `banner ${kind}`;
  el.textContent = msg;
}

const canEdit = () => Boolean(getToken() && state.me);

// ---------- rendering ----------

function render() {
  const L = state.ledger;
  if (!L) return;
  const bal = balances(L);
  renderBalances(L, bal);
  renderSettle(bal);
  renderFilters(L);
  renderCategories(L);
  renderEntries(L);
  $('#add-btn').disabled = !canEdit();
  $('#add-btn').title = canEdit() ? '' : 'Connect GitHub to add entries';
  const acct = $('#account-btn');
  acct.textContent = state.me ? `${state.me.person || state.me.login} ✓` : 'Connect';
}

function renderBalances(L, bal) {
  $('#balances').innerHTML = L.people.map((p) => {
    const b = bal[p];
    const status = b.net > 0 ? ['pos', `is owed ${formatCents(b.net)}`]
      : b.net < 0 ? ['neg', `owes ${formatCents(-b.net)}`]
        : ['zero', 'all square'];
    const you = state.me?.person === p ? '<span class="you">you</span>' : '';
    return `<article class="card ${status[0]}">
      <h3>${esc(p)} ${you}</h3>
      <p class="net">${status[1]}</p>
      <dl>
        <div><dt>Paid for group</dt><dd>${formatCents(b.paid)}</dd></div>
        <div><dt>Trip cost so far</dt><dd>${formatCents(b.share)}</dd></div>
      </dl>
    </article>`;
  }).join('');
}

function renderSettle(bal) {
  const t = settleUp(bal);
  const el = $('#settle');
  if (!t.length) {
    el.innerHTML = '<p class="muted">Everyone is square. Nothing to settle.</p>';
    return;
  }
  el.innerHTML = `<ul class="transfers">${t.map((x, i) => `
    <li>
      <span><b>${esc(x.from)}</b> pays <b>${esc(x.to)}</b> <span class="amt">${formatCents(x.cents)}</span></span>
      <button class="btn ghost small" type="button" data-settle="${i}" ${canEdit() ? '' : 'disabled'}>Record payment</button>
    </li>`).join('')}</ul>`;
  $$('[data-settle]', el).forEach((btn) => btn.addEventListener('click', () => {
    const x = t[Number(btn.dataset.settle)];
    openEntry({ type: 'payment', from: x.from, to: x.to, amount: (x.cents / 100).toFixed(2), currency: 'USD', rate: 1 });
  }));
}

function renderFilters(L) {
  const opts = ['all', ...L.people];
  $('#filters').innerHTML = opts.map((o) => `<button type="button" class="chip ${state.filter === o ? 'on' : ''}" data-filter="${esc(o)}" aria-pressed="${state.filter === o}">${o === 'all' ? 'Everyone' : esc(o)}</button>`).join('');
  $$('[data-filter]').forEach((b) => b.addEventListener('click', () => { state.filter = b.dataset.filter; render(); }));
}

function renderCategories(L) {
  const t = totalsByCategory(L);
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  if (!total) { $('#categories').innerHTML = ''; return; }
  $('#categories').innerHTML = `<p class="muted">Group spend: <b>${formatCents(total)}</b></p>
    <ul>${CATEGORIES.filter((c) => t[c]).map((c) => `<li><span class="tag ${c}">${c}</span> ${formatCents(t[c])}</li>`).join('')}</ul>`;
}

function involves(e, p) {
  if (e.type === 'payment') return e.from === p || e.to === p;
  if (e.paidBy === p) return true;
  return e.split.mode === 'equal' ? e.split.among.includes(p) : Number(e.split.shares[p]) > 0;
}

function splitLabel(e, people) {
  if (e.split.mode === 'exact') return 'custom split';
  const among = people.filter((p) => e.split.among.includes(p));
  return among.length === people.length ? `split ${people.length} ways` : `split: ${among.join(', ')}`;
}

function renderEntries(L) {
  const list = L.entries
    .filter((e) => state.filter === 'all' || involves(e, state.filter))
    .slice()
    .sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt || '').localeCompare(a.createdAt || ''));

  const el = $('#entries');
  if (!list.length) {
    el.innerHTML = `<li class="empty">${L.entries.length ? 'Nothing for this person yet.' : 'No expenses yet. Tap <b>＋ Add</b> when someone pays for something the group used.'}</li>`;
    return;
  }
  const focus = state.filter !== 'all' ? state.filter : state.me?.person;
  el.innerHTML = list.map((e) => {
    const usd = toCents(e.amount, e.rate);
    const orig = formatAmount(e.amount, e.currency);
    const usdNote = e.currency === 'USD' ? '' : ` <span class="muted">≈ ${formatCents(usd)}</span>`;
    let title; let meta; let mine = '';
    if (e.type === 'payment') {
      title = `💸 ${esc(e.from)} paid ${esc(e.to)} back`;
      meta = e.note ? esc(e.note) : 'settle-up payment';
    } else {
      title = `${esc(e.description)} <span class="tag ${esc(e.category || 'other')}">${esc(e.category || 'other')}</span>`;
      meta = `${esc(e.paidBy)} paid · ${esc(splitLabel(e, L.people))}`;
      if (focus) {
        const share = expenseShares(e, L.people)[focus];
        if (share) mine = `<span class="mine">${esc(focus)}’s share ${formatCents(share)}</span>`;
      }
    }
    const actions = canEdit() ? `<div class="actions">
        <button class="link" type="button" data-edit="${esc(e.id)}">Edit</button>
        <button class="link danger" type="button" data-del="${esc(e.id)}">${state.armedDelete === e.id ? 'Really delete?' : 'Delete'}</button>
      </div>` : '';
    return `<li class="entry ${e.type}">
      <time datetime="${esc(e.date)}">${fmtDate(e.date)}</time>
      <div class="body">
        <p class="title">${title}</p>
        <p class="meta">${meta}</p>
        ${mine}
      </div>
      <div class="money"><span class="amt">${orig}</span>${usdNote}${actions}</div>
    </li>`;
  }).join('');

  $$('[data-edit]', el).forEach((b) => b.addEventListener('click', () => {
    const e = state.ledger.entries.find((x) => x.id === b.dataset.edit);
    if (e) openEntry(e);
  }));
  $$('[data-del]', el).forEach((b) => b.addEventListener('click', () => onDelete(b.dataset.del)));
}

function fmtDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'short' });
}

// ---------- entry form ----------

const form = () => $('#entry-form');

function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function fillSelect(sel, values, labels = values) {
  sel.innerHTML = values.map((v, i) => `<option value="${esc(v)}">${esc(labels[i])}</option>`).join('');
}

function buildFormOptions() {
  const L = state.ledger;
  const f = form();
  fillSelect(f.currency, Object.keys(CURRENCIES).filter((c) => c !== 'USD').concat('USD'),
    Object.keys(CURRENCIES).filter((c) => c !== 'USD').concat('USD').map((c) => `${c} ${CURRENCIES[c].symbol}`));
  fillSelect(f.category, CATEGORIES);
  for (const name of ['paidBy', 'from', 'to']) fillSelect(f[name], L.people);
  $('#split-equal').innerHTML = L.people.map((p) => `<label class="check"><input type="checkbox" name="among" value="${esc(p)}"> ${esc(p)}</label>`).join('');
  $('#split-exact').innerHTML = L.people.map((p) => `<label class="exact-row"><span>${esc(p)}</span><input name="share-${esc(p)}" data-share="${esc(p)}" inputmode="decimal" autocomplete="off" placeholder="0"></label>`).join('');
}

function openEntry(entry = null) {
  if (!canEdit()) { openConnect(); return; }
  const L = state.ledger;
  const f = form();
  buildFormOptions();
  f.reset();
  $('#form-errors').innerHTML = '';
  const isEdit = Boolean(entry?.id);
  state.editingId = isEdit ? entry.id : null;
  $('#entry-h').textContent = isEdit ? 'Edit entry' : (entry?.type === 'payment' ? 'Record payment' : 'Add expense');

  const e = entry || {};
  const type = e.type || 'expense';
  f.querySelector(`[name=type][value=${type}]`).checked = true;
  f.description.value = e.description || '';
  f.amount.value = e.amount ?? '';
  f.currency.value = e.currency || lastCurrency();
  f.rate.value = e.rate ?? L.rates[f.currency.value];
  f.date.value = e.date || todayISO();
  f.category.value = e.category || 'food';
  f.paidBy.value = e.paidBy || state.me?.person || L.people[0];
  f.from.value = e.from || state.me?.person || L.people[0];
  f.to.value = e.to || L.people.find((p) => p !== f.from.value);
  f.note.value = e.note || '';
  const mode = e.split?.mode || 'equal';
  f.querySelector(`[name=splitMode][value=${mode}]`).checked = true;
  const among = e.split?.mode === 'equal' ? e.split.among : L.people;
  $$('[name=among]', f).forEach((c) => { c.checked = among.includes(c.value); });
  $$('[data-share]', f).forEach((i) => { i.value = e.split?.mode === 'exact' ? (e.split.shares[i.dataset.share] ?? '') : ''; });

  syncFormVisibility();
  $('#entry-dlg').showModal();
  if (!isEdit) (type === 'payment' ? f.amount : f.description).focus();
}

function lastCurrency() {
  return localStorage.getItem('winter-trip-tracker.currency') || 'THB';
}

function syncFormVisibility() {
  const f = form();
  const type = f.querySelector('[name=type]:checked').value;
  const mode = f.querySelector('[name=splitMode]:checked').value;
  $$('.only-expense', f).forEach((el) => el.classList.toggle('hidden', type !== 'expense'));
  $$('.only-payment', f).forEach((el) => el.classList.toggle('hidden', type !== 'payment'));
  $('#split-equal').classList.toggle('hidden', mode !== 'equal');
  $('#split-exact').classList.toggle('hidden', mode !== 'exact');
  const cur = f.currency.value;
  $('.rate-field', f).classList.toggle('hidden', cur === 'USD');
  $('#rate-unit').textContent = cur;
  const amt = Number(f.amount.value);
  const rate = cur === 'USD' ? 1 : Number(f.rate.value);
  $('#usd-preview').textContent = amt > 0 && rate > 0 && cur !== 'USD' ? `≈ ${formatCents(toCents(amt, rate))}` : '';

  const rem = $('#split-remaining');
  if (type === 'expense' && mode === 'exact' && amt > 0) {
    const sum = $$('[data-share]', f).reduce((s, i) => s + (Number(i.value) || 0), 0);
    const left = amt - sum;
    const d = CURRENCIES[cur].decimals;
    rem.textContent = Math.abs(left) < 10 ** -d / 2 ? 'Adds up ✓' : `${left > 0 ? 'Left to assign' : 'Over by'}: ${formatAmount(Math.abs(left).toFixed(d), cur)}`;
  } else if (type === 'expense' && mode === 'equal' && amt > 0) {
    const n = $$('[name=among]:checked', f).length;
    rem.textContent = n ? `${formatAmount((amt / n).toFixed(CURRENCIES[cur].decimals), cur)} each` : '';
  } else {
    rem.textContent = '';
  }
}

function readForm() {
  const f = form();
  const type = f.querySelector('[name=type]:checked').value;
  const currency = f.currency.value;
  const num = (v) => Number(String(v).replace(/,/g, '').trim());
  const base = {
    id: state.editingId || newId(),
    type,
    date: f.date.value,
    amount: num(f.amount.value),
    currency,
    rate: currency === 'USD' ? 1 : num(f.rate.value),
  };
  if (type === 'payment') {
    return { ...base, from: f.from.value, to: f.to.value, note: f.note.value.trim() || undefined };
  }
  const mode = f.querySelector('[name=splitMode]:checked').value;
  const split = mode === 'equal'
    ? { mode, among: $$('[name=among]:checked', f).map((c) => c.value) }
    : { mode, shares: Object.fromEntries($$('[data-share]', f).map((i) => [i.dataset.share, num(i.value || 0)]).filter(([, v]) => v !== 0)) };
  return {
    ...base,
    description: f.description.value.trim(),
    category: f.category.value,
    paidBy: f.paidBy.value,
    split,
  };
}

async function onSubmitEntry(ev) {
  ev.preventDefault();
  if (state.busy) return;
  const entry = readForm();
  const errs = validateEntry(entry, state.ledger.people);
  if (errs.length) {
    $('#form-errors').innerHTML = errs.map((e) => `<li>${esc(e)}</li>`).join('');
    return;
  }
  localStorage.setItem('winter-trip-tracker.currency', entry.currency);
  const editing = state.editingId;
  const who = state.me.person || state.me.login;
  const now = new Date().toISOString();
  const msg = editing ? `tracker: ${who} edited ${describeEntry(entry)}` : `tracker: ${who} added ${describeEntry(entry)}`;

  await commit((data) => {
    if (editing) {
      const i = data.entries.findIndex((x) => x.id === editing);
      if (i === -1) throw new Error('That entry was deleted by someone else in the meantime.');
      const prev = data.entries[i];
      data.entries[i] = { ...clean(entry), createdBy: prev.createdBy, createdAt: prev.createdAt, editedBy: who, editedAt: now };
    } else {
      data.entries.push({ ...clean(entry), createdBy: who, createdAt: now });
    }
  }, msg, () => $('#entry-dlg').close());
}

// Drop undefined keys so the JSON stays tidy.
const clean = (o) => JSON.parse(JSON.stringify(o));

async function onDelete(id) {
  if (state.armedDelete !== id) {
    state.armedDelete = id;
    render();
    setTimeout(() => { if (state.armedDelete === id) { state.armedDelete = null; render(); } }, 4000);
    return;
  }
  state.armedDelete = null;
  const e = state.ledger.entries.find((x) => x.id === id);
  const who = state.me.person || state.me.login;
  await commit((data) => {
    data.entries = data.entries.filter((x) => x.id !== id);
  }, `tracker: ${who} deleted ${e ? describeEntry(e) : id}`);
}

// Run a change through GitHub; on success adopt the committed ledger.
async function commit(change, message, onOk) {
  state.busy = true;
  $('#entry-submit').disabled = true;
  setSync('saving…', 'busy');
  try {
    const { data } = await mutate(change, message);
    state.ledger = data;
    setSync('saved ✓', 'ok');
    showBanner('');
    onOk?.();
    render();
  } catch (err) {
    setSync('not saved', 'err');
    if ($('#entry-dlg').open) $('#form-errors').innerHTML = `<li>${esc(err.message)}</li>`;
    else showBanner(err.message);
    if (err instanceof AuthError) { state.me = null; render(); }
  } finally {
    state.busy = false;
    $('#entry-submit').disabled = false;
  }
}

// ---------- connect ----------

function openConnect() {
  const f = $('#connect-form');
  f.reset();
  $('#connect-errors').innerHTML = '';
  $('#disconnect').classList.toggle('hidden', !getToken());
  $('#connect-dlg').showModal();
  f.token.focus();
}

async function onConnect(ev) {
  ev.preventDefault();
  const token = $('#connect-form').token.value.trim();
  if (!token) return;
  try {
    const me = await whoAmI(token);
    setToken(token);
    state.me = me;
    $('#connect-dlg').close();
    if (!me.person) showBanner(`Connected as ${me.login}, which isn't btang, ryu or smay's account. Edits will be credited to ${me.login}.`, 'info');
    await refresh();
  } catch (err) {
    $('#connect-errors').innerHTML = `<li>${esc(err.message)}</li>`;
  }
}

function onDisconnect() {
  clearToken();
  state.me = null;
  $('#connect-dlg').close();
  render();
}

// ---------- rates ----------

function openRates() {
  if (!canEdit()) { openConnect(); return; }
  const L = state.ledger;
  $('#rates-errors').innerHTML = '';
  $('#rates-fields').innerHTML = Object.keys(CURRENCIES).filter((c) => c !== 'USD').map((c) => `
    <label class="field">1 USD = <span class="rate-row"><input data-rate="${c}" inputmode="decimal" value="${esc(L.rates[c])}"> ${c}</span></label>`).join('');
  $('#rates-dlg').showModal();
}

async function onSaveRates(ev) {
  ev.preventDefault();
  const rates = {};
  for (const i of $$('[data-rate]')) {
    const v = Number(i.value.replace(/,/g, ''));
    if (!(v > 0)) { $('#rates-errors').innerHTML = `<li>${i.dataset.rate} rate must be a positive number.</li>`; return; }
    rates[i.dataset.rate] = v;
  }
  const who = state.me.person || state.me.login;
  const desc = Object.entries(rates).map(([c, v]) => `${c} ${v}`).join(', ');
  $('#rates-dlg').close();
  await commit((data) => { Object.assign(data.rates, rates); }, `tracker: ${who} set default rates (${desc})`);
}

// ---------- boot ----------

async function refresh() {
  setSync('loading…', 'busy');
  try {
    const { data, source } = await load();
    state.ledger = data;
    setSync(source === 'pages' ? 'view only' : 'up to date', source === 'pages' ? '' : 'ok');
    render();
  } catch (err) {
    setSync('offline', 'err');
    showBanner(err.message);
    if (err instanceof AuthError) { clearToken(); state.me = null; }
  }
}

function wire() {
  $('#add-btn').addEventListener('click', () => openEntry());
  $('#account-btn').addEventListener('click', openConnect);
  $('#rates-btn').addEventListener('click', openRates);
  $('#entry-form').addEventListener('submit', onSubmitEntry);
  $('#entry-form').addEventListener('input', syncFormVisibility);
  $('#entry-form').addEventListener('change', (ev) => {
    const f = form();
    if (ev.target === f.currency && !state.editingId) f.rate.value = f.currency.value === 'USD' ? 1 : state.ledger.rates[f.currency.value];
    syncFormVisibility();
  });
  $('#connect-form').addEventListener('submit', onConnect);
  $('#disconnect').addEventListener('click', onDisconnect);
  $('#rates-form').addEventListener('submit', onSaveRates);
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  // Pick up other people's changes when coming back to the tab.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !state.busy && !$('dialog[open]')) refresh();
  });
}

async function boot() {
  wire();
  if (getToken()) {
    try { state.me = await whoAmI(); } catch (err) {
      if (err instanceof AuthError) { clearToken(); showBanner(`${err.message} Reconnect to make changes.`); }
    }
  }
  await refresh();
}

boot();
