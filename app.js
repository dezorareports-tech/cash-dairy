'use strict';
/* Cash Dairy — personal finance. All data stays on this device (localStorage). */

const STORAGE_KEY = 'cashDairy.v1';
const INCOME_CATEGORIES = ['Salary', 'Business', 'Interest', 'Gift', 'Other'];
const EXPENSE_CATEGORIES = ['Food', 'Travel', 'Shopping', 'Bills', 'Rent', 'Health', 'Education', 'Entertainment', 'Other'];
const CATEGORY_ICONS = {
  Salary: '💼', Business: '🏪', Interest: '📈', Gift: '🎁', Other: '✨',
  Food: '🍽️', Travel: '🚌', Shopping: '🛍️', Bills: '🧾', Rent: '🏠',
  Health: '💊', Education: '🎓', Entertainment: '🎬', Transfer: '⇄'
};

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}
function todayISO(d) {
  const t = d ? new Date(d) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
}
function parseISO(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = parseISO(iso);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear();
}
function fmtShortDate(iso) {
  if (!iso) return '';
  const d = parseISO(iso);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  const base = d.getDate() + ' ' + mon;
  return d.getFullYear() === new Date().getFullYear() ? base : base + ' ' + d.getFullYear();
}
function addMonths(date, n) {
  const d = new Date(date.getFullYear(), date.getMonth() + n, 1);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(date.getDate(), last));
  return d;
}
function inr(amount) {
  const n = Number(amount) || 0;
  return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function defaultState() {
  return {
    accounts: [{ id: 'cash', name: 'Cash', type: 'cash', opening: 0, isDefault: true, created: Date.now() }],
    transactions: [],
    persons: [],
    debtEntries: [],
    loans: [],
    loanPayments: [],
    settings: { hideBalances: false, reminders: true, pinHash: null }
  };
}

/* ---------- Calculations (pure, unit-tested) ---------- */

/* Debts: one person per direction (To receive = owed_to_me, To give = i_owe).
   Entries are 'added' (debt increased) or 'payment' (debt paid back).
   Entries saved by the short-lived multi-entry version used kind
   'gave' / 'received'; they are interpreted back by the person's direction
   so no amounts are lost:
     owed_to_me: 'gave' = added,    'received' = payment
     i_owe:      'received' = added, 'gave' = payment
   Legacy opening balance counts as added (no account effect, as before). */
function debtEntryKind(state, entry) {
  if (entry.kind === 'added' || entry.kind === 'payment') return entry.kind;
  const person = state.persons.find((x) => x.id === entry.personId);
  const direction = person ? person.direction : 'owed_to_me';
  if (entry.kind === 'gave') return direction === 'owed_to_me' ? 'added' : 'payment';
  if (entry.kind === 'received') return direction === 'i_owe' ? 'added' : 'payment';
  return 'added';
}
function debtEntryAccountEffect(state, entry) {
  if (!entry.accountId) return 0;
  const person = state.persons.find((x) => x.id === entry.personId);
  const direction = person ? person.direction : 'owed_to_me';
  const kind = debtEntryKind(state, entry);
  const amt = Number(entry.amount) || 0;
  // To receive: giving money out deducts, repayment coming in adds.
  // To give: borrowing adds, paying back deducts.
  if (direction === 'owed_to_me') return kind === 'added' ? -amt : amt;
  return kind === 'added' ? amt : -amt;
}
function debtSummary(state, personId) {
  const person = state.persons.find((x) => x.id === personId);
  if (!person) return null;
  let total = Number(person.opening) || 0;
  let paid = 0, count = 0, firstDate = '', firstNote = '';
  const entries = state.debtEntries.filter((e) => e.personId === personId)
    .slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.created || 0) - (b.created || 0)));
  for (const e of entries) {
    count++;
    if (debtEntryKind(state, e) === 'added') {
      total += Number(e.amount) || 0;
      if (!firstDate) { firstDate = e.date || ''; firstNote = e.note || ''; }
    } else {
      paid += Number(e.amount) || 0;
    }
  }
  total = round2(total); paid = round2(paid);
  const balance = round2(total - paid);
  const settled = balance <= 0;
  const progress = total > 0 ? Math.min(100, Math.max(0, round2(paid / total * 100))) : 0;
  return {
    total, paid, balance, outstanding: Math.max(0, balance), settled, progress,
    entriesCount: count,
    direction: person.direction,
    date: person.date || firstDate || (person.created ? todayISO(new Date(person.created)) : ''),
    note: person.note || firstNote || ''
  };
}
function personOutstanding(state, personId) {
  const d = debtSummary(state, personId);
  return d ? d.outstanding : 0;
}
function debtTotals(state) {
  let owedToMe = 0, iOwe = 0;
  for (const person of state.persons) {
    const outstanding = personOutstanding(state, person.id);
    if (person.direction === 'i_owe') iOwe += outstanding;
    else owedToMe += outstanding;
  }
  return { owedToMe: round2(owedToMe), iOwe: round2(iOwe) };
}
/* History rows oldest-first with running balance (opening first if present). */
function personLedger(state, personId) {
  const person = state.persons.find((x) => x.id === personId);
  if (!person) return [];
  const rows = [];
  const opening = Number(person.opening) || 0;
  if (opening) {
    rows.push({
      id: null, opening: true, kind: 'added', amount: opening,
      date: person.date || (person.created ? todayISO(new Date(person.created)) : ''),
      note: person.note || 'Opening balance', accountId: null, created: person.created || 0
    });
  }
  for (const e of state.debtEntries) {
    if (e.personId !== personId) continue;
    rows.push(Object.assign({}, e, { kind: debtEntryKind(state, e) }));
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.created || 0) - (b.created || 0)));
  let running = 0;
  for (const r of rows) {
    running = round2(running + (r.kind === 'added' ? (Number(r.amount) || 0) : -(Number(r.amount) || 0)));
    r.running = running;
  }
  return rows;
}

function accountBalance(state, accountId) {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return 0;
  let bal = Number(acc.opening) || 0;
  for (const t of state.transactions) {
    const amt = Number(t.amount) || 0;
    if (t.type === 'income' && t.accountId === accountId) bal += amt;
    else if (t.type === 'expense' && t.accountId === accountId) bal -= amt;
    else if (t.type === 'transfer') {
      if (t.accountId === accountId) bal -= amt;
      if (t.toAccountId === accountId) bal += amt;
    }
  }
  for (const e of state.debtEntries) {
    if (e.accountId === accountId) bal += debtEntryAccountEffect(state, e);
  }
  for (const p of state.loanPayments) {
    if (p.kind !== 'card-spend' && p.accountId === accountId) bal -= Number(p.amount) || 0;
  }
  return round2(bal);
}

function totals(state) {
  let cash = 0, banks = 0;
  for (const a of state.accounts) {
    const b = accountBalance(state, a.id);
    if (a.type === 'cash') cash += b; else banks += b;
  }
  return { cash: round2(cash), banks: round2(banks), total: round2(cash + banks) };
}

function monthSummary(state, refDate) {
  const ref = refDate ? parseISO(refDate) : new Date();
  const key = ref.getFullYear() + '-' + String(ref.getMonth() + 1).padStart(2, '0');
  let income = 0, expense = 0;
  const byCategory = {};
  for (const t of state.transactions) {
    if (!String(t.date).startsWith(key)) continue;
    if (t.type === 'income') income += Number(t.amount) || 0;
    else if (t.type === 'expense') {
      expense += Number(t.amount) || 0;
      byCategory[t.category] = (byCategory[t.category] || 0) + (Number(t.amount) || 0);
    }
  }
  let topCategory = null, topAmount = 0;
  for (const [cat, amt] of Object.entries(byCategory)) {
    if (amt > topAmount) { topAmount = amt; topCategory = cat; }
  }
  return { income: round2(income), expense: round2(expense), topCategory, topAmount: round2(topAmount) };
}

function loanPaidCount(state, loan) {
  const paid = state.loanPayments.filter((p) => p.loanId === loan.id && p.kind === 'emi').length;
  return (Number(loan.paidInstalments) || 0) + paid;
}
function goldPrincipalOutstanding(state, loan) {
  const repaid = state.loanPayments
    .filter((p) => p.loanId === loan.id && p.kind === 'principal')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);
  return round2(Math.max(0, (Number(loan.principal) || 0) - repaid));
}
function goldMonthlyInterest(state, loan) {
  return round2(goldPrincipalOutstanding(state, loan) * (Number(loan.interestRate) || 0) / 1200);
}
function firstDueDate(loan) {
  const start = parseISO(loan.startDate);
  const dueDay = Math.min(31, Math.max(1, Number(loan.dueDay) || start.getDate()));
  const candidate = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(candidate.getFullYear(), candidate.getMonth() + 1, 0).getDate();
  candidate.setDate(Math.min(dueDay, last));
  if (candidate < start) return addMonths(candidate, 1);
  return candidate;
}
function creditOutstanding(state, loan) {
  let out = Number(loan.outstanding) || 0;
  for (const p of state.loanPayments) {
    if (p.loanId !== loan.id) continue;
    if (p.kind === 'card-spend') out += Number(p.amount) || 0;
    else if (p.kind === 'card-payment') out -= Number(p.amount) || 0;
  }
  return round2(out);
}
function creditAvailable(state, loan) {
  return round2((Number(loan.creditLimit) || 0) - creditOutstanding(state, loan));
}
function creditDueAmount(state, loan) {
  const out = Math.max(0, creditOutstanding(state, loan));
  const min = Number(loan.minimumDue) || 0;
  return round2(min > 0 ? Math.min(min, out) : out);
}
function loanNextDue(state, loan) {
  if (loan.type === 'credit') {
    if (creditOutstanding(state, loan) <= 0) return null;
    return loan.dueDate ? parseISO(loan.dueDate) : null;
  }
  if (loan.type === 'gold') {
    if (goldPrincipalOutstanding(state, loan) <= 0) return null;
    const interestPaid = state.loanPayments.filter((p) => p.loanId === loan.id && p.kind === 'interest').length;
    return addMonths(parseISO(loan.startDate), interestPaid + 1);
  }
  const total = Number(loan.totalInstalments) || 0;
  const paid = loanPaidCount(state, loan);
  if (total > 0 && paid >= total) return null;
  return addMonths(firstDueDate(loan), paid);
}
function loanRemaining(state, loan) {
  if (loan.type === 'credit') {
    return { instalments: null, amount: Math.max(0, creditOutstanding(state, loan)) };
  }
  if (loan.type === 'gold') {
    return { instalments: null, amount: goldPrincipalOutstanding(state, loan) };
  }
  const total = Number(loan.totalInstalments) || 0;
  const paid = loanPaidCount(state, loan);
  const remaining = total > 0 ? Math.max(0, total - paid) : null;
  return {
    instalments: remaining,
    amount: remaining === null ? null : round2(remaining * (Number(loan.emiAmount) || 0))
  };
}
function upcomingDues(state, today) {
  const t = today ? parseISO(today) : parseISO(todayISO());
  const list = [];
  for (const loan of state.loans) {
    const due = loanNextDue(state, loan);
    if (!due) continue;
    const amount = loan.type === 'gold' ? goldMonthlyInterest(state, loan)
      : loan.type === 'credit' ? creditDueAmount(state, loan) : (Number(loan.emiAmount) || 0);
    list.push({ loan, due, dueISO: todayISO(due), amount, overdue: due < t });
  }
  list.sort((a, b) => a.due - b.due);
  return list;
}

