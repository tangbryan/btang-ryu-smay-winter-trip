// Pure ledger logic: no DOM, no network. Shared by the page and the tests.
//
// Every entry is converted to the base currency (USD) in integer cents using the
// exchange rate stored *on that entry*, so changing the default rate later never
// rewrites history. Balances are "net": positive = the group owes you.

export const CURRENCIES = {
  USD: { symbol: '$', decimals: 2, label: 'US dollar' },
  THB: { symbol: '฿', decimals: 2, label: 'Thai baht' },
  VND: { symbol: '₫', decimals: 0, label: 'Vietnamese dong' },
};

export const CATEGORIES = ['lodging', 'transport', 'food', 'activities', 'other'];

export function emptyLedger() {
  return {
    version: 1,
    people: ['btang', 'ryu', 'smay'],
    baseCurrency: 'USD',
    rates: { USD: 1, THB: 32.5, VND: 26000 },
    entries: [],
  };
}

// Amount in `currency` → integer base-currency cents.
export function toCents(amount, rate) {
  return Math.round((Number(amount) / Number(rate)) * 100);
}

// Split `total` cents into `n` integer parts that sum exactly to `total`.
// Leftover cents go to the first parts, so the order of `among` decides who
// absorbs a rounding cent; callers pass people in the ledger's fixed order.
export function splitEvenly(total, n) {
  const base = Math.trunc(total / n);
  let rem = total - base * n;
  const step = Math.sign(rem);
  return Array.from({ length: n }, () => {
    if (rem !== 0) { rem -= step; return base + step; }
    return base;
  });
}

// Who owes what for one expense, in cents: { person: cents }.
export function expenseShares(entry, people) {
  const total = toCents(entry.amount, entry.rate);
  const shares = {};
  if (entry.split.mode === 'exact') {
    const names = people.filter((p) => Number(entry.split.shares[p]) > 0);
    let sum = 0;
    for (const p of names) {
      shares[p] = toCents(entry.split.shares[p], entry.rate);
      sum += shares[p];
    }
    // Per-share rounding can drift a cent or two from the total; give the
    // difference to the largest share so the books always balance.
    if (names.length && sum !== total) {
      const biggest = names.reduce((a, b) => (shares[b] > shares[a] ? b : a));
      shares[biggest] += total - sum;
    }
    return shares;
  }
  const among = people.filter((p) => entry.split.among.includes(p));
  splitEvenly(total, among.length).forEach((c, i) => { shares[among[i]] = c; });
  return shares;
}

// Per-person totals across the ledger, in cents.
//   paid  — money they put out for the group (expenses they paid)
//   share — their portion of group costs (what the trip cost them)
//   net   — paid − share, adjusted by settle-up payments. >0: owed money.
export function balances(ledger) {
  const out = {};
  for (const p of ledger.people) out[p] = { paid: 0, share: 0, sent: 0, received: 0, net: 0 };
  for (const e of ledger.entries) {
    if (e.type === 'expense') {
      out[e.paidBy].paid += toCents(e.amount, e.rate);
      const shares = expenseShares(e, ledger.people);
      for (const [p, c] of Object.entries(shares)) out[p].share += c;
    } else if (e.type === 'payment') {
      const c = toCents(e.amount, e.rate);
      out[e.from].sent += c;
      out[e.to].received += c;
    }
  }
  for (const p of ledger.people) {
    const b = out[p];
    b.net = b.paid - b.share + b.sent - b.received;
  }
  return out;
}

// Fewest transfers that zero everyone out: repeatedly pay the biggest creditor
// from the biggest debtor. With three people this is never more than two.
export function settleUp(bal) {
  const debt = Object.entries(bal).map(([p, b]) => [p, b.net]);
  const transfers = [];
  for (;;) {
    debt.sort((a, b) => a[1] - b[1]);
    const lo = debt[0];
    const hi = debt[debt.length - 1];
    if (!lo || lo[1] >= 0 || hi[1] <= 0) break;
    const cents = Math.min(-lo[1], hi[1]);
    transfers.push({ from: lo[0], to: hi[0], cents });
    lo[1] += cents;
    hi[1] -= cents;
  }
  return transfers;
}

export function totalsByCategory(ledger) {
  const out = {};
  for (const e of ledger.entries) {
    if (e.type !== 'expense') continue;
    const k = e.category || 'other';
    out[k] = (out[k] || 0) + toCents(e.amount, e.rate);
  }
  return out;
}

// Returns a list of human-readable problems; empty means the entry is valid.
export function validateEntry(e, people) {
  const errs = [];
  const isPerson = (p) => people.includes(p);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) errs.push('Pick a date.');
  if (!CURRENCIES[e.currency]) errs.push('Pick a currency.');
  if (!(Number(e.amount) > 0)) errs.push('Amount must be more than zero.');
  if (!(Number(e.rate) > 0)) errs.push('Exchange rate must be more than zero.');
  if (e.type === 'expense') {
    if (!String(e.description || '').trim()) errs.push('Say what it was for.');
    if (!isPerson(e.paidBy)) errs.push('Pick who paid.');
    if (e.split?.mode === 'exact') {
      const vals = Object.entries(e.split.shares || {});
      if (vals.some(([p, v]) => !isPerson(p) || Number(v) < 0 || Number.isNaN(Number(v)))) {
        errs.push('Custom amounts must be numbers of zero or more.');
      }
      const sum = vals.reduce((s, [, v]) => s + (Number(v) || 0), 0);
      const tol = 10 ** -(CURRENCIES[e.currency]?.decimals ?? 2) / 2;
      if (Math.abs(sum - Number(e.amount)) > tol) {
        errs.push(`Custom amounts add up to ${round(sum, e.currency)}, not ${round(Number(e.amount), e.currency)}.`);
      }
      if (!vals.some(([, v]) => Number(v) > 0)) errs.push('At least one person has to owe something.');
    } else if (e.split?.mode === 'equal') {
      if (!e.split.among?.length || !e.split.among.every(isPerson)) errs.push('Split it between at least one person.');
    } else {
      errs.push('Pick how to split it.');
    }
  } else if (e.type === 'payment') {
    if (!isPerson(e.from) || !isPerson(e.to)) errs.push('Pick who paid whom.');
    if (e.from === e.to) errs.push('Someone can’t pay themselves back.');
  } else {
    errs.push('Unknown entry type.');
  }
  return errs;
}

function round(n, currency) {
  return n.toFixed(CURRENCIES[currency]?.decimals ?? 2);
}

export function formatCents(cents, { sign = false } = {}) {
  const abs = Math.abs(cents) / 100;
  const s = abs.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  if (cents < 0) return `−${s}`;
  if (sign && cents > 0) return `+${s}`;
  return s;
}

export function formatAmount(amount, currency) {
  const c = CURRENCIES[currency];
  const n = Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: c.decimals === 0 ? 0 : (Number(amount) % 1 ? 2 : 0),
    maximumFractionDigits: c.decimals,
  });
  return `${c.symbol}${n}`;
}

export function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Short summary used as the git commit message for a change.
export function describeEntry(e) {
  if (e.type === 'payment') return `${e.from} paid ${e.to} ${formatAmount(e.amount, e.currency)}`;
  return `"${e.description}" ${formatAmount(e.amount, e.currency)} paid by ${e.paidBy}`;
}
