// Parses a bank statement CSV export into transaction rows. Written for the
// Lloyds Banking Group export (Lloyds, Halifax, Bank of Scotland share it) (Transaction Date, Transaction Type,
// Sort Code, Account Number, Transaction Description, Debit Amount, Credit
// Amount, Balance) but tolerant of column order, a single signed Amount column,
// and the common UK date formats. No dependencies; importable from tests.
import crypto from 'crypto';

// Minimal RFC-4180 tokenizer: handles quoted fields, doubled quotes, CRLF.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// Returns YYYY-MM-DD or null. UK exports are day-first.
export function parseDate(raw) {
  const s = String(raw || '').trim().replace(/^'/, '');
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return iso(m[1], m[2], m[3]);
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/))) return iso(m[3], m[2], m[1]);
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2})$/))) return iso('20' + m[3], m[2], m[1]);
  if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{4})$/))) {
    const mo = MONTHS[m[2].toLowerCase()];
    return mo ? iso(m[3], mo, m[1]) : null;
  }
  return null;
}

function iso(y, mo, d) {
  const yy = parseInt(y, 10);
  const mm = parseInt(mo, 10);
  const dd = parseInt(d, 10);
  if (!yy || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function parseAmount(raw) {
  if (raw === undefined || raw === null) return null;
  let s = String(raw).trim();
  if (s === '') return null;
  const negativeParens = /^\(.*\)$/.test(s);
  s = s.replace(/[£$,\s()]/g, '').replace(/^'/, '');
  if (s === '' || s === '-') return null;
  const n = parseFloat(s);
  if (Number.isNaN(n)) return null;
  return negativeParens ? -Math.abs(n) : n;
}

function findColumn(headers, patterns) {
  for (const p of patterns) {
    const idx = headers.findIndex((h) => p.test(h));
    if (idx >= 0) return idx;
  }
  return -1;
}

// Returns { rows, errors, columns }. Each row:
// { id, date, description, amount (debits negative), balance, type, account }.
export function parseStatementCsv(text, { source = 'csv' } = {}) {
  const errors = [];
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], errors: ['File has no data rows'], columns: {} };

  // Header row: the first row containing a date-ish and a description-ish column.
  let headerIdx = table.findIndex(
    (r) => r.some((c) => /date/i.test(c)) && r.some((c) => /desc|narr|detail|memo|payee/i.test(c))
  );
  if (headerIdx < 0) headerIdx = 0;
  const headers = table[headerIdx].map((h) => h.trim().toLowerCase());

  const col = {
    date: findColumn(headers, [/^transaction date$/, /^date$/, /date/]),
    type: findColumn(headers, [/transaction type/, /^type$/]),
    sortCode: findColumn(headers, [/sort ?code/]),
    account: findColumn(headers, [/account (no|number)/, /^account$/]),
    description: findColumn(headers, [/transaction description/, /desc/, /narr/, /detail/, /memo/, /payee/]),
    debit: findColumn(headers, [/debit/, /money out/, /paid out/, /withdraw/]),
    credit: findColumn(headers, [/credit/, /money in/, /paid in/, /deposit/]),
    amount: findColumn(headers, [/^amount/, /amount \(?gbp\)?/, /^value$/]),
    balance: findColumn(headers, [/balance/]),
  };
  if (col.date < 0 || col.description < 0 || (col.amount < 0 && col.debit < 0 && col.credit < 0)) {
    return {
      rows: [],
      errors: [`Could not find date, description and amount columns. Header row was: ${headers.join(' | ')}`],
      columns: col,
    };
  }

  const rows = [];
  const seen = new Map();
  for (let i = headerIdx + 1; i < table.length; i++) {
    const r = table[i];
    const date = parseDate(r[col.date]);
    if (!date) {
      errors.push(`Row ${i + 1}: unreadable date "${r[col.date]}"`);
      continue;
    }
    let amount = null;
    if (col.debit >= 0 || col.credit >= 0) {
      const debit = col.debit >= 0 ? parseAmount(r[col.debit]) : null;
      const credit = col.credit >= 0 ? parseAmount(r[col.credit]) : null;
      if (debit !== null && debit !== 0) amount = -Math.abs(debit);
      else if (credit !== null && credit !== 0) amount = Math.abs(credit);
      else if (debit === 0 || credit === 0) amount = 0;
    }
    if (amount === null && col.amount >= 0) amount = parseAmount(r[col.amount]);
    if (amount === null) {
      errors.push(`Row ${i + 1}: no amount`);
      continue;
    }
    const description = String(r[col.description] || '').replace(/\s+/g, ' ').trim() || 'Unknown';
    const type = col.type >= 0 ? String(r[col.type] || '').trim() : '';
    const balance = col.balance >= 0 ? parseAmount(r[col.balance]) : null;
    const sortCode = col.sortCode >= 0 ? String(r[col.sortCode] || '').replace(/[^0-9]/g, '') : '';
    const acct = col.account >= 0 ? String(r[col.account] || '').replace(/[^0-9]/g, '') : '';
    const account = `${source}:${sortCode || 'xx'}-${acct ? '****' + acct.slice(-4) : 'xxxx'}`;

    // Deterministic id so re-importing an overlapping export skips known rows.
    // Balance distinguishes two otherwise identical lines on the same day; a
    // counter covers the rare case where even the balance repeats.
    const key = [account, date, amount.toFixed(2), description, balance === null ? '' : balance.toFixed(2)].join('|');
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    const id = `${source}:` + crypto.createHash('sha1').update(n > 1 ? `${key}#${n}` : key).digest('hex').slice(0, 32);

    rows.push({ id, date, description, amount, balance, type, account });
  }

  return { rows, errors, columns: col };
}