/* Auto-deduct due EMI / vehicle / gold-interest payments from linked accounts.
   Idempotent: each period is keyed, and paid-count advancement moves the next due. */
function runAutoDeduct(state, today) {
  const t = today ? parseISO(today) : parseISO(todayISO());
  let created = 0;
  for (const loan of state.loans) {
    if (loan.type === 'credit') continue; // card payments are recorded manually
    if (!loan.linkedAccountId) continue;
    if (!state.accounts.some((a) => a.id === loan.linkedAccountId)) continue;
    let guard = 0;
    while (guard++ < 120) {
      const due = loanNextDue(state, loan);
      if (!due || due > t) break;
      const dueISO = todayISO(due);
      const periodKey = loan.id + ':' + dueISO;
      if (state.loanPayments.some((p) => p.periodKey === periodKey)) break;
      const isGold = loan.type === 'gold';
      const amount = isGold ? goldMonthlyInterest(state, loan) : (Number(loan.emiAmount) || 0);
      if (amount <= 0) break;
      state.loanPayments.push({
        id: uid(), loanId: loan.id, kind: isGold ? 'interest' : 'emi',
        amount, date: dueISO, accountId: loan.linkedAccountId,
        auto: true, periodKey, note: 'Auto-deduct', created: Date.now()
      });
      created++;
    }
  }
  return created;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    defaultState, accountBalance, totals, monthSummary, personOutstanding,
    debtTotals, debtSummary, debtEntryAccountEffect, debtEntryKind, personLedger, loanPaidCount, goldPrincipalOutstanding, goldMonthlyInterest,
    creditOutstanding, creditAvailable, creditDueAmount,
    loanNextDue, loanRemaining, upcomingDues, runAutoDeduct, todayISO, fmtDate, fmtShortDate
  };
}

/* ---------- App state / persistence (browser only) ---------- */
let state = defaultState();
let view = { tab: 'home', detail: null }; // detail: {kind:'account'|'person'|'loan'|'settings', id}
let debtTab = 'owed_to_me';
let locked = false;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.accounts)) {
        state = Object.assign(defaultState(), parsed);
        state.settings = Object.assign(defaultState().settings, parsed.settings || {});
      }
    }
  } catch (e) { /* start fresh */ }
  if (!state.accounts.length) state.accounts = defaultState().accounts;
}
function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { toast('Could not save on this phone'); }
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function money(amount) {
  return state.settings.hideBalances ? '₹ ••••' : inr(amount);
}
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2400);
}
function accountName(id) {
  const a = state.accounts.find((x) => x.id === id);
  return a ? a.name : '';
}
function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}
function fullDate() {
  return new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function monthLabel() {
  return new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

function activityFeed() {
  const items = [];
  for (const t of state.transactions) {
    items.push({ kind: 'transaction', date: t.date, created: t.created || 0, ref: t });
  }
  for (const e of state.debtEntries) {
    items.push({ kind: 'debt', date: e.date, created: e.created || 0, ref: e });
  }
  for (const p of state.loanPayments) {
    items.push({ kind: 'loan', date: p.date, created: p.created || 0, ref: p });
  }
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.created - a.created));
  return items;
}

function activityRow(item) {
  if (item.kind === 'transaction') {
    const t = item.ref;
    if (t.type === 'transfer') {
      return `<button class="row-card" data-action="edit-transaction" data-id="${t.id}">
        <span class="avatar">⇄</span>
        <span class="row-main"><span class="row-title">Transfer</span>
        <span class="row-sub">${esc(accountName(t.accountId))} → ${esc(accountName(t.toAccountId))} · ${fmtDate(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</span></span>
        <span class="row-amount">${money(t.amount)}</span></button>`;
    }
    const inc = t.type === 'income';
    return `<button class="row-card" data-action="edit-transaction" data-id="${t.id}">
      <span class="avatar ${inc ? 'green-bg' : 'red-bg'}">${CATEGORY_ICONS[t.category] || '✨'}</span>
      <span class="row-main"><span class="row-title">${esc(t.category)}</span>
      <span class="row-sub">${esc(accountName(t.accountId))} · ${fmtDate(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</span></span>
      <span class="row-amount ${inc ? 'green' : 'red'}">${inc ? '+' : '−'}${money(t.amount)}</span></button>`;
  }
  if (item.kind === 'debt') {
    const e = item.ref;
    const person = state.persons.find((p) => p.id === e.personId);
    if (!person) return '';
    const kind = debtEntryKind(state, e);
    const receive = person.direction === 'owed_to_me';
    const label = kind === 'added'
      ? (receive ? 'You lent to ' : 'You borrowed from ')
      : (receive ? 'Payment received from ' : 'You paid ');
    const effect = debtEntryAccountEffect(state, Object.assign({}, e, { accountId: e.accountId || 'x' }));
    return `<button class="row-card" data-action="open-person" data-id="${person.id}">
      <span class="avatar blue-bg">👤</span>
      <span class="row-main"><span class="row-title">${label}${esc(person.name)}</span>
      <span class="row-sub">${fmtDate(e.date)}${e.accountId ? ' · ' + esc(accountName(e.accountId)) : ''}${e.note ? ' · ' + esc(e.note) : ''}</span></span>
      <span class="row-amount ${effect >= 0 ? 'green' : 'red'}">${effect >= 0 ? '+' : '−'}${money(e.amount)}</span></button>`;
  }
  const p = item.ref;
  const loan = state.loans.find((l) => l.id === p.loanId);
  if (!loan) return '';
  const kindLabel = p.kind === 'interest' ? 'Interest' : p.kind === 'principal' ? 'Principal'
    : p.kind === 'card-payment' ? 'Card payment' : p.kind === 'card-spend' ? 'Card spend' : 'EMI';
  return `<button class="row-card" data-action="open-loan" data-id="${loan.id}">
    <span class="avatar ${loan.type === 'gold' ? 'gold-bg' : 'blue-bg'}">${loanIcon(loan)}</span>
    <span class="row-main"><span class="row-title">${esc(loan.name)} · ${kindLabel}</span>
    <span class="row-sub">${fmtDate(p.date)}${p.auto ? ' · Auto-deduct' : ''}${p.accountId ? ' · ' + esc(accountName(p.accountId)) : ''}${p.note && !p.auto ? ' · ' + esc(p.note) : ''}</span></span>
    <span class="row-amount ${p.kind === 'card-spend' ? '' : 'red'}">${p.kind === 'card-spend' ? '+' : '−'}${money(p.amount)}</span></button>`;
}

function dueTag(dueISO) {
  const today = todayISO();
  if (dueISO < today) return '<span class="due-tag overdue">Overdue</span>';
  if (dueISO === today) return '<span class="due-tag">Due today</span>';
  return '';
}

function renderHome() {
  const t = totals(state);
  const m = monthSummary(state);
  const dues = state.settings.reminders ? upcomingDues(state).slice(0, 3) : [];
  const feed = activityFeed().slice(0, 8);
  return `
  <div class="topbar">
    <div><h1>${greeting()}</h1><div class="sub">${fullDate()}</div></div>
    <div class="top-actions">
      <button class="icon-btn" data-action="toggle-hide" aria-label="Hide or show balances">${state.settings.hideBalances ? '🙈' : '👁️'}</button>
      <button class="icon-btn" data-action="open-settings" aria-label="Settings">⚙️</button>
    </div>
  </div>
  <div class="card hero">
    <div class="label">Total balance</div>
    <div class="amount">${money(t.total)}</div>
    <div class="pills"><span class="pill">Cash ${money(t.cash)}</span><span class="pill">Banks ${money(t.banks)}</span></div>
  </div>
  <div class="card">
    <div class="section-head" style="margin:0 0 14px"><h2>${monthLabel()}</h2></div>
    <div class="month-grid">
      <div class="month-item"><div class="stat-label"><span class="arrow-ic g">↓</span>Income</div>
        <div class="stat-value green">${money(m.income)}</div></div>
      <div class="month-item"><div class="stat-label"><span class="arrow-ic r">↑</span>Expense</div>
        <div class="stat-value red">${money(m.expense)}</div></div>
    </div>
    ${m.topCategory
      ? `<div class="sub" style="margin-top:14px">Top expense: <b style="color:var(--text)">${esc(m.topCategory)}</b> · ${money(m.topAmount)}</div>`
      : '<div class="sub" style="margin-top:14px">No expenses yet this month</div>'}
  </div>
  ${dues.length ? `
  <div class="section-head"><h2>Upcoming dues</h2></div>
  ${dues.map((d) => `
    <button class="row-card" data-action="open-loan" data-id="${d.loan.id}">
      <span class="avatar ${d.loan.type === 'gold' ? 'gold-bg' : 'blue-bg'}">${loanIcon(d.loan)}</span>
      <span class="row-main"><span class="row-title">${esc(d.loan.name)}</span>
      <span class="row-sub">${d.loan.type === 'credit' && (Number(d.loan.minimumDue) || 0) > 0 ? 'Minimum due · ' : ''}Due ${fmtDate(d.dueISO)}</span></span>
      ${dueTag(d.dueISO)}
      <span class="row-amount">${money(d.amount)}</span>
    </button>`).join('')}` : ''}
  <div class="section-head"><h2>Accounts</h2><span class="count">${state.accounts.length} total</span></div>
  ${state.accounts.map((a) => `
    <button class="row-card" data-action="open-account" data-id="${a.id}">
      <span class="avatar">${a.type === 'cash' ? '💵' : '🏦'}</span>
      <span class="row-main"><span class="row-title">${esc(a.name)}</span>
      <span class="row-sub">${a.type === 'cash' ? 'Cash' : 'Bank'}</span></span>
      <span class="row-amount">${money(accountBalance(state, a.id))}</span><span class="chev">›</span>
    </button>`).join('')}
  <div class="section-head"><h2>Recent activity</h2></div>
  ${feed.length ? feed.map(activityRow).join('')
    : '<div class="card empty"><div class="big">🧾</div><h3>Nothing yet</h3><p>Add income, expenses or debts — everything shows up here.</p></div>'}
  `;
}

function renderDebts() {
  const dt = debtTotals(state);
  const receive = debtTab === 'owed_to_me';
  const people = state.persons.filter((person) => person.direction === debtTab);
  return `
  <div class="topbar">
    <div><h1>Debts</h1><div class="sub">Track who owes whom</div></div>
    <button class="add-btn" data-action="add-debt">+ Add</button>
  </div>
  <div class="segmented">
    <button data-action="debt-tab" data-id="owed_to_me" class="${receive ? 'active green-t' : ''}">To receive</button>
    <button data-action="debt-tab" data-id="i_owe" class="${!receive ? 'active red-t' : ''}">To give</button>
  </div>
  <div class="card debt-summary">
    <div class="stat-label">${receive ? 'Total still to receive' : 'Total still to give'}</div>
    <div class="debt-summary-amount ${receive ? 'green' : 'red'}">${money(receive ? dt.owedToMe : dt.iOwe)}</div>
  </div>
  ${people.length ? people.map((person) => {
    const d = debtSummary(state, person.id);
    const meta = [d.date ? fmtShortDate(d.date) : '', d.note].filter(Boolean).join(' · ');
    return `<div class="card debt-card">
      <div class="debt-card-head">
        <button class="debt-name" data-action="open-person" data-id="${person.id}">${esc(person.name)}</button>
        <button class="trash-btn" data-action="delete-person" data-id="${person.id}" aria-label="Delete debt">🗑️</button>
      </div>
      ${meta ? `<div class="debt-meta">${esc(meta)}</div>` : ''}
      <div class="debt-cols">
        <div class="debt-col"><span class="debt-col-label">Total</span>
          <span class="debt-col-value">${money(d.total)}</span></div>
        <div class="debt-col"><span class="debt-col-label">${receive ? 'Received' : 'Given'}</span>
          <span class="debt-col-value">${money(d.paid)}</span></div>
        <div class="debt-col"><span class="debt-col-label">Balance</span>
          <span class="debt-col-value ${d.settled ? 'green' : receive ? 'green' : 'red'}">${d.settled ? '✓ Settled' : money(d.balance)}</span></div>
      </div>
      <div class="progress ${receive ? '' : 'red-bar'}"><div style="width:${d.progress}%"></div></div>
      <div class="debt-actions">
        ${d.settled
          ? '<span class="settled-tag">✓ Settled</span>'
          : `<button class="btn debt-pay-btn" data-action="debt-add-payment" data-id="${person.id}">Add payment</button>`}
        <button class="text-btn" data-action="debt-history" data-id="${person.id}">History</button>
      </div>
    </div>`;
  }).join('')
  : `<div class="card empty"><div class="big">🤝</div>
      <h3>${receive ? 'Nothing to receive yet' : 'Nothing to give yet'}</h3>
      <p>Add a debt to start tracking.</p>
      <button class="btn small" data-action="add-debt">+ Add debt</button></div>`}
  `;
}

function loanIcon(loan) {
  return loan.type === 'gold' ? '🪙' : loan.type === 'vehicle' ? '🚗'
    : loan.type === 'credit' ? '💳' : loan.type === 'home' ? '🏠' : '🏦';
}
function loanTypeLabel(loan) {
  return loan.type === 'gold' ? 'Gold loan' : loan.type === 'vehicle' ? 'Vehicle loan'
    : loan.type === 'credit' ? 'Credit card' : loan.type === 'home' ? 'Home loan' : 'Monthly EMI';
}
function monthlyOutflow() {
  let sum = 0, active = 0;
  for (const loan of state.loans) {
    const rem = loanRemaining(state, loan);
    const isActive = (loan.type === 'gold' || loan.type === 'credit')
      ? rem.amount > 0 : (rem.instalments === null || rem.instalments > 0);
    if (!isActive) continue;
    active++;
    sum += loan.type === 'gold' ? goldMonthlyInterest(state, loan)
      : loan.type === 'credit' ? creditDueAmount(state, loan) : (Number(loan.emiAmount) || 0);
  }
  return { sum: round2(sum), active };
}

function renderLoans() {
  const mo = monthlyOutflow();
  const dues = upcomingDues(state);
  return `
  <div class="topbar"><div><h1>Loans</h1><div class="sub">EMI, gold, vehicle, home loans &amp; credit cards</div></div></div>
  <div class="grid2">
    <div class="card"><div class="stat-label">Monthly outflow</div><div class="stat-value">${money(mo.sum)}</div></div>
    <div class="card"><div class="stat-label">Active loans</div><div class="stat-value">${mo.active}</div></div>
  </div>
  <div class="section-head"><h2>Upcoming</h2></div>
  ${dues.length ? dues.map((d) => `
    <button class="row-card" data-action="open-loan" data-id="${d.loan.id}">
      <span class="avatar ${d.loan.type === 'gold' ? 'gold-bg' : 'blue-bg'}">${loanIcon(d.loan)}</span>
      <span class="row-main"><span class="row-title">${esc(d.loan.name)}</span>
      <span class="row-sub">${loanTypeLabel(d.loan)} · Due ${fmtDate(d.dueISO)}</span></span>
      ${dueTag(d.dueISO)}
      <span class="row-amount">${money(d.amount)}</span>
    </button>`).join('')
  : '<div class="card empty"><div class="big">🏦</div><h3>No loans yet</h3><p>Add a loan to see upcoming payments and due dates.</p></div>'}
  ${state.loans.length ? `
  <div class="section-head"><h2>All loans</h2><span class="count">${state.loans.length} total</span></div>
  ${state.loans.map((loan) => {
    const rem = loanRemaining(state, loan);
    const sub = loan.type === 'credit'
      ? rem.amount > 0
        ? `Outstanding ${money(rem.amount)} · Available ${money(creditAvailable(state, loan))}${loan.dueDate ? ' · Due ' + fmtDate(loan.dueDate) : ''}`
        : `Settled · Available ${money(creditAvailable(state, loan))}`
      : loan.type === 'gold'
      ? `Principal outstanding ${money(rem.amount)} · Interest ${money(goldMonthlyInterest(state, loan))}/month`
      : rem.instalments === null
        ? `${loanPaidCount(state, loan)} instalments paid`
        : `${rem.instalments} instalments left · ${money(rem.amount)}`;
    return `<button class="row-card" data-action="open-loan" data-id="${loan.id}">
      <span class="avatar ${loan.type === 'gold' ? 'gold-bg' : 'blue-bg'}">${loanIcon(loan)}</span>
      <span class="row-main"><span class="row-title">${esc(loan.name)}</span>
      <span class="row-sub">${loanTypeLabel(loan)} · ${sub}</span></span>
      <span class="chev">›</span>
    </button>`;
  }).join('')}` : ''}
  `;
}

function renderAccounts() {
  const t = totals(state);
  return `
  <div class="topbar"><div><h1>Accounts</h1><div class="sub">Cash &amp; bank balances</div></div></div>
  <div class="card hero">
    <div class="label">Total balance</div>
    <div class="amount">${money(t.total)}</div>
    <div class="pills"><span class="pill">Cash ${money(t.cash)}</span><span class="pill">Banks ${money(t.banks)}</span></div>
  </div>
  ${state.accounts.map((a) => `
    <button class="row-card" data-action="open-account" data-id="${a.id}">
      <span class="avatar">${a.type === 'cash' ? '💵' : '🏦'}</span>
      <span class="row-main"><span class="row-title">${esc(a.name)}</span>
      <span class="row-sub">${a.type === 'cash' ? 'Cash account' : 'Bank account'}</span></span>
      <span class="row-amount">${money(accountBalance(state, a.id))}</span><span class="chev">›</span>
    </button>`).join('')}
  <button class="btn" data-action="add-account">Add account</button>
  <button class="btn dark" data-action="transfer">⇄ Transfer between accounts</button>
  `;
}

function backHeader(title, sub) {
  return `<div class="back-row">
    <button class="icon-btn" data-action="back" aria-label="Back">←</button>
    <div><h1 style="font-size:22px">${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>
  </div>`;
}

function renderAccountDetail(id) {
  const acc = state.accounts.find((a) => a.id === id);
  if (!acc) { view.detail = null; return renderAccounts(); }
  const txns = activityFeed().filter((item) => {
    const r = item.ref;
    return r.accountId === id || r.toAccountId === id;
  });
  return `
  ${backHeader(acc.name, acc.type === 'cash' ? 'Cash account' : 'Bank account')}
  <div class="card">
    <div class="stat-label">Balance</div>
    <div class="detail-amount">${money(accountBalance(state, id))}</div>
    <div class="sub">Opening balance ${money(acc.opening)}</div>
  </div>
  <div class="btn-row">
    <button class="btn" data-action="add-income" data-id="${id}">Add income</button>
    <button class="btn dark" data-action="add-expense" data-id="${id}">Add expense</button>
  </div>
  <div class="section-head"><h2>Transactions</h2></div>
  ${txns.length ? txns.map(activityRow).join('')
    : '<div class="card empty"><div class="big">🧾</div><h3>No transactions yet</h3><p>Income and expenses you add will appear here.</p></div>'}
  <button class="btn dark" data-action="edit-account" data-id="${id}">Edit account</button>
  ${acc.isDefault ? '' : `<button class="btn danger" data-action="delete-account" data-id="${id}">Delete account</button>`}
  `;
}

function debtHistoryLabel(person, entry) {
  if (entry.opening) return 'Opening balance';
  const receive = person.direction === 'owed_to_me';
  if (entry.kind === 'added') return receive ? 'You lent' : 'You borrowed';
  return receive ? 'They repaid' : 'You paid';
}
function debtHistoryRow(person, e, withTrash) {
  const paid = e.kind === 'payment';
  const inner = `
    <span class="avatar ${paid ? 'green-bg' : 'blue-bg'}">${paid ? '✓' : '+'}</span>
    <span class="row-main"><span class="row-title">${debtHistoryLabel(person, e)}</span>
    <span class="row-sub">${e.date ? fmtDate(e.date) : ''}${e.accountId ? ' · ' + esc(accountName(e.accountId)) : ''}${e.note && !e.opening ? ' · ' + esc(e.note) : ''}</span></span>
    <span class="row-amount">${money(e.amount)}</span>`;
  if (e.opening) return `<div class="history-row">${inner}</div>`;
  if (withTrash) {
    return `<div class="history-row">
      <button class="history-main" data-action="edit-debt-entry" data-id="${e.id}">${inner}</button>
      <button class="trash-btn" data-action="delete-history-entry" data-id="${e.id}" aria-label="Delete entry">🗑️</button>
    </div>`;
  }
  return `<button class="row-card" data-action="edit-debt-entry" data-id="${e.id}">${inner}</button>`;
}

function renderPersonDetail(id) {
  const person = state.persons.find((x) => x.id === id);
  if (!person) { view.detail = null; return renderDebts(); }
  const receive = person.direction === 'owed_to_me';
  const d = debtSummary(state, id);
  const ledger = personLedger(state, id).slice().reverse();
  const meta = [d.date ? fmtShortDate(d.date) : '', d.note].filter(Boolean).join(' · ');
  return `
  ${backHeader(person.name, receive ? 'To receive' : 'To give')}
  <div class="card">
    ${meta ? `<div class="sub" style="margin:0 0 14px">${esc(meta)}</div>` : ''}
    <div class="stat-label">${d.settled ? 'Settled' : receive ? 'Still to receive' : 'Still to give'}</div>
    <div class="detail-amount ${d.settled ? 'green' : receive ? 'green' : 'red'}">${d.settled ? '✓ Settled' : money(d.balance)}</div>
    <div class="debt-cols">
      <div class="debt-col"><span class="debt-col-label">Total</span>
        <span class="debt-col-value">${money(d.total)}</span></div>
      <div class="debt-col"><span class="debt-col-label">${receive ? 'Received' : 'Given'}</span>
        <span class="debt-col-value">${money(d.paid)}</span></div>
      <div class="debt-col"><span class="debt-col-label">Balance</span>
        <span class="debt-col-value ${d.settled ? 'green' : receive ? 'green' : 'red'}">${d.settled ? '✓ Settled' : money(d.balance)}</span></div>
    </div>
    <div class="progress ${receive ? '' : 'red-bar'}"><div style="width:${d.progress}%"></div></div>
  </div>
  <div class="debt-actions" style="margin:0 2px 14px">
    ${d.settled
      ? '<span class="settled-tag">✓ Settled</span>'
      : `<button class="btn debt-pay-btn" data-action="debt-add-payment" data-id="${id}">Add payment</button>`}
    <button class="text-btn" data-action="debt-history" data-id="${id}">History</button>
  </div>
  <button class="btn dark" style="margin-top:0" data-action="debt-add-more" data-id="${id}">${receive ? 'Give more' : 'Borrow more'}</button>
  <div class="section-head"><h2>History</h2></div>
  ${ledger.length ? ledger.map((e) => debtHistoryRow(person, e, false)).join('')
    : '<div class="card empty"><div class="big">🤝</div><h3>No history yet</h3><p>Payments and debt additions will appear here.</p></div>'}
  <button class="btn dark" data-action="edit-person" data-id="${id}">Edit person</button>
  <button class="btn danger" data-action="delete-person" data-id="${id}">Delete debt</button>
  `;
}

function renderLoanDetail(id) {
  const loan = state.loans.find((l) => l.id === id);
  if (!loan) { view.detail = null; return renderLoans(); }
  const rem = loanRemaining(state, id ? loan : loan);
  const due = loanNextDue(state, loan);
  const payments = state.loanPayments.filter((p) => p.loanId === id)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.created || 0) - (a.created || 0)));
  let rows = '';
  if (loan.type === 'credit') {
    const out = creditOutstanding(state, loan);
    const usedPct = (Number(loan.creditLimit) || 0) > 0
      ? Math.min(100, Math.max(0, out / Number(loan.creditLimit) * 100)) : 0;
    rows = `
      ${loan.lender ? `<div class="kv"><span class="k">Bank</span><span class="v">${esc(loan.lender)}</span></div>` : ''}
      <div class="kv"><span class="k">Outstanding</span><span class="v ${out > 0 ? 'red' : 'green'}">${money(Math.max(0, out))}</span></div>
      <div class="kv"><span class="k">Credit limit</span><span class="v">${money(loan.creditLimit)}</span></div>
      <div class="kv"><span class="k">Available limit</span><span class="v green">${money(creditAvailable(state, loan))}</span></div>
      ${(Number(loan.minimumDue) || 0) > 0 ? `<div class="kv"><span class="k">Minimum amount due</span><span class="v">${money(creditDueAmount(state, loan))}</span></div>` : ''}
      <div class="progress red-bar"><div style="width:${usedPct}%"></div></div>
      ${out <= 0 ? '<p class="sub" style="margin-top:12px">✓ Settled — nothing to pay</p>' : ''}`;
  } else if (loan.type === 'gold') {
    rows = `
      <div class="kv"><span class="k">Principal outstanding</span><span class="v gold">${money(rem.amount)}</span></div>
      <div class="kv"><span class="k">Interest rate</span><span class="v">${loan.interestRate || 0}% / year</span></div>
      <div class="kv"><span class="k">Monthly interest</span><span class="v">${money(goldMonthlyInterest(state, loan))}</span></div>
      ${loan.termMonths ? `<div class="kv"><span class="k">Term</span><span class="v">${loan.termMonths} months</span></div>` : ''}`;
  } else {
    const total = Number(loan.totalInstalments) || 0;
    const paid = loanPaidCount(state, loan);
    rows = `
      ${loan.vehicle ? `<div class="kv"><span class="k">Vehicle</span><span class="v">${esc(loan.vehicle)}</span></div>` : ''}
      ${loan.property ? `<div class="kv"><span class="k">Home / property</span><span class="v">${esc(loan.property)}</span></div>` : ''}
      ${loan.lender ? `<div class="kv"><span class="k">Lender</span><span class="v">${esc(loan.lender)}</span></div>` : ''}
      ${loan.principal ? `<div class="kv"><span class="k">Principal</span><span class="v">${money(loan.principal)}</span></div>` : ''}
      <div class="kv"><span class="k">Monthly EMI</span><span class="v">${money(loan.emiAmount)}</span></div>
      <div class="kv"><span class="k">Instalments paid</span><span class="v">${paid}${total ? ' / ' + total : ''}</span></div>
      ${rem.instalments !== null ? `<div class="kv"><span class="k">Remaining</span><span class="v">${rem.instalments} · ${money(rem.amount)}</span></div>` : ''}
      ${total ? `<div class="progress"><div style="width:${Math.min(100, paid / total * 100)}%"></div></div>` : ''}`;
  }
  return `
  ${backHeader(loan.name, loanTypeLabel(loan))}
  <div class="card">
    ${rows}
    <div class="kv"><span class="k">${loan.type === 'credit' ? 'Due date' : 'Next due'}</span><span class="v">${due ? fmtDate(todayISO(due)) : (loan.type === 'credit' ? 'Settled' : 'Completed')}</span></div>
    <div class="kv"><span class="k">${loan.type === 'credit' ? 'Pay from account' : 'Auto-deduct'}</span><span class="v">${loan.linkedAccountId ? esc(accountName(loan.linkedAccountId)) : 'Off'}</span></div>
  </div>
  ${loan.type === 'credit' ? `
  <div class="btn-row">
    <button class="btn" data-action="loan-payment" data-id="${id}" data-kind="card-payment">Record payment</button>
    <button class="btn dark" data-action="loan-payment" data-id="${id}" data-kind="card-spend">Add spend</button>
  </div>` : loan.type === 'gold' ? `
  <div class="btn-row">
    <button class="btn" data-action="loan-payment" data-id="${id}" data-kind="interest">Pay interest</button>
    <button class="btn dark" data-action="loan-payment" data-id="${id}" data-kind="principal">Pay principal</button>
  </div>` : `
  <button class="btn" data-action="loan-payment" data-id="${id}" data-kind="emi">Record EMI payment</button>`}
  <div class="section-head"><h2>${loan.type === 'credit' ? 'Payments &amp; spends' : 'Payment history'}</h2></div>
  ${payments.length ? payments.map((p) => `
    <button class="row-card" data-action="edit-loan-payment" data-id="${p.id}">
      <span class="avatar ${p.kind === 'card-spend' ? 'red-bg' : 'green-bg'}">${p.kind === 'card-spend' ? '💳' : '✓'}</span>
      <span class="row-main"><span class="row-title">${p.kind === 'interest' ? 'Interest paid' : p.kind === 'principal' ? 'Principal paid' : p.kind === 'card-payment' ? 'Card payment' : p.kind === 'card-spend' ? 'Card spend' : 'EMI paid'}</span>
      <span class="row-sub">${fmtDate(p.date)}${p.auto ? ' · Auto-deduct' : ''}${p.accountId ? ' · ' + esc(accountName(p.accountId)) : ''}${p.note && !p.auto ? ' · ' + esc(p.note) : ''}</span></span>
      <span class="row-amount">${money(p.amount)}</span></button>`).join('')
  : '<div class="card empty"><div class="big">🧾</div><h3>No payments yet</h3><p>Payments you record will appear here.</p></div>'}
  <button class="btn dark" data-action="edit-loan" data-id="${id}">Edit ${loan.type === 'credit' ? 'card' : 'loan'}</button>
  <button class="btn danger" data-action="delete-loan" data-id="${id}">Delete ${loan.type === 'credit' ? 'card' : 'loan'}</button>
  `;
}

function renderSettings() {
  const s = state.settings;
  return `
  ${backHeader('Settings', 'Backup, reminders & privacy')}
  <div class="card">
    <h2>Backup on this phone</h2>
    <p class="sub">Your data is stored only on this phone. Export a backup file regularly and keep it safe — import it to restore on a new phone.</p>
    <button class="btn" data-action="export-backup">Export backup</button>
    <button class="btn dark" data-action="import-backup">Import / restore backup</button>
    <input type="file" id="import-file" accept="application/json,.json" hidden>
  </div>
  <div class="card">
    <div class="set-row">
      <span class="row-main"><span class="row-title">EMI, loan &amp; card reminders</span>
      <span class="row-sub">Show upcoming dues on Home</span></span>
      <button class="switch ${s.reminders ? 'on' : ''}" data-action="toggle-reminders" aria-label="Toggle reminders"></button>
    </div>
    <div class="set-row">
      <span class="row-main"><span class="row-title">Hide balances</span>
      <span class="row-sub">Mask amounts on screen</span></span>
      <button class="switch ${s.hideBalances ? 'on' : ''}" data-action="toggle-hide" aria-label="Toggle hide balances"></button>
    </div>
    <button class="set-row" data-action="pin-settings">
      <span class="row-main"><span class="row-title">App lock (PIN)</span>
      <span class="row-sub">${s.pinHash ? 'On — tap to change or remove' : 'Off — tap to set a 4-digit PIN'}</span></span>
      <span class="chev">›</span>
    </button>
  </div>
  <div class="card danger-zone">
    <h2 class="red">Danger zone</h2>
    <p class="sub">Permanently erase everything on this phone.</p>
    <button class="btn danger" data-action="delete-all">Delete all data</button>
  </div>
  <p class="sub" style="text-align:center;margin-top:22px">Cash Dairy · Your data stays on this phone</p>
  `;
}

/* ---------- Bottom sheets / forms ---------- */
let form = null; // {type, data:{}, chips:{}}
function openSheet(html) {
  document.getElementById('sheet-root').innerHTML =
    `<div class="sheet-backdrop" data-action="sheet-backdrop"><div class="sheet" role="dialog">${html}</div></div>`;
}
function closeSheet() {
  document.getElementById('sheet-root').innerHTML = '';
  form = null;
}
function sheetHead(title) {
  return `<div class="handle"></div><div class="sheet-head"><h2>${esc(title)}</h2>
    <button class="close-x" data-action="close-sheet" aria-label="Close">✕</button></div>`;
}
function amountField(value) {
  return `<div class="field"><label>Amount</label>
    <div class="amount-wrap"><span class="rs">₹</span>
    <input id="f-amount" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${value || ''}"></div></div>`;
}
function textField(id, label, value, placeholder, type) {
  return `<div class="field"><label>${label}</label>
    <input id="${id}" type="${type || 'text'}" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}"></div>`;
}
function chipField(label, name, options, selected, red) {
  return `<div class="field"><label>${label}</label><div class="chips">
    ${options.map((o) => `<button class="chip ${red ? 'red-c' : ''} ${String(o.value) === String(selected) ? 'active' : ''}"
      data-action="chip" data-name="${name}" data-id="${esc(o.value)}">${esc(o.label)}</button>`).join('')}
  </div></div>`;
}
function accountOptions(includeNone, noneLabel) {
  const opts = state.accounts.map((a) => ({ value: a.id, label: a.name }));
  return includeNone ? [{ value: '', label: noneLabel || 'None' }].concat(opts) : opts;
}
function val(id) {
  const el = document.getElementById(id);
  return el ? el.value.trim() : '';
}
function numVal(id) { return round2(parseFloat(val(id)) || 0); }

function openQuickAdd() {
  form = { type: 'quick', chips: {} };
  const opt = (action, icon, title, sub, cls) => `
    <button class="quick-opt" data-action="${action}">
      <span class="avatar ${cls || ''}">${icon}</span>
      <span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span>
    </button>`;
  openSheet(`${sheetHead('What do you want to add?')}
    ${opt('add-income', '↓', 'Income', 'Salary, business, other income', 'green-bg')}
    ${opt('add-expense', '↑', 'Expense', 'Food, travel, bills, shopping', 'red-bg')}
    ${opt('add-debt-payment', '🤝', 'Debt payment', 'Record a payment on a debt', 'blue-bg')}
    ${opt('goto-debts', '👤', 'New debt', 'Choose To receive or To give')}
    ${opt('add-loan-choose', '🏦', 'New loan / card', 'EMI, gold, vehicle, home loan or credit card', 'gold-bg')}`);
}

function openTransactionForm(type, existing, presetAccountId) {
  const t = existing || {};
  form = {
    type: 'transaction',
    data: { id: t.id || null, txnType: type },
    chips: {
      accountId: t.accountId || presetAccountId || (state.accounts[0] && state.accounts[0].id),
      category: t.category || (type === 'income' ? 'Salary' : 'Food')
    }
  };
  const cats = (type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES)
    .map((c) => ({ value: c, label: (CATEGORY_ICONS[c] || '') + ' ' + c }));
  openSheet(`${sheetHead((existing ? 'Edit ' : 'Add ') + (type === 'income' ? 'income' : 'expense'))}
    ${amountField(t.amount)}
    ${chipField('Account', 'accountId', accountOptions(false), form.chips.accountId)}
    ${chipField('Category', 'category', cats, form.chips.category, type === 'expense')}
    ${textField('f-date', 'Date', t.date || todayISO(), '', 'date')}
    ${textField('f-note', 'Note (optional)', t.note, 'e.g. Monthly salary')}
    <button class="btn" data-action="save-transaction">Save ${type}</button>
    ${existing ? '<button class="btn danger" data-action="delete-transaction">Delete</button>' : ''}`);
}

function openTransferForm(existing) {
  const t = existing || {};
  const first = state.accounts[0] && state.accounts[0].id;
  const second = state.accounts[1] ? state.accounts[1].id : first;
  form = { type: 'transfer', data: { id: t.id || null },
    chips: { fromId: t.accountId || first, toId: t.toAccountId || second } };
  openSheet(`${sheetHead(existing ? 'Edit transfer' : 'Transfer between accounts')}
    ${amountField(t.amount)}
    ${chipField('From', 'fromId', accountOptions(false), form.chips.fromId)}
    ${chipField('To', 'toId', accountOptions(false), form.chips.toId)}
    ${textField('f-date', 'Date', t.date || todayISO(), '', 'date')}
    ${textField('f-note', 'Note (optional)', t.note, '')}
    <p class="hint">Transfers are not counted as income or expense.</p>
    <button class="btn" data-action="save-transfer">Save transfer</button>
    ${existing ? '<button class="btn danger" data-action="delete-transaction">Delete</button>' : ''}`);
}

function openAccountForm(existing) {
  const a = existing || {};
  form = { type: 'account', data: { id: a.id || null }, chips: { accType: a.type || 'bank' } };
  openSheet(`${sheetHead(existing ? 'Edit account' : 'Add account')}
    ${textField('f-name', 'Account name', a.name, 'e.g. HDFC Savings')}
    ${chipField('Type', 'accType', [{ value: 'bank', label: '🏦 Bank' }, { value: 'cash', label: '💵 Cash' }], form.chips.accType)}
    <div class="field"><label>Opening balance (₹)</label>
      <input id="f-opening" type="number" inputmode="decimal" step="any" placeholder="0" value="${a.opening || ''}"></div>
    <button class="btn" data-action="save-account">${existing ? 'Save account' : 'Add account'}</button>`);
}

function openPersonForm(existing) {
  const person = existing || {};
  form = { type: 'person', data: { id: person.id || null }, chips: {} };
  openSheet(`${sheetHead(existing ? 'Edit person' : 'Add person')}
    ${textField('f-name', 'Name', person.name, 'e.g. Rahul')}
    <button class="btn" data-action="save-person">${existing ? 'Save person' : 'Add person'}</button>`);
}

function openDebtEntryForm(personId, kind, existing) {
  const e = existing || {};
  if (!state.persons.length) {
    form = { type: 'debt-entry', data: {}, chips: {} };
    openSheet(`${sheetHead('Add payment')}
      <div class="empty"><div class="big">🤝</div><h3>No debts yet</h3><p>Add a debt first.</p></div>
      <button class="btn" data-action="goto-debts">Add debt</button>`);
    return;
  }
  const pid = personId || e.personId || state.persons[0].id;
  const person = state.persons.find((x) => x.id === pid);
  const entryKind = existing ? debtEntryKind(state, e) : (kind === 'added' ? 'added' : 'payment');
  const receive = person && person.direction === 'owed_to_me';
  const picker = !personId && !existing;
  form = { type: 'debt-entry', data: { id: e.id || null, kind: entryKind },
    chips: { personId: pid, accountId: e.accountId || '' } };
  const title = existing
    ? (entryKind === 'payment' ? 'Edit payment' : 'Edit debt')
    : entryKind === 'payment' ? 'Add payment'
    : receive ? 'Give more' : 'Borrow more';
  const d = person ? debtSummary(state, pid) : null;
  openSheet(`<div class="compact-sheet">${sheetHead(title)}
    ${picker
      ? chipField('Person', 'personId', state.persons.map((x) => ({ value: x.id, label: x.name })), pid)
      : `<p class="debt-direction ${receive ? 'green' : 'red'}">${esc(person ? person.name : '')}${d && !d.settled ? ' · Balance ' + money(d.balance) : ''}</p>`}
    ${amountField(e.amount)}
    ${textField('f-date', 'Date', e.date || todayISO(), '', 'date')}
    ${chipField('Link to account (optional)', 'accountId', accountOptions(true), form.chips.accountId)}
    <p class="hint">Linking adjusts that account's balance automatically.</p>
    ${textField('f-note', 'Note (optional)', e.note, entryKind === 'payment' ? 'e.g. Part payment' : 'e.g. Phone repair')}
    <div class="btn-row form-actions">
      <button class="btn dark" data-action="close-sheet">Cancel</button>
      <button class="btn" data-action="save-debt-entry">Save${entryKind === 'payment' ? ' payment' : ''}</button>
    </div>
    ${existing ? '<button class="btn danger" data-action="delete-debt-entry">Delete entry</button>' : ''}
  </div>`);
}


function openNewDebtForm() {
  const direction = debtTab === 'i_owe' ? 'i_owe' : 'owed_to_me';
  form = { type: 'new-debt', data: { direction }, chips: { accountId: '' } };
  const receive = direction === 'owed_to_me';
  openSheet(`<div class="compact-sheet">${sheetHead('New debt')}
    <p class="debt-direction ${receive ? 'green' : 'red'}">${receive ? 'To receive — I gave, they must return' : 'To give — I took, I must return'}</p>
    ${textField('f-name', 'Person name', '', 'e.g. Rahul')}
    ${amountField('')}
    ${textField('f-date', 'Date', todayISO(), '', 'date')}
    ${chipField('Link to account (optional)', 'accountId', accountOptions(true), form.chips.accountId)}
    <p class="hint">Linking adjusts that account's balance automatically.</p>
    ${textField('f-note', 'Note (optional)', '', 'e.g. Phone repair')}
    <div class="btn-row form-actions">
      <button class="btn dark" data-action="close-sheet">Cancel</button>
      <button class="btn" data-action="save-new-debt">Save</button>
    </div></div>`);
}

function openDebtHistory(personId) {
  const person = state.persons.find((x) => x.id === personId);
  if (!person) return;
  const receive = person.direction === 'owed_to_me';
  const d = debtSummary(state, personId);
  const ledger = personLedger(state, personId).slice().reverse();
  form = { type: 'debt-history', data: { personId }, chips: {} };
  openSheet(`${sheetHead('History')}
    <p class="sub">${esc(person.name)} · Total ${money(d.total)} · ${receive ? 'Received' : 'Given'} ${money(d.paid)} · Balance ${d.settled ? '✓ Settled' : money(d.balance)}</p>
    <div style="margin-top:14px">
    ${ledger.length ? ledger.map((e) => debtHistoryRow(person, e, true)).join('')
    : '<div class="empty"><div class="big">🤝</div><h3>No history yet</h3><p>Payments and debt additions will appear here.</p></div>'}
    </div>
    ${d.settled ? '' : `<button class="btn" data-action="debt-add-payment" data-id="${personId}">Add payment</button>`}
    <button class="btn dark" data-action="close-sheet">Close</button>`);
}

function openLoanChoose() {
  form = { type: 'loan-choose', chips: {} };
  const opt = (type, icon, title, sub, cls) => `
    <button class="quick-opt" data-action="add-loan" data-id="${type}">
      <span class="avatar ${cls || ''}">${icon}</span>
      <span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span>
    </button>`;
  openSheet(`${sheetHead('Add a loan')}
    ${opt('emi', '🏦', 'Monthly EMI', 'Bank, personal and other loans', 'blue-bg')}
    ${opt('gold', '🪙', 'Gold loan', 'Interest-only, bullet repayment', 'gold-bg')}
    ${opt('vehicle', '🚗', 'Vehicle loan', 'Car, bike and other vehicle EMIs', 'blue-bg')}
    ${opt('home', '🏠', 'Home loan', 'Housing loan EMI, due dates and balance', 'green-bg')}
    ${opt('credit', '💳', 'Credit card', 'Limit, outstanding, minimum due and spends', 'red-bg')}`);
}

function openLoanForm(type, existing) {
  const l = existing || {};
  const loanType = type || l.type || 'emi';
  form = { type: 'loan', data: { id: l.id || null, loanType },
    chips: { linkedAccountId: l.linkedAccountId || '' } };
  const title = (existing ? 'Edit ' : 'Add ') +
    (loanType === 'gold' ? 'gold loan' : loanType === 'vehicle' ? 'vehicle loan'
      : loanType === 'home' ? 'home loan' : loanType === 'credit' ? 'credit card' : 'EMI loan');
  let fields = textField('f-name', loanType === 'credit' ? 'Card name' : 'Loan name', l.name,
    loanType === 'gold' ? 'e.g. Gold loan – Muthoot' : loanType === 'vehicle' ? 'e.g. Car loan – HDFC'
      : loanType === 'home' ? 'e.g. Home loan – SBI' : loanType === 'credit' ? 'e.g. HDFC Credit Card' : 'e.g. Personal loan – SBI');
  if (loanType === 'vehicle') {
    fields += textField('f-vehicle', 'Vehicle (optional)', l.vehicle, 'e.g. Creta KL-10 AB 1234');
    fields += textField('f-lender', 'Lender (optional)', l.lender, 'e.g. HDFC Bank');
  }
  if (loanType === 'home') {
    fields += textField('f-property', 'Home / property (optional)', l.property, 'e.g. Home – Kodampuzha');
    fields += textField('f-lender', 'Lender / bank (optional)', l.lender, 'e.g. SBI');
  }
  if (loanType === 'credit') fields += textField('f-lender', 'Bank (optional)', l.lender, 'e.g. HDFC Bank');
  if (loanType === 'emi') fields += textField('f-lender', 'Lender (optional)', l.lender, 'e.g. SBI');
  if (loanType === 'credit') {
    fields += `<div class="field"><label>Credit limit (₹)</label>
      <input id="f-limit" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.creditLimit || ''}"></div>
      <div class="field"><label>${existing ? 'Opening outstanding (₹)' : 'Current outstanding / bill amount (₹)'}</label>
      <input id="f-outstanding" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.outstanding || ''}"></div>
      <div class="field"><label>Minimum amount due (₹, optional)</label>
      <input id="f-min-due" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.minimumDue || ''}"></div>
      ${textField('f-due-date', 'Due date', l.dueDate || todayISO(), '', 'date')}`;
  } else if (loanType === 'gold') {
    fields += `<div class="field"><label>Principal (₹)</label>
      <input id="f-principal" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.principal || ''}"></div>
      <div class="field"><label>Interest rate (% per year)</label>
      <input id="f-rate" type="number" inputmode="decimal" min="0" step="any" placeholder="e.g. 12" value="${l.interestRate || ''}"></div>
      <div class="calc-box"><div class="stat-label">Monthly interest</div>
      <div class="stat-value" id="gold-calc">${inr((Number(l.principal) || 0) * (Number(l.interestRate) || 0) / 1200)}</div></div>
      ${textField('f-start', 'Start date', l.startDate || todayISO(), '', 'date')}
      <div class="field"><label>Term (months, optional)</label>
      <input id="f-term" type="number" inputmode="numeric" min="0" placeholder="e.g. 12" value="${l.termMonths || ''}"></div>`;
  } else {
    fields += `<div class="field"><label>${loanType === 'home' ? 'Loan amount / principal (₹)' : 'Principal (₹, optional)'}</label>
      <input id="f-principal" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.principal || ''}"></div>
      <div class="field"><label>Monthly EMI (₹)</label>
      <input id="f-emi" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="${l.emiAmount || ''}"></div>
      <div class="field"><label>Due day of month (1–31)</label>
      <input id="f-due-day" type="number" inputmode="numeric" min="1" max="31" placeholder="e.g. 5" value="${l.dueDay || ''}"></div>
      ${textField('f-start', 'Start date', l.startDate || todayISO(), '', 'date')}
      <div class="field"><label>Total instalments (months)</label>
      <input id="f-total-inst" type="number" inputmode="numeric" min="0" placeholder="${loanType === 'home' ? 'e.g. 240' : 'e.g. 60'}" value="${l.totalInstalments || ''}"></div>
      <div class="field"><label>Instalments already paid</label>
      <input id="f-paid-inst" type="number" inputmode="numeric" min="0" placeholder="0" value="${l.paidInstalments || ''}"></div>`;
  }
  fields += chipField(loanType === 'credit' ? 'Link to account (optional)' : 'Link to account (auto-deduct)',
    'linkedAccountId', accountOptions(true), form.chips.linkedAccountId);
  fields += loanType === 'credit'
    ? '<p class="hint">Payments you record will default to this account. Card spends only increase the outstanding — they are not counted as expense.</p>'
    : `<p class="hint">If linked, the ${loanType === 'gold' ? 'monthly interest' : 'EMI'} is deducted from that account on the due day when you open the app, and marked paid automatically.</p>`;
  openSheet(`${sheetHead(title)}${fields}
    <button class="btn" data-action="save-loan">${existing ? 'Save' : 'Add'} ${loanType === 'credit' ? 'card' : 'loan'}</button>`);
  if (loanType === 'gold') {
    const recalc = () => {
      const el = document.getElementById('gold-calc');
      if (el) el.textContent = inr(numVal('f-principal') * numVal('f-rate') / 1200);
    };
    ['f-principal', 'f-rate'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', recalc);
    });
  }
}

function openLoanPaymentForm(loanId, kind, existing) {
  const p = existing || {};
  const loan = state.loans.find((l) => l.id === (loanId || p.loanId));
  if (!loan) return;
  const payKind = kind || p.kind || (loan.type === 'gold' ? 'interest' : loan.type === 'credit' ? 'card-payment' : 'emi');
  const isSpend = payKind === 'card-spend';
  const defaultAmount = p.amount ||
    (payKind === 'interest' ? goldMonthlyInterest(state, loan)
      : payKind === 'emi' ? loan.emiAmount
      : payKind === 'card-payment' ? creditDueAmount(state, loan) : '');
  form = { type: 'loan-payment', data: { id: p.id || null, loanId: loan.id, kind: payKind },
    chips: { accountId: isSpend ? '' : (p.accountId || loan.linkedAccountId || '') } };
  const title = payKind === 'interest' ? 'Pay interest' : payKind === 'principal' ? 'Pay principal'
    : payKind === 'card-payment' ? 'Record card payment' : isSpend ? 'Add card spend' : 'Record EMI payment';
  openSheet(`${sheetHead(title)}
    <p class="sub">${esc(loan.name)}${loan.type === 'credit' ? ' · Outstanding ' + money(Math.max(0, creditOutstanding(state, loan))) : ''}</p>
    ${amountField(defaultAmount)}
    ${isSpend ? '<p class="hint">This increases the card outstanding only. It is not counted as expense.</p>'
      : chipField('Link to account (optional)', 'accountId', accountOptions(true), form.chips.accountId)}
    ${textField('f-date', 'Date', p.date || todayISO(), '', 'date')}
    ${textField('f-note', 'Note (optional)', p.auto ? '' : p.note, isSpend ? 'e.g. Shopping' : '')}
    <button class="btn" data-action="save-loan-payment">Save ${isSpend ? 'spend' : 'payment'}</button>
    ${existing ? `<button class="btn danger" data-action="delete-loan-payment">Delete ${isSpend ? 'spend' : 'payment'}</button>` : ''}`);
}

function openConfirm(title, message, confirmAction, confirmLabel) {
  form = { type: 'confirm', data: { confirmAction }, chips: {} };
  openSheet(`${sheetHead(title)}<p class="sub" style="font-size:14.5px">${esc(message)}</p>
    <button class="btn danger" data-action="confirm-yes">${esc(confirmLabel || 'Yes, delete')}</button>
    <button class="btn dark" data-action="close-sheet">Cancel</button>`);
}

/* ---------- Save / delete handlers ---------- */
function refresh() { saveState(); render(); }
function afterSave(msg) { closeSheet(); refresh(); if (msg) toast(msg); }

function saveTransaction() {
  const amount = numVal('f-amount');
  if (amount <= 0) return toast('Enter an amount');
  const data = {
    type: form.data.txnType, amount,
    accountId: form.chips.accountId, category: form.chips.category,
    date: val('f-date') || todayISO(), note: val('f-note')
  };
  if (form.data.id) {
    Object.assign(state.transactions.find((t) => t.id === form.data.id), data);
  } else {
    state.transactions.push(Object.assign({ id: uid(), created: Date.now() }, data));
  }
  afterSave('Saved');
}
function saveTransfer() {
  const amount = numVal('f-amount');
  if (amount <= 0) return toast('Enter an amount');
  if (form.chips.fromId === form.chips.toId) return toast('Choose two different accounts');
  const data = {
    type: 'transfer', amount, accountId: form.chips.fromId, toAccountId: form.chips.toId,
    category: 'Transfer', date: val('f-date') || todayISO(), note: val('f-note')
  };
  if (form.data.id) Object.assign(state.transactions.find((t) => t.id === form.data.id), data);
  else state.transactions.push(Object.assign({ id: uid(), created: Date.now() }, data));
  afterSave('Transfer saved');
}
function saveAccount() {
  const name = val('f-name');
  if (!name) return toast('Enter account name');
  const data = { name, type: form.chips.accType, opening: numVal('f-opening') };
  if (form.data.id) Object.assign(state.accounts.find((a) => a.id === form.data.id), data);
  else state.accounts.push(Object.assign({ id: uid(), created: Date.now() }, data));
  afterSave('Account saved');
}
function savePerson() {
  const name = val('f-name');
  if (!name) return toast('Enter name');
  if (form.data.id) {
    state.persons.find((x) => x.id === form.data.id).name = name;
  } else {
    state.persons.push({ id: uid(), created: Date.now(), name, direction: debtTab, opening: 0 });
  }
  afterSave('Person saved');
}

function saveDebtEntry() {
  const amount = numVal('f-amount');
  if (amount <= 0) return toast('Enter an amount');
  const personId = form.chips.personId;
  const person = state.persons.find((x) => x.id === personId);
  if (!person) return toast('Choose a person');
  const kind = form.data.kind === 'added' ? 'added' : 'payment';
  if (kind === 'payment') {
    let outstanding = personOutstanding(state, personId);
    if (form.data.id) {
      const old = state.debtEntries.find((x) => x.id === form.data.id);
      if (old && old.personId === personId && debtEntryKind(state, old) === 'payment') {
        outstanding = round2(outstanding + (Number(old.amount) || 0));
      }
    }
    if (amount > outstanding) return toast('More than balance ' + inr(outstanding));
  }
  const data = {
    personId, kind, amount,
    accountId: form.chips.accountId || null,
    date: val('f-date') || todayISO(), note: val('f-note')
  };
  if (form.data.id) Object.assign(state.debtEntries.find((x) => x.id === form.data.id), data);
  else state.debtEntries.push(Object.assign({ id: uid(), created: Date.now() }, data));
  debtTab = person.direction;
  if (!view.detail) view = { tab: 'debts', detail: null };
  afterSave(kind === 'payment' ? 'Payment saved' : 'Debt saved');
}

function saveNewDebt() {
  const name = val('f-name');
  if (!name) return toast('Enter person name');
  const amount = numVal('f-amount');
  if (amount <= 0) return toast('Enter an amount');
  const direction = form.data.direction === 'i_owe' ? 'i_owe' : 'owed_to_me';
  const date = val('f-date') || todayISO();
  const note = val('f-note');
  let person = state.persons.find((x) => x.direction === direction &&
    x.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (!person) {
    person = { id: uid(), created: Date.now(), name, direction, opening: 0, date, note };
    state.persons.push(person);
  }
  state.debtEntries.push({
    id: uid(), created: Date.now(), personId: person.id,
    kind: 'added', amount,
    accountId: form.chips.accountId || null, date, note
  });
  debtTab = direction;
  view = { tab: 'debts', detail: null };
  afterSave('Debt saved');
}

function saveDebtPayment() {
  saveDebtEntry();
}


function saveLoan() {
  const name = val('f-name');
  const loanType = form.data.loanType;
  if (!name) return toast(loanType === 'credit' ? 'Enter card name' : 'Enter loan name');
  const data = {
    type: loanType, name,
    lender: val('f-lender'), vehicle: val('f-vehicle'), property: val('f-property'),
    principal: numVal('f-principal'),
    startDate: val('f-start') || todayISO(),
    linkedAccountId: form.chips.linkedAccountId || null
  };
  if (loanType === 'credit') {
    data.creditLimit = numVal('f-limit');
    if (data.creditLimit <= 0) return toast('Enter credit limit');
    data.outstanding = Math.max(0, numVal('f-outstanding'));
    data.minimumDue = Math.max(0, numVal('f-min-due'));
    data.dueDate = val('f-due-date') || todayISO();
    data.principal = 0; data.emiAmount = 0; data.dueDay = null;
    data.totalInstalments = null; data.paidInstalments = 0;
    data.interestRate = null; data.termMonths = null;
  } else if (loanType === 'gold') {
    if (data.principal <= 0) return toast('Enter principal amount');
    data.interestRate = numVal('f-rate');
    data.termMonths = parseInt(val('f-term'), 10) || null;
    data.emiAmount = 0; data.dueDay = null; data.totalInstalments = null; data.paidInstalments = 0;
  } else {
    if (loanType === 'home' && data.principal <= 0) return toast('Enter loan amount');
    data.emiAmount = numVal('f-emi');
    if (data.emiAmount <= 0) return toast('Enter EMI amount');
    data.dueDay = Math.min(31, Math.max(1, parseInt(val('f-due-day'), 10) || parseISO(data.startDate).getDate()));
    data.totalInstalments = parseInt(val('f-total-inst'), 10) || null;
    data.paidInstalments = Math.max(0, parseInt(val('f-paid-inst'), 10) || 0);
    data.interestRate = null; data.termMonths = null;
  }
  let loan;
  if (form.data.id) {
    loan = state.loans.find((l) => l.id === form.data.id);
    Object.assign(loan, data);
  } else {
    loan = Object.assign({ id: uid(), created: Date.now() }, data);
    state.loans.push(loan);
  }
  runAutoDeduct(state);
  closeSheet();
  view = { tab: 'loans', detail: { kind: 'loan', id: loan.id } };
  refresh();
  toast(loanType === 'credit' ? 'Card saved' : 'Loan saved');
}
function saveLoanPayment() {
  const amount = numVal('f-amount');
  if (amount <= 0) return toast('Enter an amount');
  const loan = state.loans.find((l) => l.id === form.data.loanId);
  if (form.data.kind === 'card-payment' && loan) {
    let outstanding = creditOutstanding(state, loan);
    if (form.data.id) {
      const old = state.loanPayments.find((p) => p.id === form.data.id);
      if (old && old.kind === 'card-payment') outstanding += Number(old.amount) || 0;
      if (old && old.kind === 'card-spend') outstanding -= Number(old.amount) || 0;
    }
    if (amount > outstanding) return toast('More than outstanding ' + inr(Math.max(0, outstanding)));
  }
  if (form.data.kind === 'principal' && loan) {
    let outstanding = goldPrincipalOutstanding(state, loan);
    if (form.data.id) {
      const old = state.loanPayments.find((p) => p.id === form.data.id);
      if (old && old.kind === 'principal') outstanding += Number(old.amount) || 0;
    }
    if (amount > outstanding) return toast('More than principal outstanding ' + inr(outstanding));
  }
  const data = {
    loanId: form.data.loanId, kind: form.data.kind, amount,
    accountId: form.data.kind === 'card-spend' ? null : (form.chips.accountId || null),
    date: val('f-date') || todayISO(), note: val('f-note')
  };
  if (form.data.id) {
    const existing = state.loanPayments.find((p) => p.id === form.data.id);
    Object.assign(existing, data, { auto: false, periodKey: existing.periodKey || null });
  } else {
    state.loanPayments.push(Object.assign({ id: uid(), created: Date.now(), auto: false }, data));
  }
  afterSave(form.data.kind === 'card-spend' ? 'Spend saved' : 'Payment saved');
}

/* ---------- Backup / PIN / settings ---------- */
function exportBackup() {
  const payload = { app: 'Cash Dairy', version: 1, exportedAt: new Date().toISOString(), data: state };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cash-dairy-backup-' + todayISO() + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Backup downloaded to this phone');
}
function importBackupFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const data = parsed && parsed.data ? parsed.data : parsed;
      if (!data || !Array.isArray(data.accounts) || !Array.isArray(data.transactions)) {
        return toast('This is not a Cash Dairy backup');
      }
      form = { type: 'import', data: { backup: data }, chips: {} };
      openSheet(`${sheetHead('Restore backup?')}
        <p class="sub" style="font-size:14.5px">Restoring replaces all data currently on this phone. This cannot be undone.</p>
        <button class="btn danger" data-action="confirm-import">Yes, replace all data</button>
        <button class="btn dark" data-action="close-sheet">Cancel</button>`);
    } catch (e) { toast('Could not read that file'); }
  };
  reader.readAsText(file);
}
async function hashPin(pin) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cash-dairy:' + pin));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    let h = 0;
    const s = 'cash-dairy:' + pin;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return 'fallback-' + h;
  }
}
let pinEntry = '';
let pinMode = null; // 'unlock' | 'set' | 'set-confirm' | 'change-current'
let pinFirst = '';
function renderLock(title, sub) {
  document.getElementById('app').innerHTML = `
  <div class="lock-wrap">
    <div class="lock-logo">CD</div>
    <h1>Cash Dairy</h1>
    <div class="sub">${esc(sub || title || 'Enter your PIN')}</div>
    <div class="pin-dots">${[0, 1, 2, 3].map((i) =>
      `<span class="${pinEntry.length > i ? 'filled' : ''}"></span>`).join('')}</div>
    <div class="pin-pad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
        `<button class="pin-key" data-action="pin-key" data-id="${n}">${n}</button>`).join('')}
      <button class="pin-key ghost" data-action="pin-cancel">${pinMode === 'unlock' ? '' : 'Cancel'}</button>
      <button class="pin-key" data-action="pin-key" data-id="0">0</button>
      <button class="pin-key ghost" data-action="pin-back">⌫</button>
    </div>
    ${pinMode === 'unlock' ? '<p class="hint" style="margin-top:28px">Forgot PIN? The only reset is deleting all data from your phone browser settings for this site.</p>' : ''}
  </div>`;
}
async function pinComplete() {
  const pin = pinEntry;
  pinEntry = '';
  if (pinMode === 'unlock') {
    if (await hashPin(pin) === state.settings.pinHash) {
      locked = false; pinMode = null; render();
    } else {
      renderLock('', 'Wrong PIN, try again');
    }
  } else if (pinMode === 'set') {
    pinFirst = pin; pinMode = 'set-confirm';
    renderLock('', 'Enter the PIN again to confirm');
  } else if (pinMode === 'set-confirm') {
    if (pin === pinFirst) {
      state.settings.pinHash = await hashPin(pin);
      pinMode = null; saveState();
      view = { tab: view.tab, detail: { kind: 'settings' } };
      render(); toast('PIN set');
    } else {
      pinMode = 'set'; renderLock('', 'PINs did not match — set a new PIN');
    }
  } else if (pinMode === 'change-current') {
    if (await hashPin(pin) === state.settings.pinHash) {
      pinMode = 'set'; renderLock('', 'Enter a new 4-digit PIN');
    } else {
      renderLock('', 'Wrong current PIN, try again');
    }
  }
}
function openPinSettings() {
  if (!state.settings.pinHash) {
    pinMode = 'set'; pinEntry = '';
    renderLock('', 'Set a 4-digit PIN');
    return;
  }
  form = { type: 'pin-settings', chips: {} };
  openSheet(`${sheetHead('App lock (PIN)')}
    <button class="btn" data-action="pin-change">Change PIN</button>
    <button class="btn danger" data-action="pin-remove">Remove PIN</button>
    <button class="btn dark" data-action="close-sheet">Cancel</button>`);
}

/* ---------- Render / navigation ---------- */
function render() {
  if (locked) { pinMode = 'unlock'; renderLock(); return; }
  let body = '';
  const d = view.detail;
  if (d && d.kind === 'account') body = renderAccountDetail(d.id);
  else if (d && d.kind === 'person') body = renderPersonDetail(d.id);
  else if (d && d.kind === 'loan') body = renderLoanDetail(d.id);
  else if (d && d.kind === 'settings') body = renderSettings();
  else if (view.tab === 'debts') body = renderDebts();
  else if (view.tab === 'loans') body = renderLoans();
  else if (view.tab === 'accounts') body = renderAccounts();
  else body = renderHome();

  const tabs = [
    ['home', '🏠', 'Home'], ['debts', '🤝', 'Debts'],
    ['loans', '🏦', 'Loans'], ['accounts', '💵', 'Accounts']
  ];
  document.getElementById('app').innerHTML = body + `
    ${d ? '' : '<button class="fab" data-action="quick-add" aria-label="Add">+</button>'}
    <nav class="tabbar">
      ${tabs.map(([tab, icon, label]) => `
        <button class="tab ${view.tab === tab && !d ? 'active' : ''}" data-action="tab" data-id="${tab}">
          <span class="ticon">${icon}</span>${label}</button>`).join('')}
    </nav>`;
  window.scrollTo(0, 0);
}

if (typeof document !== 'undefined') document.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const id = el.dataset.id;

  if (action === 'sheet-backdrop') {
    if (event.target === el) closeSheet();
    return;
  }
  switch (action) {
    case 'tab': view = { tab: id, detail: null }; render(); break;
    case 'back':
      view.detail = null; render(); break;
    case 'quick-add': openQuickAdd(); break;
    case 'close-sheet': closeSheet(); break;
    case 'toggle-hide':
      state.settings.hideBalances = !state.settings.hideBalances; refresh(); break;
    case 'toggle-reminders':
      state.settings.reminders = !state.settings.reminders; refresh(); break;
    case 'open-settings': view.detail = { kind: 'settings' }; render(); break;
    case 'open-account': view = { tab: 'accounts', detail: { kind: 'account', id } }; render(); break;
    case 'open-person': view = { tab: 'debts', detail: { kind: 'person', id } }; render(); break;
    case 'open-loan': view = { tab: 'loans', detail: { kind: 'loan', id } }; render(); break;
    case 'debt-tab': debtTab = id; render(); break;
    case 'add-income': openTransactionForm('income', null, id || null); break;
    case 'add-expense': openTransactionForm('expense', null, id || null); break;
    case 'edit-transaction': {
      const t = state.transactions.find((x) => x.id === id);
      if (!t) break;
      if (t.type === 'transfer') openTransferForm(t);
      else openTransactionForm(t.type, t);
      break;
    }
    case 'transfer': openTransferForm(null); break;
    case 'add-account': openAccountForm(null); break;
    case 'edit-account': openAccountForm(state.accounts.find((a) => a.id === id)); break;
    case 'goto-debts':
      closeSheet(); view = { tab: 'debts', detail: null }; render(); break;
    case 'add-person':
    case 'add-debt': openNewDebtForm(); break;
    case 'debt-add-payment': openDebtEntryForm(id, 'payment', null); break;
    case 'debt-add-more': openDebtEntryForm(id, 'added', null); break;
    case 'debt-history': openDebtHistory(id); break;
    case 'delete-history-entry': {
      const entry = state.debtEntries.find((x) => x.id === id);
      form = { type: 'confirm', data: { confirmAction: 'do-delete-history-entry', id, personId: entry ? entry.personId : null }, chips: {} };
      openSheet(`${sheetHead('Delete entry?')}<p class="sub" style="font-size:14.5px">This entry will be removed and the balance updated.</p>
        <button class="btn danger" data-action="confirm-yes">Yes, delete</button>
        <button class="btn dark" data-action="close-sheet">Cancel</button>`);
      break;
    }
    case 'edit-person': openPersonForm(state.persons.find((p) => p.id === id)); break;
    case 'add-debt-payment': openDebtEntryForm(null, 'payment', null); break;
    case 'edit-debt-entry': {
      const e = state.debtEntries.find((x) => x.id === id);
      if (e) openDebtEntryForm(e.personId, null, e);
      break;
    }
    case 'add-loan-choose': openLoanChoose(); break;
    case 'add-loan': openLoanForm(id, null); break;
    case 'edit-loan': {
      const loan = state.loans.find((l) => l.id === id);
      if (loan) openLoanForm(loan.type, loan);
      break;
    }
    case 'loan-payment': openLoanPaymentForm(id, el.dataset.kind); break;
    case 'edit-loan-payment': {
      const p = state.loanPayments.find((x) => x.id === id);
      if (p) openLoanPaymentForm(p.loanId, p.kind, p);
      break;
    }
    case 'chip': {
      form.chips[el.dataset.name] = id;
      const parent = el.parentElement;
      parent.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      el.classList.add('active');
      break;
    }
    case 'save-transaction': saveTransaction(); break;
    case 'save-transfer': saveTransfer(); break;
    case 'save-account': saveAccount(); break;
    case 'save-person': savePerson(); break;
    case 'save-new-debt': saveNewDebt(); break;
    case 'save-debt-payment': saveDebtPayment(); break;
    case 'save-debt-entry': saveDebtEntry(); break;
    case 'save-loan': saveLoan(); break;
    case 'save-loan-payment': saveLoanPayment(); break;
    case 'delete-transaction':
      openConfirm('Delete transaction?', 'This entry will be removed and balances updated.', 'do-delete-transaction'); break;
    case 'delete-account':
      form = { type: 'confirm', data: { confirmAction: 'do-delete-account', id }, chips: {} };
      openSheet(`${sheetHead('Delete account?')}<p class="sub" style="font-size:14.5px">The account and its transactions will be removed. This cannot be undone.</p>
        <button class="btn danger" data-action="confirm-yes">Yes, delete</button>
        <button class="btn dark" data-action="close-sheet">Cancel</button>`);
      break;
    case 'delete-person':
      form = { type: 'confirm', data: { confirmAction: 'do-delete-person', id }, chips: {} };
      openSheet(`${sheetHead('Delete debt?')}<p class="sub" style="font-size:14.5px">This debt and its full history will be removed, and any linked account balance will be corrected.</p>
        <button class="btn danger" data-action="confirm-yes">Yes, delete</button>
        <button class="btn dark" data-action="close-sheet">Cancel</button>`);
      break;
    case 'delete-debt-entry':
      openConfirm('Delete entry?', 'This ledger entry will be removed.', 'do-delete-debt-entry'); break;
    case 'delete-loan':
      form = { type: 'confirm', data: { confirmAction: 'do-delete-loan', id }, chips: {} };
      openSheet(`${sheetHead('Delete loan?')}<p class="sub" style="font-size:14.5px">This loan and its payment history will be removed.</p>
        <button class="btn danger" data-action="confirm-yes">Yes, delete</button>
        <button class="btn dark" data-action="close-sheet">Cancel</button>`);
      break;
    case 'delete-loan-payment':
      openConfirm('Delete payment?', 'This payment will be removed and balances updated.', 'do-delete-loan-payment'); break;
    case 'delete-all':
      openConfirm('Delete all data?', 'Everything on this phone will be permanently erased.', 'delete-all-step2', 'Continue'); break;
    case 'confirm-yes': {
      const ca = form.data.confirmAction;
      const targetId = form.data.id;
      if (ca === 'do-delete-transaction') {
        state.transactions = state.transactions.filter((t) => t.id !== form.data.txnId);
        // id captured below via sheet form data fallback
      }
      handleConfirm(ca, targetId, form.data.personId);
      break;
    }
    case 'export-backup': exportBackup(); break;
    case 'import-backup': {
      const input = document.getElementById('import-file');
      if (input) input.click();
      break;
    }
    case 'confirm-import': {
      const data = form.data.backup;
      state = Object.assign(defaultState(), data);
      state.settings = Object.assign(defaultState().settings, data.settings || {});
      if (!state.accounts.length) state.accounts = defaultState().accounts;
      view = { tab: 'home', detail: null };
      closeSheet(); refresh(); toast('Backup restored');
      break;
    }
    case 'pin-settings': openPinSettings(); break;
    case 'pin-change':
      closeSheet(); pinMode = 'change-current'; pinEntry = '';
      renderLock('', 'Enter your current PIN'); break;
    case 'pin-remove':
      openConfirm('Remove PIN?', 'The app will open without a PIN.', 'do-pin-remove', 'Remove PIN'); break;
    case 'pin-key':
      if (pinEntry.length < 4) {
        pinEntry += id;
        renderLock('', pinMode === 'unlock' ? 'Enter your PIN'
          : pinMode === 'set-confirm' ? 'Enter the PIN again to confirm'
          : pinMode === 'change-current' ? 'Enter your current PIN' : 'Set a 4-digit PIN');
        if (pinEntry.length === 4) pinComplete();
      }
      break;
    case 'pin-back':
      pinEntry = pinEntry.slice(0, -1);
      renderLock('', 'Enter your PIN'); break;
    case 'pin-cancel':
      pinMode = null; pinEntry = '';
      view.detail = { kind: 'settings' }; render(); break;
  }
});

function handleConfirm(ca, targetId, personId) {
  if (ca === 'do-delete-transaction') {
    // The transaction id was stored when the edit sheet opened.
    const txnId = handleConfirm._txnId;
    state.transactions = state.transactions.filter((t) => t.id !== txnId);
    view.detail = null;
    afterSave('Deleted');
  } else if (ca === 'do-delete-account') {
    state.accounts = state.accounts.filter((a) => a.id !== targetId);
    state.transactions = state.transactions.filter((t) => t.accountId !== targetId && t.toAccountId !== targetId);
    state.debtEntries.forEach((e) => { if (e.accountId === targetId) e.accountId = null; });
    state.loanPayments.forEach((p) => { if (p.accountId === targetId) p.accountId = null; });
    state.loans.forEach((l) => { if (l.linkedAccountId === targetId) l.linkedAccountId = null; });
    view = { tab: 'accounts', detail: null };
    afterSave('Account deleted');
  } else if (ca === 'do-delete-person') {
    state.persons = state.persons.filter((p) => p.id !== targetId);
    state.debtEntries = state.debtEntries.filter((e) => e.personId !== targetId);
    view = { tab: 'debts', detail: null };
    afterSave('Debt deleted');
  } else if (ca === 'do-delete-debt-entry') {
    state.debtEntries = state.debtEntries.filter((e) => e.id !== handleConfirm._entryId);
    afterSave('Entry deleted');
  } else if (ca === 'do-delete-history-entry') {
    state.debtEntries = state.debtEntries.filter((e) => e.id !== targetId);
    saveState(); render();
    if (personId && state.persons.some((p) => p.id === personId)) openDebtHistory(personId);
    else closeSheet();
    toast('Entry deleted');
  } else if (ca === 'do-delete-loan') {
    state.loans = state.loans.filter((l) => l.id !== targetId);
    state.loanPayments = state.loanPayments.filter((p) => p.loanId !== targetId);
    view = { tab: 'loans', detail: null };
    afterSave('Loan deleted');
  } else if (ca === 'do-delete-loan-payment') {
    state.loanPayments = state.loanPayments.filter((p) => p.id !== handleConfirm._paymentId);
    afterSave('Payment deleted');
  } else if (ca === 'delete-all-step2') {
    openConfirm('Are you sure?', 'This permanently erases all Cash Dairy data on this phone. Export a backup first if you may need it.', 'do-delete-all', 'Yes, erase everything');
  } else if (ca === 'do-delete-all') {
    state = defaultState();
    view = { tab: 'home', detail: null };
    afterSave('All data deleted');
  } else if (ca === 'do-pin-remove') {
    state.settings.pinHash = null;
    view.detail = { kind: 'settings' };
    afterSave('PIN removed');
  }
}

/* Capture ids for delete confirmations opened from edit sheets. */
const _openConfirm = openConfirm;
openConfirm = function (title, message, confirmAction, confirmLabel) {
  if (form && form.data) {
    if (confirmAction === 'do-delete-transaction') handleConfirm._txnId = form.data.id;
    if (confirmAction === 'do-delete-debt-entry') handleConfirm._entryId = form.data.id;
    if (confirmAction === 'do-delete-loan-payment') handleConfirm._paymentId = form.data.id;
  }
  _openConfirm(title, message, confirmAction, confirmLabel);
};

if (typeof document !== 'undefined') document.addEventListener('change', (event) => {
  if (event.target && event.target.id === 'import-file' && event.target.files[0]) {
    importBackupFile(event.target.files[0]);
    event.target.value = '';
  }
});

/* Accounts tab needs an add button; inject via FAB quick-add already, plus long list footer. */
function init() {
  loadState();
  const created = runAutoDeduct(state);
  if (created > 0) saveState();
  locked = !!state.settings.pinHash && sessionStorage.getItem('cashDairy.unlocked') !== '1';
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
const _pinComplete = pinComplete;
pinComplete = async function () {
  const wasUnlock = pinMode === 'unlock';
  await _pinComplete();
  if (wasUnlock && !locked) {
    try { sessionStorage.setItem('cashDairy.unlocked', '1'); } catch (e) {}
  }
};
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
